// app-turns.js – turns of Claude Code sessions outside the City for the nightly Chronicler (2026-12-08).
//
// Decision: work in the Claude desktop app (and in the terminal) must not get lost from the projects' notes, so the Chronicler
// (chronicler-night.js) reads those sessions too. The Scribe after a turn stays City only.
// Source: transcripts <project>/<sid>.jsonl directly in ~/.claude/projects (subagents in <sid>/subagents/ are not read), only
// files whose mtime falls at or after the start of the window. No watching, no cache: one pass a night.
// Only entrypoint claude-desktop (app) and cli (terminal). The City's own runs via the Agent SDK (sdk-*) are already in its
// conversations (agents.js turnsWindow), here they would be twice. Sidechain records (subagents) are skipped.
// A turn = the user's own text (not tool_result, not system insertions: meta records, compact summaries, peer messages,
// task notifications, system reminders, skill bodies) + the last assistant text before the next such turn.
// Floor by the record's cwd (app-bridge.js floorFor: longest path match, Brain and Control center included). A session that
// switched folders (scratch start) splits by floor; a cwd outside every floor is skipped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { floorFor as bridgeFloor } from './app-bridge.js';

const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
export const SOURCES = { 'claude-desktop': 'app', cli: 'cli' };
const PIECE = 4 << 20, HEAD = 64 * 1024;
const nfc = (s) => String(s || '').normalize('NFC');

// the first entrypoint in the file (the head is enough, it is on every user and assistant record)
function entrypointOf(file) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return ''; }
  try {
    const buf = Buffer.alloc(HEAD), n = fs.readSync(fd, buf, 0, HEAD, 0);
    return /"entrypoint":"([^"]*)"/.exec(buf.toString('utf8', 0, n))?.[1] || '';
  } catch { return ''; } finally { try { fs.closeSync(fd); } catch {} }
}

// lines of a file in pieces (transcripts may have tens of MB)
function eachLine(file, fn) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return; }
  try {
    const buf = Buffer.alloc(PIECE); let rest = '', n;
    while ((n = fs.readSync(fd, buf, 0, PIECE, null)) > 0) {
      const text = rest + buf.toString('utf8', 0, n), rows = text.split('\n');
      rest = rows.pop();
      for (const r of rows) if (r) fn(r);
    }
    if (rest) fn(rest);
  } catch {} finally { try { fs.closeSync(fd); } catch {} }
}

// the user's own text of a record, or '' (system insertion, tool result, empty)
export function userText(j) {
  if (j.isMeta || j.isCompactSummary || j.isVisibleInTranscriptOnly || j.isSidechain || j.promptSource === 'system') return '';
  if (j.origin?.kind && j.origin.kind !== 'human') return '';
  const c = j.message?.content;
  let s;
  if (typeof c === 'string') s = c;
  else if (Array.isArray(c)) { if (c.some((x) => x?.type === 'tool_result')) return ''; s = c.filter((x) => x?.type === 'text').map((x) => x.text || '').join('\n'); }
  else return '';
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<(local-command-[a-z]+|command-message|skill-format)>[\s\S]*?<\/\1>/g, '')
    .replace(/<command-name>([\s\S]*?)<\/command-name>\s*(?:<command-args>([\s\S]*?)<\/command-args>)?/g, (_, n, a) => (a?.trim() ? `${n.trim()} ${a.trim()}` : ''))
    .replace(/<\/?pasted_content[^>]*>/g, '')
    .replace(/^\[Image[^\]\n]*\]\s*$/gm, '')
    .replace(/^\[Request interrupted[^\]\n]*\]\s*$/gm, '')
    .trim();
  if (/^<(task-notification|scheduled-task|side-sessions-event|ci-monitor-event)\b/.test(s)) return '';
  return s;
}
const assistantText = (j) => (Array.isArray(j.message?.content) ? j.message.content.filter((x) => x?.type === 'text' && x.text?.trim()).map((x) => x.text).join('\n') : '');

// turns of one transcript in [from, po) → [{ conv, floor, agent, title, source, turns: [{ when, user, assistant }] }] (one entry per floor)
export function transcriptTurns(file, from, po, { floorFor = bridgeFloor } = {}) {
  const ep = entrypointOf(file); if (ep && !SOURCES[ep]) return []; // a large first record (pasted image) may hide it: then per record
  let source = SOURCES[ep] || '';
  const sid = path.basename(file, '.jsonl'), by = new Map(), floors = new Map();
  let title = '', aiTitle = '', update = null;
  const floorOf = (cwd) => { const c = nfc(cwd); if (!floors.has(c)) floors.set(c, c ? floorFor(c)?.id || null : null); return floors.get(c); };
  eachLine(file, (r) => {
    if (r.includes('"custom-title"')) { try { title = JSON.parse(r).customTitle || title; } catch {} return; }
    if (r.includes('"ai-title"')) { try { aiTitle = JSON.parse(r).aiTitle || aiTitle; } catch {} return; }
    const user = r.includes('"type":"user"'); if (!user && !r.includes('"type":"assistant"')) return;
    let j; try { j = JSON.parse(r); } catch { return; }
    if (j.isSidechain || !SOURCES[j.entrypoint || '']) return;
    source ||= SOURCES[j.entrypoint];
    if (j.type === 'user') {
      const s = userText(j); if (!s) return; // tool results and insertions do not end the turn
      const when = Date.parse(j.timestamp) || 0, floor = floorOf(j.cwd);
      update = null;
      if (!(when >= from && when < po) || !floor) return;
      update = { when, user: s, assistant: '' };
      if (!by.has(floor)) by.set(floor, []);
      by.get(floor).push(update);
    } else if (j.type === 'assistant' && update) { const s = assistantText(j); if (s) update.assistant = s; }
  });
  return [...by].map(([floor, turns]) => ({ conv: sid, floor, agent: null, title: title || aiTitle, source, turns }));
}

// Chronicler: turns of Claude app and terminal sessions in the window [from, po), the same shape as agents.js turnsWindow + source
export function appTurnsWindow(from, po = Date.now(), { projects = PROJECTS, floorFor = bridgeFloor } = {}) {
  const out = [];
  let dirs = []; try { dirs = fs.readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    const dir = path.join(projects, d.name);
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const file = path.join(dir, f);
      let st; try { st = fs.statSync(file); } catch { continue; }
      if (!st.isFile() || st.mtimeMs < from) continue;
      out.push(...transcriptTurns(file, from, po, { floorFor }));
    }
  }
  return out;
}
