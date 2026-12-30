// Room state machine. The server is authoritative for buzzing, scoring and timing; the TV renders and narrates.
import crypto from 'node:crypto';
import { judge, response } from './match.mjs';
import { pick as line, plain } from './lines.mjs';
import { coldOpen } from './coldopens.mjs';
import { HOSTS, hostById, voiceFor } from './hosts.mjs';
import { pickMoment } from './moments.mjs';

const VALUES = [200, 400, 600, 800, 1000];
const COLORS = ['#ffcf3f', '#4fc3ff', '#ff6fae', '#7dff8a', '#c08cff', '#ff8a3d', '#3dffe0', '#ff4f4f', '#b6ff3d', '#ffffff', '#ffa8e0', '#8ab4ff'];
const AVATARS = ['castle', 'star', 'crown', 'rocket', 'shell', 'apple', 'lamp', 'slipper', 'rose', 'wand', 'balloon', 'teacup'];
const DIFFICULTIES = ['easy', 'medium', 'hard', 'superfan'];
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const SCALE = Number(process.env.TIME_SCALE || 1);
const HYPE = ['[excited]', '[playfully]', '[dramatically]'];
const core = (t) => plain(t).toLowerCase().replace(/^(a|an|the)\s+/, '').replace(/[^a-z0-9 ]/g, '').trim();
const mentions = (text, q) => { const t = ` ${core(text).replace(/\s+/g, ' ')} `; return [q.answer, ...(q.accept || [])].map(core).some((a) => a && t.includes(` ${a.replace(/\s+/g, ' ')} `)); };
const hype = (t) => (!t || /^\s*\[/.test(t) ? t : `${HYPE[t.length % HYPE.length]} ${t}`);
const BUZZ_WINDOW = 250;
const MAX_ROOMS = Number(process.env.MAX_ROOMS || 2000);
const EMPTY_ROOM_MS = 15 * 60e3; // no TV and nobody ever joined
const cleanName = (n) => String(n ?? '').replace(/[\[\]\u0000-\u001f\u007f\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16).trim();
const NARRATION = ['off', 'light', 'full'];
const T = { buzz: 9000, answer: 15000, answerTyped: 22000, ddWager: 25000, finalWager: 35000, finalThink: 35000, ruling: 20000, reveal: 6000, earlyLock: 300, draft: 30000, pick: 1600, ddSting: 1800, callGap: 250, callSlack: 1500 };

const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const now = () => Date.now();
const id = (n = 9) => crypto.randomBytes(n).toString('base64url');

export class Rooms {
  constructor({ content, store, voice, media }) {
    Object.assign(this, { content, store, voice, media });
    this.rooms = new Map();
  }
  newCode() {
    for (;;) {
      const c = Array.from({ length: 4 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
      if (!this.rooms.has(c)) return c;
    }
  }
  hasTv(tvId) { return [...this.rooms.values()].some((r) => r.tvId === tvId); }
  forTv(tvId) {
    for (const r of this.rooms.values()) if (r.tvId === tvId) return r;
    if (this.rooms.size >= MAX_ROOMS) this.sweep();
    if (this.rooms.size >= MAX_ROOMS) return null;
    const r = new Room(this, this.newCode(), tvId);
    this.rooms.set(r.code, r);
    return r;
  }
  get(code) { return this.rooms.get(String(code || '').toUpperCase()); }
  sweep() {
    for (const [c, r] of this.rooms) if (!r.tv && ![...r.players.values()].some((p) => p.ws) && now() - r.touched > (r.players.size ? 6 * 3600e3 : EMPTY_ROOM_MS)) { r.clearTimer(); this.rooms.delete(c); }
  }
}

export class Room {
  constructor(rooms, code, tvId) {
    this.rooms = rooms;
    this.code = code;
    this.tvId = tvId;
    this.tv = null;
    this.players = new Map();
    this.settings = { mode: 'mc', moderator: null, negatives: true, buzzMs: T.buzz, voice: true, host: 'chet', autoAdvance: true, narration: 'light' };
    this.host = HOSTS[0];
    this.hostVotes = new Map();
    this.phase = 'lobby';
    this.touched = now();
    this.timer = null;
    this.deadline = 0;
    this.board = null;
    this.chooseBoard();
  }

  // ---------- content selection ----------
  chooseBoard(boardId, difficulty) {
    const { content, store } = this.rooms;
    const hist = store.tv(this.tvId);
    if (boardId && content.byId.has(boardId)) this.board = content.byId.get(boardId);
    else {
      const level = DIFFICULTIES.includes(difficulty) ? content.boards.filter((b) => b.difficulty === difficulty) : content.boards;
      const pool = level.filter((b) => b.id !== this.board?.id);
      const scored = pool.map((b) => ({ b, played: hist.boards[b.id] || 0, seen: b.categories.flatMap((c) => c.clues).filter((c) => hist.seen[c.id]).length }));
      scored.sort((x, y) => (x.played - y.played) || (x.seen - y.seen) || (Math.random() - 0.5));
      this.board = scored[0]?.b || level[0] || content.boards[0] || null;
    }
    this.used = new Set();
    this.broadcast();
  }

  prefetchBoard() {
    const b = this.board;
    if (!b || !this.settings.voice || this.settings.narration === 'off') return;
    const v = this.rooms.voice;
    const who = voiceFor(this.host);
    const full = this.chatter();
    const lines = full ? [[b.intro, who]] : [];
    b.categories.forEach((c, i) => {
      lines.push([this.catLine(i), who]);
      for (const q of c.clues) lines.push([this.pickLine(c, q), who], [hype(q.clue), who], ...(full ? [[q.reveal, who]] : [[`It's ${q.answer}!`, who]]));
    });
    v.prefetch(lines);
  }

  boardList() {
    const hist = this.rooms.store.tv(this.tvId);
    return this.rooms.content.boards.map((b) => ({ id: b.id, title: b.title, theme: b.theme, difficulty: b.difficulty, played: Boolean(hist.boards[b.id]), art: this.rooms.media.url(b.art?.file) }));
  }

  // ---------- connections ----------
  attachTv(ws) {
    if (this.tv && this.tv !== ws) try { this.tv.close(4000, 'replaced'); } catch {}
    this.tv = ws;
    this.touched = now();
    this.sendTo(ws, this.view('tv'));
  }
  detach(ws) {
    if (this.tv === ws) this.tv = null;
    for (const p of this.players.values()) if (p.ws === ws) { p.ws = null; p.lastSeen = now(); }
    this.broadcast();
  }

  // Every phone in the room can read player ids, so a seat is only given back to the phone that holds its key.
  seat(pid, key) {
    const p = this.players.get(pid);
    return p && typeof key === 'string' && key === p.key ? p : null;
  }

  join(ws, { pid, key, name, avatar }) {
    this.touched = now();
    name = cleanName(name);
    let p = this.seat(pid, key) || this.players.get(ws.pid);
    if (!p) {
      if (this.players.size >= 12) return this.sendTo(ws, { t: 'error', msg: 'Room is full (12 players).' });
      const used = new Set([...this.players.values()].map((x) => x.color));
      p = { id: id(), key: id(18), name: '', score: 0, color: COLORS.find((c) => !used.has(c)) || COLORS[0], avatar: AVATARS[this.players.size % AVATARS.length], alwaysMc: false, joined: now() };
      this.players.set(p.id, p);
      p.name = name;
      this.chatter() && this.say(`${name || 'A new player'} has entered the game!`, false, null, { personal: true });
    }
    p.name = name || p.name || 'Player';
    if (AVATARS.includes(avatar)) p.avatar = avatar;
    if (p.ws && p.ws !== ws) try { p.ws.close(4000, 'replaced'); } catch {}
    p.ws = ws;
    ws.pid = p.id;
    this.sendTo(ws, { t: 'joined', pid: p.id, key: p.key, code: this.code });
    this.broadcast();
  }

  captain() { return [...this.players.values()].sort((a, b) => a.joined - b.joined)[0]?.id || null; }

  // ---------- messages ----------
  onTv(m) {
    this.touched = now();
    switch (m.t) {
      case 'start': return this.start();
      case 'next': return this.advance();
      case 'pick': return this.pick(m.clue, null);
      case 'readDone': return this.readDone(m.seq);
      case 'board': return this.phase === 'lobby' && this.chooseBoard(m.id);
      case 'shuffle': return this.phase === 'lobby' && this.chooseBoard(null, m.difficulty);
      case 'settings': return this.applySettings(m.settings);
      case 'kick': this.players.delete(m.pid); return this.broadcast();
      case 'newGame': return this.reset();
      case 'draftDone': return this.finishDraft();
      case 'pitch': { const h = HOSTS[m.i]; if (h && this.phase === 'hostDraft') this.say(h.pitch, false, `pitch:${m.i}`, { voiceId: voiceFor(h) }); return this.broadcast(); }
      case 'resetHistory': this.rooms.store.reset(this.tvId); return this.chooseBoard();
      case 'override': return this.override(m.pid, m.correct);
    }
  }

  onPlayer(ws, m) {
    if (m.t === 'join') return this.join(ws, m);
    const p = this.players.get(ws.pid);
    if (!p) return this.sendTo(ws, { t: 'error', msg: 'Join first.' });
    this.touched = now();
    switch (m.t) {
      case 'buzz': return this.buzz(p, m);
      case 'answer': return this.answer(p, m);
      case 'listening': return m.on ? this.holdAnswer(p) : this.resumeAnswer(p);
      case 'pick': return this.pick(m.clue, p);
      case 'wager': return this.wager(p, m.amount);
      case 'rule': return this.rule(p, m.accept);
      case 'challenge': return this.challenge(p);
      case 'prefs': if (typeof m.alwaysMc === 'boolean') p.alwaysMc = m.alwaysMc; if (AVATARS.includes(m.avatar)) p.avatar = m.avatar; return this.broadcast();
      case 'start': return p.id === this.captain() && this.start();
      case 'next': return (p.id === this.captain() || p.id === this.settings.moderator) && this.advance();
      case 'settings': return p.id === this.captain() && this.applySettings(m.settings);
      case 'shuffle': return p.id === this.captain() && this.phase === 'lobby' && this.chooseBoard(null, m.difficulty);
      case 'board': return p.id === this.captain() && this.phase === 'lobby' && this.chooseBoard(m.id);
      case 'voteHost': return this.voteHost(p, m.id);
      case 'moderate': this.settings.moderator = m.on ? p.id : (this.settings.moderator === p.id ? null : this.settings.moderator); return this.broadcast();
    }
  }

  applySettings(s = {}) {
    if (['mc', 'typed', 'mixed'].includes(s.mode)) this.settings.mode = s.mode;
    if (typeof s.negatives === 'boolean') this.settings.negatives = s.negatives;
    if (typeof s.voice === 'boolean') this.settings.voice = s.voice;
    if (typeof s.autoAdvance === 'boolean') this.settings.autoAdvance = s.autoAdvance;
    // The TV's voice switch and the narration level stay in step: None means voice off.
    if (NARRATION.includes(s.narration)) { this.settings.narration = s.narration; this.settings.voice = s.narration !== 'off'; }
    else if (s.voice === true && this.settings.narration === 'off') this.settings.narration = 'light';
    if (HOSTS.some((h) => h.id === s.host)) this.settings.host = s.host;
    if ('moderator' in s) this.settings.moderator = this.players.has(s.moderator) ? s.moderator : null;
    if ([6000, 9000, 12000, 15000].includes(s.buzzMs)) this.settings.buzzMs = s.buzzMs;
    this.broadcast();
  }

  reset() {
    this.clearTimer();
    for (const p of this.players.values()) p.score = 0;
    this.phase = 'lobby';
    this.clue = null; this.final = null; this.dd = null; this.control = null;
    this.chooseBoard();
  }

  // ---------- flow ----------
  start() {
    if (this.phase !== 'lobby' || !this.board || !this.players.size) return;
    this.rooms.store.markBoard(this.tvId, this.board.id);
    this.used = new Set();
    this.control = shuffle([...this.players.keys()])[0];
    this.host = hostById(this.settings.host);
    this.streak = null; this.leader = null; this.ranks = null; this.runaway = false;
    this.coldOpen();
  }

  voteHost(p, hid) {
    if (this.phase !== 'hostDraft' || !HOSTS.some((h) => h.id === hid)) return;
    this.hostVotes.set(p.id, hid);
    if ([...this.players.values()].filter((x) => x.ws).every((x) => this.hostVotes.has(x.id))) return this.finishDraft();
    this.broadcast();
  }

  finishDraft() {
    if (this.phase !== 'hostDraft') return;
    this.clearTimer();
    const tally = new Map();
    for (const h of this.hostVotes.values()) tally.set(h, (tally.get(h) || 0) + 1);
    const top = Math.max(0, ...tally.values());
    const tied = top ? [...tally].filter(([, n]) => n === top).map(([h]) => h) : HOSTS.map((h) => h.id);
    this.host = hostById(shuffle(tied)[0]);
    this.coldOpen();
  }

  coldOpen() {
    this.phase = 'coldOpen';
    this.prefetchBoard();
    if (this.settings.narration === 'off') { this.broadcast(); return this.setTimer(1500, () => this.advance()); }
    const cold = coldOpen({ host: this.host.name, players: [...this.players.values()].map((p) => p.name), theme: this.board.theme });
    this.moment('cold', cold.text, true, 'cold', cold.named);
    this.broadcast();
  }

  // Fallback in case the TV's readDone never arrives (e.g. a later line interrupted this one).
  narrate(text, tag) {
    this.clearTimer();
    this.narrating = tag;
    Promise.resolve(this.say(text, true, tag)).then(() => {
      if (this.narrating === tag && !this.timer) this.setTimer((this.settings.narration === 'off' ? 1500 : 6000) + plain(text).split(/\s+/).length * 450, () => this.advance());
    });
    this.broadcast();
  }

  advance() {
    if (this.phase === 'coldOpen') {
      this.phase = 'intro';
      if (!this.chatter()) { this.phase = 'categories'; this.catIdx = 0; return this.narrate(this.catLine(0), 'cat:0'); }
      return this.narrate(`${this.board.intro}`, 'intro');
    }
    if (this.phase === 'intro') { this.phase = 'categories'; this.catIdx = 0; return this.narrate(this.catLine(0), 'cat:0'); }
    if (this.phase === 'categories') {
      this.catIdx++;
      if (this.catIdx < 5) return this.narrate(this.catLine(this.catIdx), `cat:${this.catIdx}`);
      return this.toBoard();
    }
    if (this.phase === 'reveal') return this.afterReveal();
    if (this.phase === 'finalReveal') return this.finalStep();
    if (this.phase === 'podium') return this.reset();
  }

  // Full narration reads every intro and quip; light and off keep only what the game needs.
  chatter() { return this.settings.narration === 'full'; }
  catLine(i) {
    const c = this.board.categories[i];
    return this.chatter() ? c.intro : `${['First up', 'Next', 'Then', 'Also on the board', 'And finally'][i]}: ${c.title}!`;
  }

  toBoard() {
    this.clearTimer();
    this.clue = null; this.dd = null;
    if (this.used.size >= 25) return this.startFinal();
    this.phase = 'board';
    this.broadcast();
  }

  findClue(cid) {
    for (const c of this.board?.categories || []) for (const q of c.clues) if (q.id === cid) return { cat: c, q };
    return null;
  }

  pick(cid, p) {
    if (this.phase !== 'board') return;
    if (p && p.id !== this.control && this.players.get(this.control)?.ws) return this.sendTo(p.ws, { t: 'toast', msg: `${this.players.get(this.control).name} picks the next clue.` });
    const f = this.findClue(cid);
    if (!f || this.used.has(cid)) return;
    this.used.add(cid);
    this.rooms.store.markClue(this.tvId, cid);
    const choices = shuffle(f.q.choices);
    this.clue = { ...f, choices, attempted: new Set(), eliminated: new Set(), buzzOpen: false, lockouts: new Map(), seq: id(4), answerer: null, results: [] };
    // Only call the pick when its clip is ready, so a slow clip can't land on top of the clue read.
    const callout = this.pickLine(f.cat, f.q);
    if (this.settings.narration !== 'off' && this.rooms.voice.cached?.(callout, voiceFor(this.host))) this.callPick(callout);
    if (f.q.dailyDouble && this.players.has(this.control)) {
      this.phase = 'ddWager';
      const cp = this.players.get(this.control);
      this.dd = { pid: cp.id, max: Math.max(cp.score, 1000), wager: null };
      this.afterPickZoom(() => this.phase === 'ddWager' && this.moment('dailyDouble', line('dailyDouble'), true), T.ddSting);
      this.setTimer(T.ddWager, () => this.wager(cp, Math.min(this.dd.max, Math.max(5, Math.floor(cp.score / 4) || 200))));
    } else {
      this.phase = 'reading';
      this.afterPickZoom(() => this.phase === 'reading' && this.readClue(f.q.clue, this.clue.seq, () => this.readDone(this.clue?.seq)));
    }
    this.broadcast();
  }

  pickLine(cat, q) { return `${cat.title} for $${q.value}!`; }

  // Speaks the category and dollar amount. `clue.called` settles when the TV reports the line is over, or once the clip
  // must have ended if no report comes, so the clue read never cuts the amount off.
  callPick(callout) {
    const clue = this.clue;
    const url = this.say(callout, false, `pick:${clue.seq}`);
    if (typeof url !== 'string') return; // subtitle only: nothing to cut off
    const cap = (this.rooms.voice.durationMs?.(url) || 3500) + T.callSlack;
    clue.called = new Promise((resolve) => { clue.callDone = resolve; setTimeout(resolve, cap * SCALE); })
      .then(() => new Promise((resolve) => setTimeout(resolve, T.callGap * SCALE)));
  }

  // The TV flashes the picked monitor and zooms it to full screen, and the host finishes calling the pick, before the
  // host starts reading.
  afterPickZoom(fn, extra = 0) {
    const clue = this.clue;
    const zoom = new Promise((resolve) => setTimeout(resolve, (T.pick + extra) * SCALE));
    Promise.all([zoom, clue.called]).then(() => { if (this.clue === clue) fn(); });
  }

  // The reading timer starts once the clip is on its way to the TV and lasts as long as the clip, so the
  // read bar on screen runs out exactly when the buzzers open.
  readClue(text, tag, fn) {
    this.clearTimer();
    const phase = this.phase, clue = this.clue;
    Promise.resolve(this.say(hype(text), true, tag)).then((url) => {
      if (this.phase !== phase || this.clue !== clue || this.timer) return;
      const clip = this.rooms.voice.durationMs?.(url) || 0;
      if (clue) clue.readByClip = clip > 0;
      // If the TV is still speaking when the bar runs out (slow download or buffering), hold up to 1.5s for it.
      const done = () => { if (clue?.readByClip && !clue.spoke) { this.setTimer(1500, fn); this.deadline = 0; return this.broadcast(); } fn(); };
      this.setTimer(clip ? clip + 400 + (clue?.q.media?.type === 'video' ? 4000 : 0) : this.readMs(text), done);
      this.broadcast();
    });
  }

  readMs(text) { return 2500 + plain(text).split(/\s+/).length * 420 + (this.clue?.q.media?.type === 'video' ? 4000 : 0); }

  wager(p, amount) {
    if (this.phase === 'ddWager' && this.dd?.pid === p.id && this.dd.wager == null) {
      this.dd.wager = Math.max(5, Math.min(this.dd.max, Math.round(Number(amount) || 0)));
      this.clearTimer();
      this.phase = 'reading';
      const clue = this.clue;
      const read = () => { if (this.clue === clue && this.phase === 'reading') this.readClue(clue.q.clue, clue.seq, () => this.readDone(this.clue?.seq)); };
      if (clue.called) clue.called.then(read); else read(); // a quick wager must not cut off the dollar amount either
      return this.broadcast();
    }
    if (this.phase === 'finalWager' && this.final.entrants.has(p.id) && !this.final.wagers.has(p.id)) {
      this.final.wagers.set(p.id, Math.max(0, Math.min(Math.max(p.score, 0), Math.round(Number(amount) || 0))));
      if ([...this.final.entrants].every((x) => this.final.wagers.has(x))) this.finalClue();
      else this.broadcast();
    }
  }

  readDone(seq) {
    if (seq === this.narrating) this.narrating = null;
    if (this.clue && seq === `pick:${this.clue.seq}`) return this.clue.callDone?.();
    if ((this.phase === 'intro' && seq === 'intro') || (this.phase === 'categories' && seq === `cat:${this.catIdx}`)) return this.setTimer(900, () => this.advance());
    if (this.phase === 'reveal' && !this.ruling && this.clue && seq === `rev-${this.clue.seq}`) return this.autoNext(2500, () => this.afterReveal());
    if (this.phase !== 'reading' || !this.clue || (seq && seq !== this.clue.seq)) return;
    // With a timed clip the bar decides; the TV's end-of-speech report only opens buzzers if the bar is done.
    this.clue.spoke = true;
    if (this.clue.readByClip && this.timer && this.deadline - now() > 300) return;
    this.clearTimer();
    if (this.dd) return this.startAnswer(this.players.get(this.dd.pid));
    this.openBuzzers();
  }

  openBuzzers() {
    this.phase = 'buzzing';
    this.clue.buzzOpen = true;
    this.clue.buzzClosed = false;
    this.clue.openedAt = now();
    this.setTimer(this.settings.buzzMs, () => this.noBuzz());
    this.broadcast();
  }

  buzz(p, m) {
    const c = this.clue;
    if (!c || c.attempted.has(p.id)) return;
    if (this.phase === 'reading') { c.lockouts.set(p.id, now() + T.earlyLock); return this.sendTo(p.ws, { t: 'early', ms: T.earlyLock }); }
    if (this.phase === 'answering' && c.answerer && c.answerer !== p.id && !c.buzzOrder?.some((b) => b.pid === p.id)) {
      const w = this.players.get(c.answerer);
      return this.sendTo(p.ws, { t: 'toast', msg: `${w?.name || 'Someone'} beat you to it!` });
    }
    if (this.phase !== 'buzzing' || c.buzzClosed || (c.lockouts.get(p.id) || 0) > now()) return;
    const elapsed = now() - c.openedAt;
    const rt = Number.isFinite(m?.rt) ? Math.max(0, Math.min(m.rt, elapsed + 50)) : elapsed;
    c.buzzes ||= new Map();
    if (!c.buzzes.has(p.id)) c.buzzes.set(p.id, rt);
    if (c.buzzWindow) return;
    c.buzzWindow = setTimeout(() => {
      c.buzzWindow = null;
      const entries = [...c.buzzes].filter(([id]) => this.players.has(id));
      c.buzzes = new Map();
      if (this.phase !== 'buzzing' || this.clue !== c) return;
      if (!entries.length) return this.noBuzz();
      entries.sort((a, b) => a[1] - b[1]);
      c.buzzOrder = entries.map(([pid, rt]) => ({ pid, rt: Math.round(rt) }));
      const [id, best] = entries[0];
      this.clearTimer();
      c.buzzOpen = false;
      c.buzzMs = best;
      this.startAnswer(this.players.get(id));
    }, BUZZ_WINDOW);
  }

  answerMode(p) {
    if (p.alwaysMc || this.settings.mode === 'mc') return 'mc';
    if (this.settings.mode === 'mixed') return (this.clue?.q.value || 0) >= 600 ? 'mc' : 'typed';
    return 'typed';
  }

  startAnswer(p) {
    const c = this.clue;
    c.answerer = p.id;
    c.held = 0; c.holds = 0;
    c.attempted.add(p.id);
    c.mode = this.answerMode(p);
    this.phase = 'answering';
    this.setTimer(c.mode === 'mc' ? T.answer : T.answerTyped, () => this.answer(p, { timeout: true }));
    this.broadcast();
  }

  // Whether a recording from this player would be judged right now: their typed/spoken turn, or an open Final answer.
  canSpeak(p) {
    if (this.phase === 'answering') return this.clue?.answerer === p.id && this.clue.mode !== 'mc';
    return this.phase === 'finalThink' && this.final.entrants.has(p.id) && !this.final.answers.has(p.id) && this.answerMode(p) !== 'mc';
  }

  // The answer clock stops while the answerer is talking or their recording is being transcribed.
  holdAnswer(p) {
    const c = this.clue;
    const left = this.deadline - now();
    // At most 3 pauses per answer, typed/spoken answers only, and never once the clock has run out.
    if (this.phase !== 'answering' || c?.answerer !== p.id || c.held || c.mode === 'mc' || left <= 0 || (c.holds || 0) >= 3) return;
    c.holds = (c.holds || 0) + 1;
    c.held = left;
    this.setTimer(20000, () => this.resumeAnswer(p));
    this.deadline = 0;
    this.broadcast();
  }

  resumeAnswer(p) {
    const c = this.clue;
    if (this.phase !== 'answering' || c?.answerer !== p.id || !c.held) return;
    const ms = Math.max(c.held, 6000);
    c.held = 0;
    this.setTimer(ms, () => this.answer(p, { timeout: true }));
    this.broadcast();
  }

  answer(p, m) {
    const c = this.clue;
    if (this.phase === 'finalThink') return this.finalAnswer(p, m);
    if (this.phase !== 'answering' || !c || c.answerer !== p.id) return;
    this.clearTimer();
    const q = c.q;
    let verdict, heard = '';
    if (m.timeout) verdict = 'wrong';
    else if (c.mode === 'mc' || m.choice != null) {
      heard = String(m.choice ?? '');
      verdict = heard === q.answer ? 'correct' : 'wrong';
      if (verdict === 'wrong') c.eliminated.add(heard);
    } else {
      heard = String(m.text || '').slice(0, 120);
      ({ verdict } = judge(heard, q));
    }
    const amount = this.dd ? this.dd.wager : q.value;
    const res = { pid: p.id, heard, verdict, amount, mode: c.mode, spoken: Boolean(m.spoken) };
    c.results.push(res);
    if (verdict === 'correct') {
      p.score += amount;
      this.control = p.id;
      return this.reveal(null, p);
    }
    if (verdict === 'close') {
      // Unsure: show the answer first, then let a moderator (who is not the answerer) or the other players decide.
      return this.reveal(res);
    }
    if (this.settings.negatives) p.score -= amount;
    this.say(m.timeout ? `${p.name}, time's up!` : this.oops(p), false, null, { personal: true });
    if (this.dd || !this.canRebuzz()) return this.reveal();
    this.openBuzzers();
  }

  canRebuzz() { return [...this.players.values()].some((x) => x.ws && !this.clue.attempted.has(x.id)) && this.clue.eliminated.size < 3; }

  noBuzz() {
    if (this.phase !== 'buzzing') return;
    if (this.clue?.buzzWindow) { this.clue.buzzClosed = true; return; }
    this.say(this.clue.attempted.size ? line('allWrong') : line('timeUp'), false);
    this.reveal();
  }

  reveal(pending = null, winner = null) {
    this.clearTimer();
    this.phase = 'reveal';
    const c = this.clue;
    c.revealedAt = now();
    const text = `${this.revealLine(c.q, winner)} ${pending ? '' : this.storyline(winner)}`.trim();
    this.say(text, true, `rev-${c.seq}`, { personal: Boolean(winner) });
    if (pending) this.openRuling(pending);
    else this.autoNext(3000 + plain(text).split(/\s+/).length * 380, () => this.afterReveal());
    this.broadcast();
  }

  // ---------- rulings (moderator / vote) ----------
  openRuling(res) {
    const mod = this.settings.moderator;
    const voters = mod && mod !== res.pid && this.players.get(mod)?.ws ? [mod] : [...this.players.values()].filter((x) => x.ws && x.id !== res.pid).map((x) => x.id);
    this.ruling = { res, voters: new Set(voters), votes: new Map(), by: voters.length === 1 && voters[0] === mod ? 'moderator' : 'vote' };
    if (!voters.length) return this.closeRuling(true);
    this.setTimer(T.ruling, () => this.closeRuling());
  }

  rule(p, accept) {
    const r = this.ruling;
    if (!r || !r.voters.has(p.id)) return;
    r.votes.set(p.id, Boolean(accept));
    if (r.by === 'moderator' || r.votes.size >= r.voters.size) this.closeRuling();
    else this.broadcast();
  }

  closeRuling(force) {
    const r = this.ruling;
    if (!r) return;
    this.clearTimer();
    const yes = [...r.votes.values()].filter(Boolean).length;
    const no = r.votes.size - yes;
    const accept = force ?? (r.votes.size ? yes >= no : r.res.verdict === 'close');
    const p = this.players.get(r.res.pid);
    if (p) {
      if (r.challenge) {
        if (accept) { p.score += r.res.amount * (this.settings.negatives ? 2 : 1); r.res.verdict = 'correct'; this.control = p.id; }
      } else if (accept) { p.score += r.res.amount; r.res.verdict = 'correct'; this.control = p.id; } else { if (this.settings.negatives) p.score -= r.res.amount; r.res.verdict = 'wrong'; }
      this.say(accept ? `The judges say... YES! Points to ${p.name}!` : `The judges say... no! So sorry, ${p.name}.`, false, null, { personal: true });
    }
    r.done = { accept, yes, no };
    this.lastRuling = r;
    this.ruling = null;
    if (r.final) return this.finalStep(true);
    this.autoNext(T.reveal, () => this.afterReveal());
    this.broadcast();
  }

  challenge(p) {
    if (this.phase !== 'reveal' || this.ruling || !this.clue) return;
    const res = [...this.clue.results].reverse().find((x) => x.pid === p.id && x.verdict === 'wrong' && x.mode === 'typed' && x.heard);
    if (!res || res.challenged) return;
    res.challenged = true;
    this.openRuling(res);
    if (this.ruling) this.ruling.challenge = true;
    this.broadcast();
  }

  override(pid, correct) {
    const p = this.players.get(pid);
    const res = this.clue?.results.findLast?.((x) => x.pid === pid);
    if (!p || !res || this.phase !== 'reveal') return;
    if (correct && res.verdict !== 'correct') { p.score += res.amount * (this.settings.negatives ? 2 : 1); res.verdict = 'correct'; }
    else if (!correct && res.verdict === 'correct') { p.score -= res.amount * (this.settings.negatives ? 2 : 1); res.verdict = 'wrong'; }
    this.broadcast();
  }

  afterReveal() {
    if (this.phase !== 'reveal' || this.ruling) return;
    if (this.used.size >= 25) { this.say(line('boardDone'), false); return this.startFinal(); }
    this.toBoard();
  }

  // One line that names the answer once: the cheer names it unless the quip already does.
  revealLine(q, winner) {
    const quip = String(q.reveal || '').replace(/^\s*(\[[^\]]*\]\s*)?the correct answer is[^!.?]*[!.?]\s*/i, '').trim();
    if (!this.chatter()) return winner ? this.cheer(winner, q.answer) : `It's ${q.answer}!`;
    if (!winner) return q.reveal;
    return `${this.cheer(winner, mentions(quip, q) ? '' : q.answer)} ${quip}`.trim();
  }

  // A short line about how the game is going, only when something notable happened.
  storyline(p) {
    const ranked = [...this.players.values()].sort((a, b) => b.score - a.score);
    const prevRanks = this.ranks, prevLeader = this.leader;
    this.ranks = ranked.map((x) => x.id);
    this.leader = ranked.length > 1 && ranked[0].score > ranked[1].score ? ranked[0].id : null;
    if (!p) { this.streak = null; return ''; }
    this.streak = this.streak?.pid === p.id ? { pid: p.id, n: this.streak.n + 1 } : { pid: p.id, n: 1 };
    const pick = (a) => a[crypto.randomInt(a.length)];
    if (this.streak.n >= 3) return pick([`[excited] ${p.name} is ON FIRE! That's ${this.streak.n} in a row!`, `[laughs] ${this.streak.n} straight for ${p.name}! Somebody stop this person!`]);
    if (this.leader === p.id && prevLeader !== p.id && prevRanks) return pick([`And ${p.name} takes the lead!`, `[gasps] New leader! ${p.name} is on top!`]);
    const left = (this.board?.categories || []).flatMap((c) => c.clues).filter((q) => !this.used.has(q.id)).reduce((n, q) => n + q.value, 0);
    if (!this.runaway && this.leader === p.id && ranked.length > 1 && ranked[0].score - ranked[1].score > left && left > 0) { this.runaway = true; return `[whispers] Mis amigos... ${p.name} is running away with this one.`; }
    if (prevRanks && prevRanks.length > 2 && prevRanks.at(-1) === p.id && this.ranks.at(-1) !== p.id) return pick([`${p.name} is climbing out of the basement!`, `[excited] The comeback is ON for ${p.name}!`]);
    return '';
  }

  cheer(p, a) {
    if (!a) {
      const s = [`[excited] ¡Sí! Way to go, ${p.name}!`, `[laughs] Look at ${p.name} go!`, `[excited] That is CORRECT, ${p.name}!`, `[gasps] Ohhh, ${p.name}, you genius!`, `Ding ding ding! ${p.name} gets it!`];
      return s[crypto.randomInt(s.length)];
    }
    const s = [`[excited] ¡Sí! ${a}! Way to go, ${p.name}!`, `[laughs] ${a}! Look at ${p.name} go!`, `[excited] ${a}! That is CORRECT, ${p.name}!`, `[gasps] Ohhh, ${a}! ${p.name}, you genius!`, `Ding ding ding! ${a}! ${p.name} gets it!`];
    return s[crypto.randomInt(s.length)];
  }
  oops(p) {
    const s = [`[sighs] Oh no, ${p.name}...`, `Ooh, not quite, ${p.name}!`, `[chuckles] Nice try, ${p.name}!`, `Nope! Sorry, ${p.name}!`];
    return s[crypto.randomInt(s.length)];
  }

  // ---------- final jeopardy ----------
  startFinal() {
    this.clearTimer();
    const hist = this.rooms.store.tv(this.tvId);
    const finals = this.rooms.content.finals;
    if (!finals.length) return this.podium();
    const fresh = finals.filter((f) => !hist.finals[f.film]);
    const pool = fresh.length >= 6 ? fresh : finals;
    const wheel = shuffle(pool).slice(0, Math.min(12, pool.length));
    const chosen = wheel[crypto.randomInt(wheel.length)];
    this.rooms.store.markFinal(this.tvId, chosen.film);
    const entrants = [...this.players.keys()];
    const broke = [...this.players.values()].filter((p) => p.score <= 0).map((p) => [p.id, 0]);
    this.final = { wheel: wheel.map((f) => f.film), chosen, entrants: new Set(entrants), wagers: new Map(broke), answers: new Map(), order: [], step: -1, choices: shuffle(chosen.choices) };
    this.phase = 'finalWheel';
    this.moment('finalIntro', line('finalIntro'), true);
    this.rooms.voice.prefetch([[hype(chosen.clue), voiceFor(this.host)], [chosen.reveal, voiceFor(this.host)]]);
    this.setTimer(12000, () => this.finalWagerPhase());
    this.broadcast();
  }

  finalWagerPhase() {
    if (this.phase !== 'finalWheel') return;
    this.phase = 'finalWager';
    this.say(`The category is... ${this.final.chosen.film}! ${plain(line('finalWager'))}`, true);
    if ([...this.final.entrants].every((x) => this.final.wagers.has(x))) return this.finalClue();
    this.setTimer(T.finalWager, () => {
      for (const pid of this.final.entrants) if (!this.final.wagers.has(pid)) this.final.wagers.set(pid, 0);
      this.finalClue();
    });
    this.broadcast();
  }

  finalClue() {
    this.clearTimer();
    this.phase = 'finalClue';
    this.readClue(this.final.chosen.clue, 'final', () => this.finalThink());
    this.broadcast();
  }

  finalThink() {
    if (this.phase !== 'finalClue') return;
    this.phase = 'finalThink';
    this.say(line('finalThink'), false);
    this.setTimer(T.finalThink, () => this.finalRevealPhase());
    this.broadcast();
  }

  finalAnswer(p, m) {
    if (!this.final.entrants.has(p.id) || this.final.answers.has(p.id)) return;
    const f = this.final.chosen;
    const mode = this.answerMode(p) === 'mc' || m.choice != null ? 'mc' : 'typed';
    const heard = String(m.choice ?? m.text ?? '').slice(0, 120);
    const verdict = mode === 'mc' ? (heard === f.answer ? 'correct' : 'wrong') : judge(heard, f).verdict;
    this.final.answers.set(p.id, { pid: p.id, heard, verdict, mode, amount: this.final.wagers.get(p.id) || 0 });
    if ([...this.final.entrants].every((x) => this.final.answers.has(x))) this.finalRevealPhase();
    else this.broadcast();
  }

  finalRevealPhase() {
    if (this.phase !== 'finalThink' && this.phase !== 'finalClue') return;
    this.clearTimer();
    for (const pid of this.final.entrants) if (!this.final.answers.has(pid)) this.final.answers.set(pid, { pid, heard: '', verdict: 'wrong', mode: 'typed', amount: this.final.wagers.get(pid) || 0 });
    this.final.order = [...this.final.entrants].sort((a, b) => (this.players.get(a)?.score || 0) - (this.players.get(b)?.score || 0));
    this.phase = 'finalReveal';
    this.say(line('finalReveal'), true);
    this.autoNext(4500, () => this.finalStep());
    this.broadcast();
  }

  finalStep(fromRuling) {
    const F = this.final;
    if (!fromRuling) {
      if (this.ruling) return;
      this.clearTimer();
      F.step++;
      if (F.step >= F.order.length) {
        if (!F.answerShown) {
          F.answerShown = true;
          this.say(F.chosen.reveal, true, 'final-rev');
          this.autoNext(5000 + plain(F.chosen.reveal).split(/\s+/).length * 380, () => this.finalStep());
          return this.broadcast();
        }
        return this.podium();
      }
      const a = F.answers.get(F.order[F.step]);
      const p = this.players.get(a.pid);
      if (a.verdict === 'close') {
        this.openRuling(a);
        if (this.ruling) { this.ruling.final = true; F.current = a; return this.broadcast(); }
      }
      if (p) p.score += a.verdict === 'correct' ? a.amount : -a.amount;
      this.say(`${p?.name} wrote... ${a.heard || 'nothing'}! ${a.verdict === 'correct' ? 'CORRECT!' : 'Ohh, no.'} They wagered ${a.amount}.`, false, null, { personal: true });
      this.autoNext(6500, () => this.finalStep());
    } else {
      // closeRuling already applied the wager for an accepted close answer; a rejected one still loses the wager (negatives or not).
      const a = F.current;
      const p = this.players.get(a.pid);
      if (a.verdict === 'wrong' && p && !this.settings.negatives) p.score -= a.amount;
      this.autoNext(5000, () => this.finalStep());
    }
    this.broadcast();
  }

  podium() {
    this.clearTimer();
    this.phase = 'podium';
    const at = Date.now();
    this.podiumAt = at;
    const made = this.rooms.store.addScores(this.tvId, [...this.players.values()].map((p) => ({ name: p.name, score: p.score, avatar: p.avatar, color: p.color, board: this.board?.title || '', at })));
    const top = made.find((e) => this.rooms.store.highScores(this.tvId)[0] === e);
    const fame = top ? `And that's a brand-new all-time high score for ${top.name}!` : made.length ? `${made.map((e) => e.name).join(' and ')} just made the Hall of Fame!` : '';
    const clipMs = this.moment('podium', `${line('podium')}${fame ? ` ${fame}` : ''}`, true, null, Boolean(fame));
    // The podium clip has its own soundtrack, so the Hall of Fame call-out follows once it ends.
    if (clipMs && fame) setTimeout(() => this.phase === 'podium' && this.podiumAt === at && this.say(fame, false, null, { personal: true }), clipMs + 300);
    this.broadcast();
  }

  // ---------- timers / output ----------
  setTimer(ms, fn) { this.clearTimer(); ms = Math.max(15, ms * SCALE); this.deadline = now() + ms; this.timer = setTimeout(() => { this.timer = null; this.deadline = 0; fn(); }, ms); }
  clearTimer() { clearTimeout(this.timer); this.timer = null; this.deadline = 0; }
  // Pacing timers only run in auto mode; with autoAdvance off the captain, moderator or TV presses Continue.
  autoNext(ms, fn) { if (this.settings.autoAdvance !== false) this.setTimer(ms, fn); }

  // A Chet moment: the TV plays a full-body clip whose own soundtrack is the line. Without one (other host, voice off,
  // no clip for this kind) the fallback line is narrated as usual. Variants don't repeat until all have played.
  moment(kind, fallback, wait, tag, personal = false) {
    const voiced = this.settings.voice && this.settings.narration !== 'off';
    const m = voiced && this.tv && this.host?.id === 'chet' && pickMoment(kind, this.seenMoments ||= new Set());
    if (!m) { this.say(fallback, wait, tag, { personal }); return 0; }
    // A line still waiting on ElevenLabs must not land after (and replace) this clip.
    this.momentGen = this.sayGen = (this.sayGen || 0) + 1;
    // `url` is the same clip, so TV apps that predate moments still play the line's audio.
    this.sendTo(this.tv, { t: 'say', text: plain(m.text), tag: tag || null, url: m.src, moment: { id: m.id, src: m.src, w: m.w, h: m.h, ms: m.ms, side: m.side } });
    return m.ms || 1;
  }

  // Narration goes to the TV only. `wait` means the TV should report readDone when it finishes speaking.
  // `personal` marks a line with player-made words in it (a name, a typed answer), which has a smaller allowance.
  say(text, wait, tag, { voiceId = voiceFor(this.host), personal = false } = {}) {
    if (!text || !this.tv) return;
    const v = this.rooms.voice;
    const msg = { t: 'say', text: plain(text), tag: tag || null };
    const voiced = this.settings.voice && this.settings.narration !== 'off';
    const gen = this.sayGen = (this.sayGen || 0) + 1;
    const send = (url) => { if (this.momentGen > gen) return null; this.sendTo(this.tv, { ...msg, url: voiced ? url : null }); return voiced ? url : null; };
    const ready = voiced ? v.cached(text, voiceId) : null;
    if (ready || !voiced || v.disabled) return send(ready);
    // Wait for a fresh clip; if ElevenLabs never delivers, the TV shows the line as a subtitle only.
    return Promise.race([v.get(text, voiceId, personal), new Promise((r) => setTimeout(() => r(null), wait ? 9000 : 5000))]).then(send, () => send(null));
  }

  publicClue() {
    const c = this.clue;
    if (!c) return null;
    const revealed = this.phase === 'reveal';
    const media = c.q.media && !c.q.media.missing ? { type: c.q.media.type, url: this.rooms.media.url(c.q.media.file) } : null;
    // A clue's own format (e.g. a picture-only clue in a text category) wins; image formats need an image.
    let format = c.q.format || c.cat.format || 'text';
    if (['picture', 'zoom'].includes(format) && !media) format = 'text';
    return {
      id: c.q.id, value: c.q.value, category: c.cat.title, catId: c.cat.id, text: plain(c.q.clue), format,
      media,
      palette: c.q.palette || null, quote: c.q.quote || null, emoji: c.q.emoji || null,
      dailyDouble: Boolean(this.dd), wager: this.dd?.wager ?? null, ddPlayer: this.dd?.pid || null,
      choices: c.choices, eliminated: [...c.eliminated], attempted: [...c.attempted], answerer: c.answerer, paused: Boolean(c.held), mode: c.mode || null,
      buzzOpen: c.buzzOpen, buzzMs: c.buzzMs ?? null, buzzOrder: c.buzzOrder || [],
      answer: revealed ? c.q.answer : null, response: revealed ? response(c.q) : null, reveal: revealed ? plain(c.q.reveal) : null,
      results: c.results.map((r) => ({ ...r })),
    };
  }

  view(role, pid) {
    const players = [...this.players.values()].map((p) => ({ id: p.id, name: p.name, score: p.score, color: p.color, avatar: p.avatar, online: Boolean(p.ws), alwaysMc: p.alwaysMc }));
    const b = this.board;
    const media = this.rooms.media;
    const s = {
      t: 'state', role, host: { id: this.host.id, name: this.host.name, img: this.host.img, anim: this.host.anim || null }, hosts: this.phase === 'hostDraft' || this.phase === 'lobby' ? HOSTS.map((h) => ({ id: h.id, name: h.name, img: h.img, votes: [...this.hostVotes.values()].filter((x) => x === h.id).length })) : null, myVote: undefined, code: this.code, phase: this.phase, settings: this.settings, captain: this.captain(), control: this.control || null,
      deadline: this.deadline ? this.deadline - now() : 0, players,
      board: b && {
        id: b.id, title: b.title, theme: b.theme, difficulty: b.difficulty, art: media.url(b.art?.file),
        categories: b.categories.map((c) => ({ id: c.id, title: c.title, art: media.url(c.art?.file), clues: VALUES.map((v) => { const q = c.clues.find((x) => x.value === v); return { id: q.id, value: v, used: this.used.has(q.id) }; }) })),
      },
      catIdx: this.phase === 'categories' ? this.catIdx : null,
      clue: this.publicClue(),
      ruling: this.ruling ? { pid: this.ruling.res.pid, heard: this.ruling.res.heard, by: this.ruling.by, voters: [...this.ruling.voters], votes: this.ruling.votes.size, challenge: Boolean(this.ruling.challenge) } : null,
      lastRuling: this.lastRuling?.done ? { pid: this.lastRuling.res.pid, ...this.lastRuling.done } : null,
      final: this.final && this.publicFinal(),
      stats: { boards: this.rooms.content.boards.length },
      highScores: this.phase === 'lobby' || this.phase === 'podium' ? this.rooms.store.highScores(this.tvId).map((e) => ({ ...e, isNew: this.phase === 'podium' && e.at === this.podiumAt })) : null,
    };
    if (role === 'tv') {
      s.boards = this.boardList();
      // Clue media still to come on this board, so the TV app can warm its cache before a pick.
      if (b) s.prefetch = b.categories.flatMap((c) => c.clues).filter((q) => !this.used.has(q.id) && q.media && !q.media.missing).map((q) => media.url(q.media.file)).filter(Boolean);
    }
    if (role === 'player') {
      const p = this.players.get(pid);
      s.you = pid;
      s.myVote = this.hostVotes.get(pid) || null;
      s.answerMode = p ? this.answerMode(p) : 'mc';
      if (this.phase === 'lobby' && pid === this.captain()) s.boards = this.boardList();
    }
    return s;
  }

  publicFinal() {
    const F = this.final;
    const showClue = ['finalClue', 'finalThink', 'finalReveal'].includes(this.phase);
    const revealed = this.phase === 'finalReveal' || this.phase === 'podium';
    const shown = F.order.slice(0, F.step + 1);
    return {
      wheel: F.wheel, film: this.phase === 'finalWheel' ? F.chosen.film : F.chosen.film, category: F.chosen.category,
      clue: showClue ? plain(F.chosen.clue) : null, choices: showClue ? F.choices : null,
      entrants: [...F.entrants], wagered: [...F.wagers.keys()], answered: [...F.answers.keys()],
      order: F.order, step: F.step, answerShown: Boolean(F.answerShown),
      answer: F.answerShown ? F.chosen.answer : null, response: F.answerShown ? response(F.chosen) : null, reveal: F.answerShown ? plain(F.chosen.reveal) : null,
      results: revealed ? shown.map((pid) => F.answers.get(pid)) : [],
      wagers: revealed ? Object.fromEntries(shown.map((pid) => [pid, F.wagers.get(pid) || 0])) : {},
    };
  }

  sendTo(ws, msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

  broadcast() {
    clearTimeout(this.bcast);
    this.bcast = setTimeout(() => {
      if (this.tv) this.sendTo(this.tv, this.view('tv'));
      for (const p of this.players.values()) if (p.ws) this.sendTo(p.ws, this.view('player', p.id));
    }, 15);
  }
}
