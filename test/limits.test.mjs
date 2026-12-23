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
  const a = new Allowance(100, 100, 1000);
  assert.ok(a.take(90, false, 5000));
  assert.equal(a.take(11, false, 5999), null);
  assert.equal(a.left(false, 5999), 10);
  assert.equal(a.left(false, 6000), 100);
});

test('the shared part refills with the whole, not on a clock of its own', () => {
  const a = new Allowance(100, 30, 1000);
  a.take(10, false, 5000);
  assert.ok(a.take(30, true, 5900));
  assert.equal(a.left(true, 5999), 0);
  assert.equal(a.left(true, 6000), 30);
  assert.ok(a.take(30, true, 6000));
  assert.equal(a.left(true, 6900), 0, 'not a second share in the same window');
  a.take(60, false, 6900);
  assert.equal(a.left(true, 6950), 0);
});

test('a refund counts only in the window that paid', () => {
  const a = new Allowance(100, 30, 1000);
  const sameDay = a.take(20, true, 5000), late = a.take(5, false, 5000);
  sameDay();
  assert.deepEqual([a.left(false, 5500), a.left(true, 5500)], [95, 30]);
  a.take(50, false, 6000);
  late();
  assert.equal(a.left(false, 6000), 50);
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

test('clips still queued when the allowance refills are charged to the new day', async (t) => {
  Object.assign(process.env, { ELEVENLABS_API_KEY: 'test-key', TTS_CHARS_PER_DAY: '100', TTS_PERSONAL_CHARS_PER_DAY: '30' });
  const { Voice } = await import('../server/tts.mjs?queued');
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'error', () => {});
  const open = [];
  t.mock.method(globalThis, 'fetch', () => new Promise((ok) => open.push(() => ok(new Response(Buffer.alloc(10))))));
  const v = new Voice(tmp());
  const lines = ['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(20));
  const all = lines.map((l) => v.get(l)); // three go out, two wait
  assert.equal(open.length, 3);
  clock += 25 * 3600e3;
  while (open.length) { open.splice(0).forEach((f) => f()); await sleep(20); }
  assert.ok((await Promise.all(all)).every(Boolean));
  assert.equal(v.day.left(), 60);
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
  // A film title that happens to contain a name is still stock.
  room.onPlayer(sock(), { t: 'join', name: 'Al' });
  room.say('The category is... Aladdin!', false);
  assert.equal(asked.at(-1).personal, false);
  const al = [...room.players.values()].at(-1);
  room.host = { ...room.host, id: 'guest' }; // Chet has ready-made clips for these moments
  for (const [kind, personal] of [['cold', true], ['podium', false]]) { room.moment(kind, 'x', false, null, personal); assert.equal(asked.at(-1).personal, personal, kind); }
  room.clue = { q: { answer: 'Jafar', reveal: 'It was Jafar.' }, seq: 1, eliminated: new Set(), attempted: new Set(), results: [], lockouts: new Map(), choices: null, cat: { id: 'c', title: 'c' } };
  room.reveal(null, al);
  assert.ok(asked.at(-1).personal && asked.at(-1).text.includes('Al'));
  room.reveal();
  assert.equal(asked.at(-1).personal, false);
  room.clearTimer();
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
