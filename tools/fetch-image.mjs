#!/usr/bin/env node
// Downloads a real image for a clue, crops/resizes it with ImageMagick and prints the media block.
// Usage: node tools/fetch-image.mjs <file-page-url> <media/board--cat-value.jpg> [--crop x,y,w,h] [--max 1600] [--quality 82] [--im "<extra convert args>"]
//   <file-page-url>: a Wikimedia Commons or Fandom "File:" page (license/author read from the wiki), or any image URL
//   with --image <direct-url> --license "..." --author "..." (TMDB, official Disney/Marvel sites).
//   --crop takes fractions of the original (0-1): left,top,width,height. Tight crops make $800/$1000 harder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const UA = 'disney-jeopardy-content/1.0 (https://github.com/craig-ai-tooling/disney-jeopardy)';
const [page, out, ...rest] = process.argv.slice(2);
const opt = {};
for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, '')] = rest[i + 1];
if (!page || !out || !/^media\/[a-z0-9-]+\.jpg$/.test(out)) {
  console.error('usage: node tools/fetch-image.mjs <file-page-url> media/<board>--<cat>-<value>.jpg [--crop x,y,w,h] [--max 1600] [--quality 82] [--im "..."] [--image url --license l --author a]');
  process.exit(2);
}
const strip = (h) => String(h || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

async function wikiInfo(u) {
  const url = new URL(u);
  const title = decodeURIComponent(url.pathname.replace(/^\/wiki\//, ''));
  const api = url.hostname.endsWith('fandom.com') ? `${url.origin}/api.php` : `${url.origin}/w/api.php`;
  const q = `${api}?action=query&format=json&prop=imageinfo&iiprop=url|extmetadata|size&titles=${encodeURIComponent(title)}`;
  const r = await (await fetch(q, { headers: { 'user-agent': UA } })).json();
  const ii = Object.values(r.query?.pages || {})[0]?.imageinfo?.[0];
  if (!ii) throw new Error(`no imageinfo for ${title}`);
  const m = ii.extmetadata || {};
  const fandom = url.hostname.endsWith('fandom.com');
  return {
    image: ii.url,
    license: fandom ? 'Copyrighted; used under fair use' : strip(m.LicenseShortName?.value) || 'unknown',
    author: fandom ? (url.hostname.startsWith('pixar') ? 'Disney/Pixar' : url.hostname.startsWith('marvel') ? 'Marvel' : url.hostname.startsWith('starwars') ? 'Lucasfilm' : 'Walt Disney Pictures / Disney Television') : strip(m.Artist?.value) || 'unknown',
    width: ii.width, height: ii.height,
  };
}

const isWiki = /^https:\/\/([a-z0-9-]+\.fandom\.com|commons\.wikimedia\.org)\/wiki\/File:/.test(page);
const info = isWiki ? await wikiInfo(page) : { image: opt.image || page, license: opt.license, author: opt.author };
if (opt.license) info.license = opt.license;
if (opt.author) info.author = opt.author;
if (!info.license || !info.author) { console.error('need --license and --author for non-wiki sources'); process.exit(2); }

const res = await fetch(info.image, { headers: { 'user-agent': UA } });
if (!res.ok) throw new Error(`download failed ${res.status} ${info.image}`);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dj-fetch-'));
const tmp = path.join(tmpDir, 'orig');
process.on('exit', () => fs.rmSync(tmpDir, { recursive: true, force: true }));
fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
// Normalise orientation first so --crop fractions refer to the image as displayed.
const upright = path.join(tmpDir, 'upright.png');
execFileSync('convert', [`${tmp}[0]`, '-auto-orient', '-background', 'white', '-flatten', upright]);

const args = [upright];
if (opt.crop) {
  const [x, y, w, h] = opt.crop.split(',').map(Number);
  if ([x, y, w, h].some((n) => !(n >= 0 && n <= 1)) || !w || !h) throw new Error('--crop wants fractions x,y,w,h');
  const [W, H] = execFileSync('identify', ['-format', '%w %h', upright]).toString().split(' ').map(Number);
  args.push('-crop', `${Math.round(w * W)}x${Math.round(h * H)}+${Math.round(x * W)}+${Math.round(y * H)}`, '+repage');
}
const max = Number(opt.max || 1600);
args.push('-resize', `${max}x${max}>`, ...(opt.im ? opt.im.split(' ') : []), '-strip', '-interlace', 'JPEG', '-quality', String(opt.quality || 82), path.join(root, 'content', out));
execFileSync('convert', args);
const size = fs.statSync(path.join(root, 'content', out)).size;
const dims = execFileSync('identify', ['-format', '%wx%h', path.join(root, 'content', out)]).toString();
console.error(`wrote content/${out} ${dims} ${(size / 1024).toFixed(0)} KB`);
console.log(JSON.stringify({ type: 'image', file: out, source: { url: isWiki ? page : (opt.page || page), license: info.license, author: info.author } }, null, 2));
