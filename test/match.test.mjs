import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, response } from '../server/match.mjs';

const olaf = { answer: 'Olaf', prefix: 'Who is', accept: ['olaf'], choices: ['Olaf', 'Sven', 'Kristoff', 'Hans'] };
const sm = { answer: 'Space Mountain', accept: ['space mountain'], choices: ['Space Mountain', 'Big Thunder Mountain', 'Splash Mountain', 'Matterhorn'] };

test('answers count with or without the question phrasing', () => {
  for (const s of ['Olaf', 'who is olaf', 'Who is Olaf?', "Who's Olaf", 'whos olaf', 'what is olaf', 'Who was Olaf', 'Who’s Olaf'])
    assert.equal(judge(s, olaf).verdict, 'correct', s);
  for (const s of ['Space Mountain', 'What is Space Mountain?', "what's space mountain", 'where is space mountain', 'What are Space Mountain', 'What’re Space Mountain'])
    assert.equal(judge(s, sm).verdict, 'correct', s);
  assert.equal(judge('who is sven', olaf).verdict, 'wrong');
  assert.equal(judge('what is big thunder mountain', sm).verdict, 'wrong');
});

test('response() phrases the answer as a Jeopardy question', () => {
  assert.equal(response(olaf), 'Who is Olaf?');
  assert.equal(response(sm), 'What is Space Mountain?');
  assert.equal(response({ answer: 'A rabbit' }), 'What is a rabbit?');
  assert.equal(response({ answer: "A Bug's Life" }), "What is A Bug's Life?");
  assert.equal(response({ answer: 'The monorail' }), 'What is the monorail?');
  assert.equal(response({ answer: 'His shadow' }), 'What is his shadow?');
  assert.equal(response({ answer: 'Her heart' }), 'What is her heart?');
  assert.equal(response({ answer: 'The Seven Dwarfs', prefix: 'Who are' }), 'Who are The Seven Dwarfs?');
  assert.equal(response({ answer: 'Bibbidi-Bobbidi-Boo!' }), 'What is Bibbidi-Bobbidi-Boo!');
});
