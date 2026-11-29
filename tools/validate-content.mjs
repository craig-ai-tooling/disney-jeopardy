#!/usr/bin/env node
// Validates content/boards/*.json and content/finals/*.json. Usage: node tools/validate-content.mjs [--warnings] [--strict] [files...]
// --strict turns Jeopardy answer-form style checks (no question-form clues, `prefix` required) into errors.
import fs from 'node:fs';
import path from 'node:path';
import { PREFIXES } from '../server/match.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const VALUES = [200, 400, 600, 800, 1000];
const KINDS = ['film', 'theme', 'media', 'parks', 'fan'];
const SOURCE_HOSTS = /^https:\/\/((commons|upload)\.wikimedia\.org|[a-z0-9-]+\.fandom\.com|static\.wikia\.nocookie\.net|(www\.|image\.)?themoviedb\.org|image\.tmdb\.org|([a-z0-9-]+\.)*(disney|marvel|disneyplus|pixar|lucasfilm|starwars)\.com)\//;
const DIFFICULTIES = ['easy', 'medium', 'hard', 'superfan'];
const FORMATS = ['text', 'picture', 'zoom', 'video', 'palette', 'quote', 'emoji'];
const errors = [];
const warnings = [];
const err = (f, m) => errors.push(`${f}: ${m}`);
const warn = (f, m) => warnings.push(`${f}: ${m}`);
const strict = process.argv.includes('--strict');
const style = (f, m) => (strict ? err : warn)(f, m);
// Jeopardy answer form: the clue is a statement and the contestant gives the question. Only image/video clues may say "Name this…" or "Name these…".
const QUESTION_START = /^(which|what|whats|what's|who|whom|whose|who's|where|how|why|name|identify|guess|can you|do you|tell me)\b/i;
const NAME_THIS = /^(name|identify) (this|these)\b/i;
const OLD_REVEAL = /^\s*(\[[^\]]*\]\s*)?the correct answer is/i;
const kebab = (s) => typeof s === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);
const str = (s, max) => typeof s === 'string' && s.trim().length > 0 && (!max || s.length <= max);

function checkAnswerBlock(f, where, c, format = 'text') {
  if (!str(c.clue, 260)) err(f, `${where}: clue missing or > 260 chars`);
  else {
    const t = c.clue.trim();
    // A "?" that ends a sentence (not one closing quoted speech, or the title What If...?) means the clue still asks a question, e.g. "Which film? Hint: …".
    const unquoted = t.replace(/What If\.\.\.\?/g, ' ');
    if (/\?[!.…]*(\s|$)/.test(unquoted)) style(f, `${where}: clue asks a question ("?") (write a statement whose response is the answer)`);
    if (QUESTION_START.test(t) && !(NAME_THIS.test(t) && ['picture', 'zoom', 'video'].includes(format)))
      style(f, `${where}: clue starts like a question ("${t.split(/\s+/).slice(0, 2).join(' ')}…"); use answer form (only picture/zoom/video clues may start "Name this")`);
  }
  if (c.prefix === undefined) { if (strict) err(f, `${where}: prefix missing (one of ${PREFIXES.join(', ')})`); }
  else if (!PREFIXES.includes(c.prefix)) err(f, `${where}: prefix must be one of ${PREFIXES.join(', ')}`);
  if (!str(c.answer, 80)) err(f, `${where}: answer missing`);
  if (!Array.isArray(c.accept) || !c.accept.length || c.accept.some((a) => !str(a) || a !== a.toLowerCase()))
    err(f, `${where}: accept must be non-empty lowercase strings`);
  if (!Array.isArray(c.choices) || c.choices.length !== 4) err(f, `${where}: choices must have 4 entries`);
  else {
    if (c.choices[0] !== c.answer) err(f, `${where}: choices[0] must equal answer`);
    if (new Set(c.choices.map((x) => String(x).toLowerCase())).size !== 4) err(f, `${where}: choices not unique`);
  }
  if (!str(c.reveal, 300)) err(f, `${where}: reveal missing or > 300 chars`);
  else if (OLD_REVEAL.test(c.reveal)) err(f, `${where}: reveal starts with "The correct answer is" (write a quip that names the answer once)`);
}

