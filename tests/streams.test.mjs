// tests/streams.test.mjs – event streams: a row for a stream that has just ended must not stop the process (it did on 2026-11-20), a client that
// does not read is dropped, the others get everything. Run: node tests/streams.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { addClient, clients, sendAll, sendRow } from '../server/streams.js';

const got = [], server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': hi\n\n'); res.who = req.url.slice(1); addClient(res); }).listen(0, '127.0.0.1');
await new Promise((ok) => server.once('listening', ok));
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const connect = (who, read = true) => new Promise((ok) => { const c = net.connect(server.address().port, '127.0.0.1', () => c.write(`GET /${who} HTTP/1.1\r\nHost: x\r\n\r\n`)); c.on('error', () => {}); c.once('data', () => { if (read) c.on('data', (d) => got.push(who + ':' + d)); else c.pause(); ok(c); }); });

await connect('city'); await connect('mobile'); await wait(50);
assert.equal(clients.size, 2);
assert.equal(sendAll('data: 1\n\n'), 2); assert.equal(sendAll('data: 2\n\n', 'city'), 1);
// ended a moment ago (lock expired), still in the list
const ended = [...clients].find((r) => r.who === 'mobile'); ended.end();
assert.equal(sendRow(ended, 'data: 3\n\n'), false); assert.equal(clients.has(ended), false);
assert.equal(sendAll('data: 4\n\n'), 1); await wait(100);
assert.ok(got.join().includes('data: 4'), 'the other client gets the event');
// a client that does not read
await connect('slow', false); const big = 'x'.repeat(1e6); let left = 60;
while ([...clients].some((r) => r.who === 'slow') && left--) sendAll(big, 'slow');
assert.ok(left > 0, 'a stuck client is dropped'); assert.equal(clients.size, 1);
console.log('streams: ok');
process.exit(0);
