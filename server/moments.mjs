// Chet moments: pre-rendered full-body clips of Chet (public/theme/hosts/moments) with the line's voice baked in.
// Each clip is H.264 with the colour picture on top and its alpha matte below (w x h is one half), which both TVs
// recombine into a transparent overlay. Lines are written for Chet's own voice, so other hosts never use them.
import { CLIPS } from './moments.data.mjs';

export const MOMENT_SIDE = { cold: 'right', dailyDouble: 'left', finalIntro: 'right', podium: 'left' };
export const MOMENTS = CLIPS.map((c) => ({ ...c, src: `/theme/hosts/moments/${c.id}.mp4`, side: MOMENT_SIDE[c.kind] || 'right' }));

// An unseen variant of `kind`; once every variant has played the pool starts over.
export function pickMoment(kind, seen) {
  const all = MOMENTS.filter((m) => m.kind === kind);
  if (!all.length) return null;
  let fresh = all.filter((m) => !seen.has(m.id));
  if (!fresh.length) { for (const m of all) seen.delete(m.id); fresh = all; }
  const m = fresh[Math.floor(Math.random() * fresh.length)];
  seen.add(m.id);
  return m;
}
