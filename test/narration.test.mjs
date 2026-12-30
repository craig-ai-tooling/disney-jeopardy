import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rooms } from '../server/game.mjs';

function room() {
  const store = { tv: () => ({ seen: {}, boards: {}, finals: {}, games: 0 }), markBoard() {}, highScores: () => [], addScores: () => [] };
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

test('the answer clock pauses while a spoken answer is heard', () => {
  const r = room();
  const p = { id: 'p1', name: 'Ana' };
  r.players.set(p.id, p);
  r.broadcast = () => {};
  r.clue = { answerer: p.id, attempted: new Set([p.id]), eliminated: new Set(), q: { answer: 'Olaf' } };
  r.phase = 'answering';
  r.setTimer(4000, () => {});
  r.holdAnswer(p);
  assert.ok(r.clue.held > 3000 && r.clue.held <= 4000);
  r.holdAnswer(p);
  assert.ok(r.clue.held > 3000, 'a second hold keeps the saved time');
  r.resumeAnswer(p);
  assert.equal(r.clue.held, 0);
  assert.ok(r.deadline - Date.now() > 5000, 'at least 6s left after a failed hearing');
  for (let i = 0; i < 5; i++) { r.holdAnswer(p); r.resumeAnswer(p); }
  assert.equal(r.clue.holds, 3, 'pauses are capped');
  r.clue.mode = 'mc'; r.clue.holds = 0; r.holdAnswer(p);
  assert.equal(r.clue.held, 0, 'no pause for multiple choice');
  r.clearTimer();
});

// A room on its board with one clue, whose pick callout is a ready clip of `callMs`.
function boardRoom(callMs, dailyDouble = false) {
  const r = room();
  const q = { id: 'q1', value: 400, clue: 'This snowman loves summer.', answer: 'Olaf', choices: ['Olaf', 'Sven'], reveal: 'Olaf!', dailyDouble };
  r.board.categories[0].clues = [q];
  r.rooms.store.markClue = () => {};
  r.rooms.voice = { prefetch() {}, cached: (text) => `/voice/${text.includes('$400') ? 'ca11' : 'c1e0'}.mp3`, durationMs: (url) => (url.includes('ca11') ? callMs : 1000) };
  clearTimeout(r.bcast);
  const said = [];
  r.tv = {};
  r.broadcast = () => {};
  r.sendTo = (_, m) => { if (m.t === 'say') said.push({ ...m, at: Date.now() }); };
  const p = { id: 'p1', name: 'Ana', score: 0, ws: {} };
  r.players.set(p.id, p);
  r.control = p.id;
  r.phase = 'board';
  return { r, said };
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the host finishes calling the dollar amount before reading the clue', async () => {
  const { r, said } = boardRoom(2600);
  r.pick('q1', null);
  assert.match(said[0].text, /for \$400!$/);
  await wait(2300);
  assert.equal(said.length, 1, 'still calling: the clue must not start over it');
  r.readDone(said[0].tag);
  assert.equal(r.phase, 'reading', 'the end of the callout does not open the buzzers');
  await wait(400);
  assert.equal(said.length, 2);
  assert.match(said[1].text, /snowman/);
  r.clearTimer();
});

test('a TV that never reports the callout still gets the clue after the clip', async () => {
  const { r, said } = boardRoom(1000);
  r.pick('q1', null);
  await wait(2300);
  assert.equal(said.length, 1);
  await wait(800);
  assert.equal(said.length, 2, 'clip + slack + gap = 2.75 s');
  r.clearTimer();
});

test('a short callout keeps the zoom pace, and a Daily Double waits for the amount too', async () => {
  const a = boardRoom(900);
  a.r.pick('q1', null);
  await wait(900);
  a.r.readDone(a.said[0].tag);
  await wait(500);
  assert.equal(a.said.length, 1, 'the zoom is still playing');
  await wait(400);
  assert.equal(a.said.length, 2);
  a.r.clearTimer();

  const b = boardRoom(4000, true);
  b.r.pick('q1', null);
  assert.equal(b.r.phase, 'ddWager');
  await wait(3700);
  assert.equal(b.said.length, 1, 'the sting line waits for the amount');
  b.r.readDone(b.said[0].tag);
  await wait(400);
  assert.equal(b.said.length, 2);
  b.r.clearTimer();
});

test('a quick Daily Double wager does not cut off the dollar amount', async () => {
  const { r, said } = boardRoom(2600, true);
  r.pick('q1', null);
  r.wager(r.players.get('p1'), 500);
  assert.equal(r.dd.wager, 500);
  assert.equal(r.phase, 'reading');
  await wait(600);
  assert.equal(said.length, 1, 'the clue waits for the callout');
  r.readDone(said[0].tag);
  await wait(400);
  assert.equal(said.length, 2);
  assert.match(said[1].text, /snowman/);
  r.clearTimer();
});
