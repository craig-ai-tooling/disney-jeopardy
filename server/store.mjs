// Per-TV play history (which clues/finals were already used) so games don't repeat, plus the TV's top-5 Hall of Fame.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(dataDir) {
    this.path = path.join(dataDir, 'history.json');
    try { this.data = JSON.parse(fs.readFileSync(this.path, 'utf8')); } catch { this.data = { tvs: {} }; }
    this.timer = null;
  }
  // Reading a TV that never finished a clue leaves nothing behind; only play is stored.
  tv(id) { return this.data.tvs[this.#key(id)] || { seen: {}, boards: {}, finals: {}, games: 0 }; }
  #key(id) { return String(id || 'anon').slice(0, 64); }
  #entry(id) { return (this.data.tvs[this.#key(id)] ??= this.tv(id)); }
  markClue(tvId, clueId) { this.#entry(tvId).seen[clueId] = Date.now(); this.save(); }
  markFinal(tvId, film) { this.#entry(tvId).finals[film] = Date.now(); this.save(); }
  markBoard(tvId, boardId) { const t = this.#entry(tvId); t.boards[boardId] = Date.now(); t.games++; this.save(); }
  highScores(tvId) { return this.tv(tvId).scores || []; }
  // Adds this game's positive scores; returns the entries that made the top 5.
  addScores(tvId, entries) {
    const t = this.#entry(tvId);
    const fresh = entries.filter((e) => e.score > 0);
    if (!fresh.length) return [];
    t.scores = [...(t.scores || []), ...fresh].sort((a, b) => (b.score - a.score) || (a.at - b.at)).slice(0, 5);
    this.save();
    return fresh.filter((e) => t.scores.includes(e));
  }
  // Forgets played clues/boards but keeps the Hall of Fame.
  reset(tvId) { const scores = this.highScores(tvId); delete this.data.tvs[this.#key(tvId)]; if (scores.length) this.#entry(tvId).scores = scores; this.save(); }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      try {
        fs.writeFileSync(`${this.path}.tmp`, JSON.stringify(this.data));
        fs.renameSync(`${this.path}.tmp`, this.path);
      } catch (e) { console.error(`history save: ${e.message}`); }
    }, 500);
  }
}
