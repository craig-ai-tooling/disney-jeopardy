import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MOMENTS, pickMoment } from '../server/moments.mjs';

test('every Chet moment has its clip on disk', () => {
  for (const m of MOMENTS) assert.ok(fs.existsSync(new URL(`../public${m.src}`, import.meta.url)), m.src);
  assert.ok(MOMENTS.length >= 20);
});

test('moment variants do not repeat until the pool is used up', () => {
  const seen = new Set();
  const n = MOMENTS.filter((m) => m.kind === 'dailyDouble').length;
  const ids = Array.from({ length: n }, () => pickMoment('dailyDouble', seen).id);
  assert.equal(new Set(ids).size, n);
  assert.equal(pickMoment('dailyDouble', seen).kind, 'dailyDouble');
  assert.equal(pickMoment('nope', seen), null);
});
