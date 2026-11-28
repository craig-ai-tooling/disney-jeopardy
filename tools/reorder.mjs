#!/usr/bin/env node
// Re-orders the clues of one category by difficulty, renaming their media files to match the new values.
// Usage: node tools/reorder.mjs <board-id> <category-id> <old values in new order>
//   e.g. node tools/reorder.mjs castle-hunt storybook-castles-irl 400,200,600,1000,800
//   puts the old $400 clue at $200, the old $200 at $400, ... The Daily Double stays on its slot (value), not the clue.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const VALUES = [200, 400, 600, 800, 1000];
const [boardId, catId, order] = process.argv.slice(2);
const file = path.join(root, 'content/boards', `${boardId}.json`);
if (!order || !fs.existsSync(file)) { console.error('usage: node tools/reorder.mjs <board-id> <category-id> 400,200,600,1000,800'); process.exit(2); }
const olds = order.split(',').map(Number);
if (olds.length !== 5 || [...olds].sort((a, b) => a - b).join() !== VALUES.join()) { console.error('order must be a permutation of 200,400,600,800,1000'); process.exit(2); }
const board = JSON.parse(fs.readFileSync(file, 'utf8'));
const cat = board.categories.find((c) => c.id === catId);
if (!cat) { console.error(`no category ${catId} in ${boardId}`); process.exit(2); }

const ddSlot = cat.clues.findIndex((c) => c.dailyDouble);
const byValue = new Map(cat.clues.map((c) => [c.value, c]));
const moves = [];
cat.clues = olds.map((old, i) => {
  const c = byValue.get(old);
  const value = VALUES[i];
  if (c.media?.file && old !== value) {
    const ext = path.extname(c.media.file);
    const want = `media/${boardId}--${catId}-${value}${ext}`;
    moves.push([c.media.file, want]);
    c.media.file = want;
  }
  return { ...c, value };
});
cat.clues.forEach((c, i) => { if ('dailyDouble' in c || i === ddSlot) c.dailyDouble = i === ddSlot; });

const abs = (f) => path.join(root, 'content', f);
const sources = new Set(moves.map(([from]) => from));
const clobber = moves.filter(([from, to]) => fs.existsSync(abs(from)) && fs.existsSync(abs(to)) && !sources.has(to));
if (clobber.length) { console.error(`refusing to overwrite media not referenced by this category: ${clobber.map(([, to]) => to).join(', ')}`); process.exit(1); }
// Two-phase rename so swapped files don't overwrite each other.
const staged = moves.filter(([from]) => fs.existsSync(abs(from))).map(([from, to]) => { const tmp = `${abs(from)}.reorder-tmp`; fs.renameSync(abs(from), tmp); return [tmp, abs(to)]; });
for (const [tmp, to] of staged) fs.renameSync(tmp, to);
fs.writeFileSync(file, `${JSON.stringify(board, null, 2)}\n`);
console.log(`${boardId}/${catId}: ${olds.join(',')} -> ${VALUES.join(',')}; moved ${staged.length} media file(s)`);
