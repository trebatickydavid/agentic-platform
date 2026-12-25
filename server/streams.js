// streams.js – open event streams (SSE): app windows, the phone, the notch. res.who says which one (server.js sets it when /api/events opens).
// A stream that has just been ended (lock or session expired, notch removed, restart) is still in `clients` until it closes. Writing to it raised
// an unhandled error and stopped the whole server (2026-11-20), so every write goes through sendRow. Test: tests/streams.test.mjs.
export const clients = new Set();
const MAX_BACKLOG = 8e6; // bytes waiting for a client that does not read (a phone asleep): above it the client is dropped, it reconnects and reloads

export function addClient(res) { res.on('error', () => clients.delete(res)); clients.add(res); }
export function sendRow(res, row) {
  if (res.writableEnded || res.destroyed) { clients.delete(res); return false; }
  if (res.writableLength > MAX_BACKLOG) { clients.delete(res); res.destroy(); return false; }
  res.write(row); return true;
}
// one row to all streams, or only to one kind → how many got it
export function sendAll(row, who = null) { let n = 0; for (const res of clients) if ((!who || res.who === who) && sendRow(res, row)) n++; return n; }