const seenBoards = new Set();
function checkBoard(f, b) {
  if (!kebab(b.id)) err(f, 'id must be kebab-case');
  if (path.basename(f, '.json') !== b.id) err(f, 'file name must equal id');
  if (seenBoards.has(b.id)) err(f, 'duplicate board id');
  seenBoards.add(b.id);
  for (const k of ['title', 'theme', 'intro']) if (!str(b[k])) err(f, `${k} missing`);
  if (!Array.isArray(b.tags) || !b.tags.length) err(f, 'tags missing');
  if (!DIFFICULTIES.includes(b.difficulty)) err(f, `difficulty must be one of ${DIFFICULTIES}`);
  const checkArt = (w, art, want) => {
    if (art === undefined) return;
    if (!str(art.prompt)) err(f, `${w}: art.prompt missing`);
    if (art.file !== want) err(f, `${w}: art.file should be ${want}`);
  };
  checkArt('board', b.art, `media/${b.id}.jpg`);
  if (!Array.isArray(b.categories) || b.categories.length !== 5) return err(f, 'need exactly 5 categories');
  let dd = 0, pictures = 0;
  const catIds = new Set();
  for (const cat of b.categories) {
    const w = `category ${cat.id}`;
    if (!kebab(cat.id) || catIds.has(cat.id)) err(f, `${w}: bad or duplicate id`);
    catIds.add(cat.id);
    if (!str(cat.title, 40)) err(f, `${w}: title missing or > 40 chars`);
    if (!KINDS.includes(cat.kind)) err(f, `${w}: kind must be one of ${KINDS}`);
    if (!FORMATS.includes(cat.format)) err(f, `${w}: format must be one of ${FORMATS}`);
    if (!str(cat.intro)) err(f, `${w}: intro missing`);
    checkArt(w, cat.art, `media/${b.id}--${cat.id}.jpg`);
    if (!Array.isArray(cat.clues) || cat.clues.length !== 5) { err(f, `${w}: need 5 clues`); continue; }
    cat.clues.forEach((c, i) => {
      const cw = `${w} ${c.value}`;
      if (c.value !== VALUES[i]) err(f, `${cw}: values must be ${VALUES}`);
      checkAnswerBlock(f, cw, c, c.format || cat.format);
      if (c.dailyDouble) { dd++; if (c.value < 600) err(f, `${cw}: daily double must be 600+`); }
      if (c.media) {
        const ext = c.media.type === 'video' ? 'mp4' : 'jpg';
        if (!['image', 'video'].includes(c.media.type)) err(f, `${cw}: media.type must be image|video`);
        const src = c.media.source;
        if (src) {
          if (!SOURCE_HOSTS.test(src.url || '')) err(f, `${cw}: media.source.url must be on Wikimedia Commons, Fandom, TMDB or an official Disney/Marvel site`);
          if (!str(src.license) || !str(src.author)) err(f, `${cw}: media.source needs license and author`);
          if (!fs.existsSync(path.join(root, 'content', c.media.file))) err(f, `${cw}: sourced media file ${c.media.file} not committed`);
        } else if (!str(c.media.prompt)) err(f, `${cw}: media.prompt (or media.source) missing`);
        const want = `media/${b.id}--${cat.id}-${c.value}.${ext}`;
        if (c.media.file !== want) err(f, `${cw}: media.file should be ${want}`);
      }
      if (['picture', 'zoom', 'video'].includes(cat.format) && !c.media) err(f, `${cw}: ${cat.format} needs media`);
      // Picture-only clue: the image IS the clue, shown nearly full-screen; the clue text is just a short caption.
      if (c.format !== undefined && !FORMATS.includes(c.format)) err(f, `${cw}: format must be one of ${FORMATS}`);
      if ((c.format || cat.format) === 'picture' && c.media?.type === 'image') pictures++;
      if (c.format === 'picture') {
        if (c.media?.type !== 'image') err(f, `${cw}: picture-only clue needs an image`);
        else if (!c.media.source) warn(f, `${cw}: picture-only clue should use real artwork (media.source)`);
        if (!str(c.clue, 80)) err(f, `${cw}: picture-only caption must be <= 80 chars`);
      }
      if (cat.format === 'palette' && !(Array.isArray(c.palette) && c.palette.length >= 3 && c.palette.every((h) => /^#[0-9a-fA-F]{6}$/.test(h))))
        err(f, `${cw}: palette needs 3-6 #rrggbb colours`);
      if (cat.format === 'quote' && !str(c.quote, 140)) err(f, `${cw}: quote missing`);
    });
  }
  if (dd !== 1) err(f, `board must have exactly 1 dailyDouble (has ${dd})`);
  if (pictures < 2) err(f, `board needs at least 2 picture-only clues (has ${pictures})`);
}

const seenFilms = new Set();
function checkFinals(f, arr) {
  if (!Array.isArray(arr)) return err(f, 'finals file must be an array');
  arr.forEach((x, i) => {
    const w = `final ${i} (${x.film})`;
    if (!str(x.film) || !str(x.category)) err(f, `${w}: film/category missing`);
    // The same film may appear in several finals files as long as the clue differs.
    const k = `${x.film}|${String(x.clue).toLowerCase()}`;
    if (seenFilms.has(k)) err(f, `${w}: duplicate final`);
    seenFilms.add(k);
    checkAnswerBlock(f, w, x);
  });
}

const dir = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.endsWith('.json')).map((n) => path.join(d, n)) : []);
const fileArgs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const files = fileArgs.length ? fileArgs.map((p) => path.resolve(p))
  : [...dir(path.join(root, 'content/boards')), ...dir(path.join(root, 'content/finals'))];
let boards = 0, clues = 0, finals = 0;
for (const f of files) {
  let data;
  try { data = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { err(f, `invalid JSON: ${e.message}`); continue; }
  if (f.includes(`${path.sep}finals${path.sep}`)) { checkFinals(f, data); finals += data.length || 0; }
  else { checkBoard(f, data); boards++; clues += (data.categories || []).reduce((n, c) => n + (c.clues?.length || 0), 0); }
}
if (warnings.length) console.warn(`${warnings.length} warning(s)${process.argv.includes('--warnings') ? `:\n${warnings.join('\n')}` : ' (run with --warnings to list)'}`);
if (errors.length) { console.error(errors.join('\n')); console.error(`\n${errors.length} error(s)`); process.exit(1); }
console.log(`ok: ${boards} boards, ${clues} clues, ${finals} finals`);
