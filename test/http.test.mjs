import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const PORT = 17000 + Math.floor(Math.random() * 900);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FILE = '/theme/logo-cut.webp';
const VIDEO = `/theme/hosts/moments/${fs.readdirSync('public/theme/hosts/moments').find((f) => f.endsWith('.mp4'))}`;

function raw(request, onData) {
  return new Promise((ok) => {
    let got = ''; const s = net.connect(PORT, '127.0.0.1', () => s.write(request));
    s.on('data', (d) => { got += d; onData?.(s); }); s.on('error', () => {}); s.on('close', () => ok(got));
  });
}

test('files: aborted downloads, ranges and odd addresses', { timeout: 30000 }, async () => {
  const srv = spawn(process.execPath, ['server/index.mjs'], { env: { ...process.env, PORT, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'dj-http-')), ELEVENLABS_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; for (const s of [srv.stdout, srv.stderr]) s.on('data', (d) => { log += d; });
  const get = (headers = {}, method = 'GET') => fetch(`http://127.0.0.1:${PORT}${FILE}`, { method, headers });
  try {
    for (let i = 0; i < 60 && !/on :/.test(log); i++) await sleep(100);
    const whole = Buffer.from(await (await get()).arrayBuffer());
    const size = whole.length;
    for (const [range, status, start, end] of [['bytes=0-9', 206, 0, 9], ['bytes=10-', 206, 10, size - 1], ['bytes=-100', 206, size - 100, size - 1], [`bytes=-${size * 2}`, 206, 0, size - 1], ['bytes=0-1,4-5', 200], ['bytes=-', 200], ['lines=1-2', 200], [`bytes=${size}-`, 416], ['bytes=-0', 416]]) {
      const r = await get({ range });
      assert.equal(r.status, status, range);
      if (status !== 206) { await r.arrayBuffer(); continue; }
      assert.equal(r.headers.get('content-range'), `bytes ${start}-${end}/${size}`, range);
      assert.ok(Buffer.from(await r.arrayBuffer()).equals(whole.subarray(start, end + 1)), range);
    }
    assert.equal((await get({}, 'HEAD')).headers.get('x-content-type-options'), 'nosniff');
    assert.match(await raw('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'), /^HTTP\/1.1 400 /);

    if (process.platform === 'linux') {
      const open = () => fs.readdirSync(`/proc/${srv.pid}/fd`).length;
      const before = open();
      for (let i = 0; i < 40; i++) await raw(`GET ${VIDEO} HTTP/1.1\r\nHost: x\r\n\r\n`, (s) => s.destroy());
      await sleep(500);
      assert.ok(open() - before < 10, `files left open: ${before} -> ${open()}`);
    }
    assert.ok(!/Error|uncaught/i.test(log), log);
  } finally { srv.kill(); }
});
