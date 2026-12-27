// server/rewind.js – file rewind like /rewind in Claude Code (2026-12-03). Conversation turns run with enableFileCheckpointing
// (agents.js startTurn): before Edit/Write the CLI backs up the file under the user message's uuid. Query.rewindFiles() is a method
// of a live query, so after a finished turn a short query resumes the session with an input that never sends a message (no turn,
// no tokens, measured ~0.2 s), asks the CLI (dryRun = preview only) and closes. Changes through Bash or git are not in the checkpoint.
// `query` is passed in (the SDK in the server, a fake in tests/rewind.test.mjs).

export const REWIND_TIMEOUT = 30000;

export async function rewindFilesAt({ query, sid, uuid, cwd, dryRun = false, options = {}, timeoutMs = REWIND_TIMEOUT, noCheckpoint = 'no checkpoint', timeoutText = 'timeout' }) {
  if (!sid || !uuid) return { canRewind: false, error: noCheckpoint };
  let release = null, timer = null;
  const idle = (async function* () { await new Promise((r) => (release = r)); })(); // the input stays open and sends nothing
  const q = query({ prompt: idle, options: { ...options, cwd, resume: sid, enableFileCheckpointing: true, settingSources: [], permissionMode: 'default' } });
  try {
    const r = await Promise.race([
      q.rewindFiles(uuid, { dryRun: !!dryRun }),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error(timeoutText)), timeoutMs); }),
    ]);
    return r || { canRewind: false, error: noCheckpoint };
  } finally {
    clearTimeout(timer); release?.();
    try { q.close?.(); } catch {}
  }
}

// preview for the card: paths shortened by `short` (~), at most `max` listed, the rest as a count
export function previewShape(r, short = (p) => p, max = 60) {
  const files = (r?.filesChanged || []).map(short);
  return {
    canRewind: !!r?.canRewind,
    error: r?.canRewind ? null : (r?.error || null),
    files: files.slice(0, max), more: Math.max(0, files.length - max),
    insertions: r?.insertions || 0, deletions: r?.deletions || 0,
  };
}
