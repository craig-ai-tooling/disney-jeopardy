import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Voice } from '../server/tts.mjs';

test('clip length comes from the 96 kbps file size', () => {
  const v = new Voice(fs.mkdtempSync(path.join(os.tmpdir(), 'dj-')));
  fs.writeFileSync(v.file('abc123'), Buffer.alloc(36000));
  assert.equal(v.durationMs('/voice/abc123.mp3'), 3000);
  assert.equal(v.durationMs('/voice/missing.mp3'), 0);
  assert.equal(v.durationMs(null), 0);
});
