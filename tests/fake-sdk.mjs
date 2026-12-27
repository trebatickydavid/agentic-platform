// tests/fake-sdk.mjs – stand-in for the Agent SDK (fake-sdk-hooks.mjs puts it in place of the real one): no Claude, no process, no network.
// Every query() of a turn is one object in `turns`; the test plays the CLI with it: say(), tool(), background(), result(), fail()… The input is read
// like by the real CLI and without a background task the stream ends once the input is closed. Order of events checked against SDK 0.3.319 (2026-12-26).
import { z } from 'zod';

export const turns = [];
export const settings = { interrupt: 'ends', sessionsMs: 0, rewindMs: 0 }; // interrupt: 'ends' | 'hangs' (a stuck CLI never answers)
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
export const until = async (what, f, ms = 4000) => { for (const t0 = Date.now(); ;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('did not happen: ' + what); await wait(10); } };

export const tool = (name, description, schema, handler) => ({ name, description, schema: z.object(schema), handler });
export const createSdkMcpServer = (o) => o;
export const listSessions = async () => { await wait(settings.sessionsMs); return []; };
export const getSessionMessages = async () => [];
export const renameSession = async () => {};

let n = 0;
export function query({ prompt, options }) {
  const events = [], got = []; let wake = null, ended = false, error = null;
  const push = (e) => { events.push(e); wake?.(); }, end = () => { ended = true; wake?.(); };
  const sid = options.resume || `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const T = {
    options, got, sid, closed: false, interrupted: false, inputEnded: false, tasks: [],
    init() { push({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: sid }); return T; },
    say(text) { push({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm' + ++n, model: 'claude-opus-5-5', content: [{ type: 'text', text }] } }); return T; },
    use(name, input, id, parent = null) { push({ type: 'assistant', parent_tool_use_id: parent, message: { id: 'm' + ++n, model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name, input }] } }); return T; },
    ask(name, input, id, signal) { return options.canUseTool(name, input, { toolUseID: id, signal }); }, // a card of this tool call → decision
    city(name, input) { return options.mcpServers.agentic.tools.find((x) => x.name === name).handler(input); }, // the City's own tool
    returns(id, text, more = {}) { push({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] }, ...more }); return T; },
    background(tasks) { T.tasks = tasks; push({ type: 'system', subtype: 'background_tasks_changed', tasks }); if (!tasks.length && T.inputEnded) setTimeout(() => { if (!T.tasks.length && !T.busy) end(); }, 30); return T; },
    result(more = {}) { T.busy = false; push({ type: 'result', subtype: 'success', is_error: false, result: '', user_message_uuids: got.map((m) => m.uuid).filter(Boolean), modelUsage: {}, ...more }); if (T.inputEnded && !T.tasks.length) setTimeout(end, 10); return T; },
    raw(e) { push(e); return T; },
    fail(message) { error = new Error(message); end(); return T; },
    texts: () => got.map((m) => (typeof m.message.content === 'string' ? m.message.content : m.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'))),
  };
  (async () => { for await (const m of prompt) { got.push(m); if (m.uuid && got.length > 1) push({ type: 'command_lifecycle', command_uuid: m.uuid, state: 'started' }); } T.inputEnded = true; if (!T.busy && !T.tasks.length) end(); })();
  T.busy = true; // until the first result
  const stream = (async function* () { while (true) { while (events.length) yield events.shift(); if (ended) { if (error) throw error; return; } await new Promise((ok) => (wake = ok)); wake = null; } })();
  Object.assign(stream, {
    interrupt() { T.interrupted = true; if (settings.interrupt === 'hangs') return new Promise(() => {}); T.result({ subtype: 'error_during_execution', is_error: true }); return Promise.resolve(); },
    close() { T.closed = true; T.tasks = []; setTimeout(end, 20); },
    getContextUsage: async () => ({ percentage: 10, totalTokens: 1000, maxTokens: 10000, categories: [], memoryFiles: [], mcpTools: [] }),
    setPermissionMode: async () => {}, supportedModels: async () => [], supportedCommands: async () => [], applyFlagSettings: async () => {}, cancelAsyncMessage: async () => true,
    rewindFiles: async () => { T.rewinding = true; await wait(settings.rewindMs); return { canRewind: true, filesChanged: [] }; },
  });
  if (options.canUseTool && options.mcpServers?.agentic) turns.push(T); // turns of the City, not the small helper queries
  return stream;
}
