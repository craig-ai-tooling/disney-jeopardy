import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { DistinctLimit, Allowance, visitor } from '../server/limits.mjs';
import { Rooms } from '../server/game.mjs';
import { Store } from '../server/store.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dj-lim-'));

test('retrying one old code is one miss; trying codes in turn runs out until the window ends', () => {
  const l = new DistinctLimit(3, 1000);
  for (let i = 0; i < 50; i++) l.add('home', 'ABCD', 0);
  assert.equal(l.full('home', 0), false);
  for (const c of ['ABCE', 'ABCF']) l.add('home', c, 10);
  assert.equal(l.full('home', 20), true);
  assert.equal(l.full('elsewhere', 20), false);
  assert.equal(l.full('home', 1000), false);
});

test('an allowance refills once per window', () => {
  const a = new Allowance(100, 1000);
  a.left(5000); a.spend(90);
  assert.equal(a.left(5999), 10);
  assert.equal(a.left(6000), 100);
});

test('visitors: Cloudflare address first, one IPv6 home is one visitor', () => {
  const v = (cf, remoteAddress = '10.0.0.9') => visitor({ headers: cf ? { 'cf-connecting-ip': cf } : {}, socket: { remoteAddress } });
  assert.equal(v('203.0.113.9'), '203.0.113.9');
  assert.equal(v(null, '::ffff:10.0.0.9'), '10.0.0.9');
  assert.equal(v('2001:db8:1:2::1'), v('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd'));
  assert.notEqual(v('2001:db8:1:2::1'), v('2001:db8:1:3::1'));
  assert.equal(v('2001:db8::1'), '2001:db8:0:0');
});

test('the voice stops buying new clips when the day is spent, and keeps playing saved ones', async (t) => {
  Object.assign(process.env, { ELEVENLABS_API_KEY: 'test-key', TTS_CHARS_PER_DAY: '100', TTS_PERSONAL_CHARS_PER_DAY: '30' });
  const { Voice } = await import('../server/tts.mjs?limits');
  const sent = []; let status = 200;
  t.mock.method(globalThis, 'fetch', async (_url, o) => { sent.push(JSON.parse(o.body).text); return status === 200 ? new Response(Buffer.alloc(10)) : new Response('quota_exceeded', { status }); });
  t.mock.method(console, 'error', () => {});
  const v = new Voice(tmp());
  const x = (n, c) => c.repeat(n);
  assert.ok(await v.get(x(20, 'a'), 'host', true));
  assert.equal(await v.get(x(20, 'b'), 'host', true), null, 'names have their own share');
  assert.ok(await v.get(x(60, 'c')), 'clues still get a voice');
  assert.equal(await v.get(x(30, 'd')), null, 'the whole day is capped');
  assert.ok(await v.get(x(20, 'a'), 'host', true), 'a saved clip is free');
  assert.deepEqual(sent.map((s) => s[0]), ['a', 'c']);
  // A refusal pauses the voice for a while instead of until the next restart, and is not charged.
  status = 401;
  assert.equal(await v.get(x(15, 'e')), null);
  assert.equal(v.disabled, true);
  status = 200; v.pausedUntil = 0;
  assert.ok(await v.get(x(15, 'f')));
});

function rooms(store) {
  const b = { id: 'b', title: 'b', intro: 'Hi!', categories: [] };
  const asked = [];
  const voice = { prefetch() {}, cached: () => null, get: async (text, who, personal) => { asked.push({ text, personal }); return null; } };
  return { asked, r: new Rooms({ content: { boards: [b], finals: [], byId: new Map([['b', b]]) }, store, voice, media: { url: () => null } }) };
}
const sock = () => ({ readyState: 1, send() {}, close() {} });

test('names are short and plain before they are spoken, and count as player-made', () => {
  const { r, asked } = rooms(new Store(tmp()));
  const room = r.forTv('tv'); room.attachTv(sock()); room.settings.narration = 'full';
  room.onPlayer(sock(), { t: 'join', name: `[shouts]  Ana\u202e ${'long '.repeat(5000)}` });
  room.onPlayer(sock(), { t: 'join', name: { odd: 1 } });
  room.onPlayer(sock(), { t: 'join' });
  assert.equal(asked[0].text, 'shouts Ana long has entered the game!');
  assert.ok(asked.slice(0, 2).every((a) => a.personal && a.text.length < 50));
  assert.equal([...room.players.values()].at(-1).name, 'Player');
  room.say('A plain clue.', false);
  assert.equal(asked.at(-1).personal, false);
});

test('a TV that only looks is not stored, and empty rooms are cleared first', () => {
  const store = new Store(tmp());
  const { r } = rooms(store);
  const empty = r.forTv('looker'), played = r.forTv('family');
  played.onPlayer(sock(), { t: 'join', name: 'Ana' });
  for (const p of played.players.values()) p.ws = null;
  assert.deepEqual(store.data.tvs, {});
  for (const x of [empty, played]) x.touched -= 20 * 60e3;
  r.sweep();
  assert.equal(r.hasTv('looker'), false);
  assert.equal(r.hasTv('family'), true);
  store.markBoard('family', 'b1');
  assert.deepEqual(Object.keys(store.data.tvs), ['family']);
});

test('the server refuses a visitor who keeps trying codes, not the next one', { timeout: 20000 }, async () => {
  const port = 16000 + Math.floor(Math.random() * 900);
  const srv = spawn(process.execPath, ['server/index.mjs'], { env: { ...process.env, PORT: port, DATA_DIR: tmp(), ELEVENLABS_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; for (const s of [srv.stdout, srv.stderr]) s.on('data', (d) => { log += d; });
  const first = (params, ip) => new Promise((ok, no) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${new URLSearchParams(params)}`, { headers: { 'cf-connecting-ip': ip } });
    ws.on('message', (d) => { ok(JSON.parse(d)); ws.close(); }); ws.on('error', no);
  });
  const code = (i) => `ZZ${String.fromCharCode(65 + (i % 26))}Z${i > 25 ? 'A' : ''}`;
  try {
    for (let i = 0; i < 60 && !/on :/.test(log); i++) await sleep(100);
    for (let i = 0; i < 30; i++) assert.equal((await first({ role: 'player', room: 'QQQQ' }, '203.0.113.1')).code, 'noroom');
    for (let i = 0; i < 19; i++) await first({ role: 'player', room: code(i) }, '203.0.113.1');
    assert.equal((await first({ role: 'player', room: 'QQQQ' }, '203.0.113.1')).code, 'slow');
    assert.equal((await first({ role: 'player', room: 'QQQQ' }, '203.0.113.2')).code, 'noroom');
    for (let i = 0; i < 20; i++) assert.equal((await first({ role: 'tv', tv: `t${i}` }, '203.0.113.3')).t, 'state');
    assert.equal((await first({ role: 'tv', tv: 't-new' }, '203.0.113.3')).code, 'busy');
    assert.equal((await first({ role: 'tv', tv: 't3' }, '203.0.113.3')).t, 'state', 'a known TV reconnects');
  } finally { srv.kill(); }
});
