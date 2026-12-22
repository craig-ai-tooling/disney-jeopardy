import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { Rooms } from '../server/game.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function room() {
  const store = { tv: () => ({ seen: {}, boards: {}, finals: {}, games: 0 }), highScores: () => [] };
  const b = { id: 'b', title: 'b', intro: 'Hi!', categories: [] };
  const rooms = new Rooms({ content: { boards: [b], finals: [], byId: new Map([['b', b]]) }, store, voice: { prefetch() {} }, media: { url: () => null } });
  return rooms.forTv('tv-1');
}
function phone() {
  const ws = { readyState: 1, got: [], closed: null, send(m) { this.got.push(JSON.parse(m)); }, close(code) { this.closed = code; } };
  ws.joined = () => ws.got.filter((m) => m.t === 'joined').at(-1);
  return ws;
}

test('a player id alone does not take over a seat', () => {
  const r = room();
  const ana = phone(); r.onPlayer(ana, { t: 'join', name: 'Ana' });
  const { pid, key } = ana.joined();
  assert.ok(key.length >= 20);
  for (const guess of [undefined, null, '', pid, 'x'.repeat(24), { toString: () => key }]) {
    const other = phone(); r.onPlayer(other, { t: 'join', pid, key: guess, name: 'Mallory' });
    assert.notEqual(other.joined().pid, pid);
  }
  assert.equal(ana.closed, null);
  assert.equal(r.players.get(pid).name, 'Ana');
});

test('the phone that holds the key gets its seat and score back', () => {
  const r = room();
  const first = phone(); r.onPlayer(first, { t: 'join', name: 'Ana' });
  const { pid, key } = first.joined();
  r.players.get(pid).score = 800;
  const again = phone(); r.onPlayer(again, { t: 'join', pid, key, name: 'Ana' });
  assert.equal(again.joined().pid, pid);
  assert.equal(first.closed, 4000);
  assert.equal(r.players.get(pid).score, 800);
  assert.equal(r.players.size, 1);
});

test('one phone holds one seat, and nobody is shown a key', () => {
  const r = room();
  const ana = phone();
  for (let i = 0; i < 5; i++) r.onPlayer(ana, { t: 'join', name: `Ana ${i}` });
  assert.equal(r.players.size, 1);
  const { pid, key } = ana.joined();
  for (const view of [r.view('tv'), r.view('player', pid)]) assert.ok(!JSON.stringify(view).includes(key));
});

test('a recording counts only from the answering seat, once, and its words stay out of the log', { timeout: 30000 }, async () => {
  const port = 19000 + Math.floor(Math.random() * 900);
  let calls = 0;
  const whisper = http.createServer((req, res) => { req.resume().on('end', async () => { calls++; await sleep(150); res.setHeader('content-type', 'application/json'); res.end('{"text":"zebra umbrella"}'); }); });
  await new Promise((r) => whisper.listen(0, '127.0.0.1', r));
  const env = { ...process.env, PORT: port, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'dj-seat-')), TIME_SCALE: '0.1', ELEVENLABS_API_KEY: '', WHISPER_URL: `http://127.0.0.1:${whisper.address().port}` };
  const srv = spawn(process.execPath, ['server/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; for (const s of [srv.stdout, srv.stderr]) s.on('data', (d) => { log += d; });
  const socks = [];
  const connect = (params, on) => new Promise((ok) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${new URLSearchParams(params)}`); socks.push(ws);
    const send = (m) => ws.send(JSON.stringify(m));
    ws.on('message', (d) => on(JSON.parse(d), send)); ws.on('open', () => ok(send));
  });
  const post = (code, pid, key) => fetch(`http://127.0.0.1:${port}/api/audio?room=${code}&pid=${pid}`, { method: 'POST', headers: { 'content-type': 'audio/webm', ...(key ? { 'x-seat-key': key } : {}) }, body: Buffer.alloc(2000) }).then((r) => r.status);
  try {
    for (let i = 0; i < 60 && !/on :/.test(log); i++) await sleep(100);
    let code; await connect({ role: 'tv', tv: 'seat-tv' }, (m) => { if (m.t === 'state') code = m.code; });
    while (!code) await sleep(20);
    let me, S;
    const send = await connect({ role: 'player', room: code }, (m, tx) => {
      if (m.t === 'joined') me = m;
      if (m.t !== 'state') return;
      const before = S?.phase; S = m;
      if (m.phase === before) return;
      if (['coldOpen', 'intro', 'categories'].includes(m.phase)) tx({ t: 'next' });
      if (m.phase === 'board') tx({ t: 'pick', clue: m.board.categories[0].clues[0].id });
      if (m.phase === 'ddWager') tx({ t: 'wager', amount: 5 });
      if (m.phase === 'buzzing') tx({ t: 'buzz', rt: 0 });
    });
    send({ t: 'join', name: 'Ana' });
    while (!me) await sleep(20);
    assert.equal(await post(code, me.pid), 403, 'no key');
    assert.equal(await post(code, me.pid, 'wrong'), 403, 'wrong key');
    assert.equal(await post(code, me.pid, me.key), 409, 'nothing to answer yet');
    send({ t: 'settings', settings: { mode: 'typed', narration: 'off' } }); send({ t: 'start' });
    while (S?.phase !== 'answering') await sleep(10);
    assert.deepEqual((await Promise.all([post(code, me.pid, me.key), post(code, me.pid, me.key)])).sort(), [200, 409]);
    assert.equal(calls, 1);
    assert.match(log, /stt \d+ms room=/);
    assert.ok(!/zebra/i.test(log), log);
  } finally { for (const s of socks) s.close(); srv.kill(); whisper.close(); }
});
