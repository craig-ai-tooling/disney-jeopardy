import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.mjs';

test('hall of fame keeps the top 5 per TV and survives a history reset', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dj-hs-'));
  const s = new Store(dir);
  assert.deepEqual(s.addScores('tv', [{ name: 'Zero', score: 0, at: 1 }, { name: 'Neg', score: -200, at: 1 }]), []);
  s.addScores('tv', [100, 900, 500].map((score, i) => ({ name: `A${i}`, score, at: 1 })));
  const made = s.addScores('tv', [{ name: 'B', score: 50, at: 2 }, { name: 'C', score: 700, at: 2 }, { name: 'D', score: 300, at: 2 }]);
  assert.deepEqual(s.highScores('tv').map((e) => e.score), [900, 700, 500, 300, 100]);
  assert.deepEqual(made.map((e) => e.name), ['C', 'D']);
  assert.deepEqual(s.highScores('other'), []);
  s.markBoard('tv', 'b1');
  s.reset('tv');
  assert.equal(s.highScores('tv').length, 5);
  assert.deepEqual(s.tv('tv').boards, {});
});
