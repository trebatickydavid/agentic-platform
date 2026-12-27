// tests/rewind.test.mjs – file rewind (server/rewind.js): the short query resumes the session with checkpointing on and an input
// that sends no message, passes dryRun, always closes, times out, and the card preview shape. Fake query, no Claude, no network.
import assert from 'node:assert/strict';
import { rewindFilesAt, previewShape } from '../server/rewind.js';

function fakeQuery(answer, { hang = false } = {}) {
  const calls = { opts: null, rewind: [], closed: 0, sent: 0 };
  const query = ({ prompt, options }) => {
    calls.opts = options;
    (async () => { for await (const _ of prompt) calls.sent++; })(); // the SDK reads the input; nothing may come out of it
    return {
      rewindFiles: (uuid, o) => { calls.rewind.push([uuid, o]); return hang ? new Promise(() => {}) : Promise.resolve(answer); },
      close: () => { calls.closed++; },
    };
  };
  return { query, calls };
}

// no session or no uuid: no query at all
{
  const { query, calls } = fakeQuery({ canRewind: true });
  const r = await rewindFilesAt({ query, sid: null, uuid: 'u1', cwd: '/srv/x/p', noCheckpoint: 'none' });
  assert.deepEqual(r, { canRewind: false, error: 'none' });
  assert.equal(calls.opts, null);
}

// dry run: resume + checkpointing + no settings, dryRun passed, query closed, no message sent
{
  const ans = { canRewind: true, filesChanged: ['/srv/x/p/a.txt', '/srv/x/p/b.txt'], insertions: 1, deletions: 2 };
  const { query, calls } = fakeQuery(ans);
  const r = await rewindFilesAt({ query, sid: 'sid-1', uuid: 'u1', cwd: '/srv/x/p', dryRun: true, options: { env: { A: '1' }, permissionMode: 'bypassPermissions' } });
  assert.equal(r, ans);
  assert.equal(calls.opts.resume, 'sid-1');
  assert.equal(calls.opts.cwd, '/srv/x/p');
  assert.equal(calls.opts.enableFileCheckpointing, true);
  assert.deepEqual(calls.opts.settingSources, []);
  assert.equal(calls.opts.permissionMode, 'default'); // a caller cannot widen permissions for the rewind query
  assert.deepEqual(calls.opts.env, { A: '1' });
  assert.deepEqual(calls.rewind, [['u1', { dryRun: true }]]);
  assert.equal(calls.closed, 1);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.sent, 0);
}

// real rewind: dryRun false
{
  const { query, calls } = fakeQuery({ canRewind: true, skippedLinks: 0 });
  await rewindFilesAt({ query, sid: 's', uuid: 'u2', cwd: '/srv/x/p' });
  assert.deepEqual(calls.rewind, [['u2', { dryRun: false }]]);
}

// the CLI does not answer: timeout, the query is closed anyway
{
  const { query, calls } = fakeQuery(null, { hang: true });
  await assert.rejects(rewindFilesAt({ query, sid: 's', uuid: 'u', cwd: '/srv/x/p', timeoutMs: 30, timeoutText: 'late' }), /late/);
  assert.equal(calls.closed, 1);
}

// an empty answer counts as no checkpoint
{
  const { query } = fakeQuery(undefined);
  assert.deepEqual(await rewindFilesAt({ query, sid: 's', uuid: 'u', cwd: '/srv/x/p', noCheckpoint: 'none' }), { canRewind: false, error: 'none' });
}

// card preview
{
  const short = (p) => p.replace('/srv/x', '~');
  assert.deepEqual(previewShape({ canRewind: true, filesChanged: ['/srv/x/a', '/srv/x/b'], insertions: 3, deletions: 1 }, short),
    { canRewind: true, error: null, files: ['~/a', '~/b'], more: 0, insertions: 3, deletions: 1 });
  assert.deepEqual(previewShape({ canRewind: false, error: 'No checkpoint' }),
    { canRewind: false, error: 'No checkpoint', files: [], more: 0, insertions: 0, deletions: 0 });
  const many = previewShape({ canRewind: true, filesChanged: Array.from({ length: 65 }, (_, i) => `/f${i}`) });
  assert.equal(many.files.length, 60); assert.equal(many.more, 5);
  assert.equal(previewShape(null).canRewind, false);
}
console.log('rewind: ok');
