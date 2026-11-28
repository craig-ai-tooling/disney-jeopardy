import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rooms } from '../server/game.mjs';

function room() {
  const store = { tv: () => ({ seen: {}, boards: {}, finals: {}, games: 0 }), markBoard() {} };
  const b = { id: 'b', title: 'b', intro: 'Welcome!', categories: [{ id: 'c', title: 'Toons', intro: 'A long category intro.', clues: [] }] };
  const rooms = new Rooms({ content: { boards: [b], finals: [], byId: new Map([['b', b]]) }, store, voice: { prefetch() {} }, media: { url: () => null } });
  return rooms.forTv('tv-1');
}
const ana = { name: 'Ana' };
const count = (text, word) => text.toLowerCase().split(word).length - 1;

test('a correct answer names the answer once', () => {
  const r = room();
  r.settings.narration = 'full';
  for (let i = 0; i < 20; i++) {
    const t = r.revealLine({ answer: 'A rabbit', accept: ['rabbit'], reveal: 'The correct answer is a rabbit! Tiny, fast and VERY determined.' }, ana);
    assert.equal(count(t, 'rabbit'), 1, t);
    const u = r.revealLine({ answer: 'Fantasia', reveal: "That's Fantasia, Walt's big experiment!" }, ana);
    assert.equal(count(u, 'fantasia'), 1, u);
    const k = r.revealLine({ answer: 'Kim Possible', reveal: 'Call me, beep me on the Kimmunicator!' }, ana);
    assert.equal(count(k, 'kim possible'), 1, k);
    const i = r.revealLine({ answer: 'I', reveal: 'I is for Incredible!' }, ana);
    assert.ok(!/^\S*\s*\S*\s*I!/.test(i) && count(` ${i} `, ' i ') === 1, i);
    const v = r.revealLine({ answer: 'Fantasia', reveal: 'Walt called it his big experiment!' }, ana);
    assert.equal(count(v, 'fantasia'), 1, v);
  }
});

test('light and off narration drop quips and intros', () => {
  const r = room();
  assert.equal(r.settings.narration, 'light');
  const t = r.revealLine({ answer: 'Fantasia', reveal: 'The correct answer is Fantasia! Long quip here.' }, ana);
  assert.ok(!/quip/.test(t) && count(t, 'fantasia') === 1, t);
  assert.equal(r.revealLine({ answer: 'Fantasia', reveal: 'x' }, null), "It's Fantasia!");
  assert.equal(r.catLine(0), 'First up: Toons!');
  r.applySettings({ narration: 'full' });
  assert.equal(r.catLine(0), 'A long category intro.');
  r.applySettings({ narration: 'loud' });
  assert.equal(r.settings.narration, 'full');
  r.applySettings({ narration: 'off' });
  assert.equal(r.settings.voice, false, 'None shows as voice off on the TV');
  r.applySettings({ voice: true });
  assert.equal(r.settings.narration, 'light', 'turning TV voice on undoes None');
});
