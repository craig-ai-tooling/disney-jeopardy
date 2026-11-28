#!/usr/bin/env node
// Heuristic difficulty report for content/boards. It can't judge trivia, but it flags categories worth a human look:
// the $1000 answer is far more famous than the lower rows, distractors get easier going up, or the ramp is flat.
// Also counts picture-only clues per board and old-style "The correct answer is" reveals.
// Usage: node tools/difficulty-report.mjs [--board id]... [--all] [--json]
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const argv = process.argv.slice(2);
const only = new Set(argv.flatMap((a, i) => (argv[i - 1] === '--board' ? [a] : [])));
const dir = path.join(root, 'content/boards');
const boards = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort().map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')));
const finals = fs.readdirSync(path.join(root, 'content/finals')).filter((n) => n.endsWith('.json')).flatMap((n) => JSON.parse(fs.readFileSync(path.join(root, 'content/finals', n), 'utf8')));

const norm = (s) => ` ${String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;
const core = (s) => norm(s).replace(/^ (the|a|an) /, ' ');
const words = (s) => norm(s).trim().split(' ').filter((w) => w.length > 2 && !['the', 'and', 'for', 'her', 'his'].includes(w));
// Fame: how often the answer shows up anywhere else in the bank. Mickey and Elsa appear everywhere; deep cuts don't.
const corpus = [...boards.flatMap((b) => b.categories.flatMap((c) => c.clues)), ...finals].map((q) => norm(`${q.clue} ${q.answer} ${(q.choices || []).join(' ')}`));
const fameCache = new Map();
const fame = (ans) => {
  const k = core(ans);
  if (!fameCache.has(k)) fameCache.set(k, k.trim().length < 3 ? 0 : corpus.filter((t) => t.includes(k)).length - 1);
  return fameCache.get(k);
};
// Distractor closeness: shared words / similar shape with the answer make multiple choice harder.
const closeness = (q) => {
  const a = new Set(words(q.answer));
  return (q.choices || []).slice(1).reduce((s, ch) => {
    const w = words(ch);
    const shared = w.filter((x) => a.has(x)).length / Math.max(1, Math.max(a.size, w.length));
    const shape = 1 - Math.min(1, Math.abs(String(ch).length - String(q.answer).length) / Math.max(8, String(q.answer).length));
    return s + shared + 0.3 * shape;
  }, 0) / 3;
};
const deep = /\b(1[89]\d\d|20\d\d|voice[sd]?|voiced|composer|animator|imagineer|directed|director|original(ly)?|cut|deleted|issue|comics?|debut(ed)?|first appear|opening day|ride vehicle|track|patent|codename|working title)\b/i;
const score = (q) => -Math.log2(2 + fame(q.answer)) + (deep.test(`${q.clue} ${q.answer}`) ? 0.8 : 0) + closeness(q) * 1.5;

function spearman(xs) {
  const r = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]).map((p, rank) => [p[1], rank]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
  const n = xs.length; const d2 = r.reduce((s, ri, i) => s + (ri - i) ** 2, 0);
  return 1 - (6 * d2) / (n * (n * n - 1));
}

const report = [];
for (const b of boards) {
  if (only.size && !only.has(b.id)) continue;
  const cats = b.categories.map((c) => {
    const s = c.clues.map(score);
    const rho = spearman(s);
    const f = c.clues.map((q) => fame(q.answer));
    const flags = [];
    if (rho <= 0.2) flags.push(`flat/inverted ramp (rho ${rho.toFixed(2)})`);
    if (f[4] > Math.max(3, 2 * Math.min(...f.slice(0, 3)))) flags.push(`$1000 answer is very common in the bank (${f[4]} mentions vs ${f.slice(0, 3).join('/')})`);
    if (closeness(c.clues[4]) + 0.05 < closeness(c.clues[0])) flags.push('$1000 distractors are less close than $200');
    return { id: c.id, title: c.title, format: c.format, rho: Number(rho.toFixed(2)), fame: f, flags, pictureOnly: c.clues.filter((q) => q.format === 'picture').length };
  });
  const clues = b.categories.flatMap((c) => c.clues);
  report.push({
    id: b.id, difficulty: b.difficulty, cats,
    pictureOnly: cats.reduce((n, c) => n + c.pictureOnly, 0),
    pictureCategory: cats.some((c) => c.pictureOnly === 5),
    oldReveals: clues.filter((q) => /^\s*(\[[^\]]*\]\s*)?the correct answer is/i.test(q.reveal)).length,
    dd: clues.find((q) => q.dailyDouble)?.value,
  });
}

if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else printText();

function printText() {
const flagged = report.flatMap((b) => b.cats.filter((c) => c.flags.length).map((c) => ({ b, c })));
for (const b of report) {
  const fl = b.cats.filter((c) => c.flags.length || argv.includes('--all'));
  const warn = [b.pictureOnly < 2 && `only ${b.pictureOnly} picture-only clue(s)`, b.oldReveals && `${b.oldReveals} "The correct answer is" reveal(s)`].filter(Boolean);
  if (!fl.length && !warn.length) continue;
  console.log(`${b.id} [${b.difficulty}]${b.pictureCategory ? ' (picture category)' : ''}${warn.length ? ` — ${warn.join('; ')}` : ''}`);
  for (const c of fl) console.log(`  ${c.id} (${c.format}) rho ${c.rho} fame ${c.fame.join('/')}${c.flags.length ? ` — ${c.flags.join('; ')}` : ''}`);
}
const n = report.length;
console.log(`\n${n} boards: ${flagged.length}/${n * 5} categories flagged; picture-only clues ${report.reduce((s, b) => s + b.pictureOnly, 0)} (boards with >=2: ${report.filter((b) => b.pictureOnly >= 2).length}); full picture categories ${report.filter((b) => b.pictureCategory).length}; old-style reveals ${report.reduce((s, b) => s + b.oldReveals, 0)}`);
}
