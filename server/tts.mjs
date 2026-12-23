// ElevenLabs host voice with an on-disk cache. Lines are generated the first time they are needed and reused forever.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Allowance } from './limits.mjs';

const KEY = process.env.ELEVENLABS_API_KEY || '';
const MODEL = process.env.ELEVENLABS_MODEL || 'eleven_v3';
export const VOICES = {
  host: process.env.HOST_VOICE_ID || 'jttCMsMPZcC7qZdX4NGN',
  character: process.env.CHARACTER_VOICE_ID || 'dEc1rkm0ul0kDedEuETS',
};
// New clips cost credits per character and anyone can start a game, so a day's new speech is capped. Lines with
// player-made words (names, typed answers) never run out of variety, so they get a smaller share of their own.
const DAILY = Number(process.env.TTS_CHARS_PER_DAY || 60000);
const DAILY_PERSONAL = Number(process.env.TTS_PERSONAL_CHARS_PER_DAY || 15000);
const RETRY_MS = 15 * 60e3;
const SETTINGS = {
  host: { stability: 0.0, similarity_boost: 0.8 },
  character: { stability: 0.0, similarity_boost: 0.75 },
};

export class Voice {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'voice');
    fs.mkdirSync(this.dir, { recursive: true });
    this.inflight = new Map();
    this.queue = [];
    this.active = 0;
    this.pausedUntil = 0;
    this.day = new Allowance(DAILY, DAILY_PERSONAL);
  }

  // Off without a key, and for a while after ElevenLabs refuses (bad key or quota), so it comes back without a restart.
  get disabled() { return !KEY || !VOICES.host || Date.now() < this.pausedUntil; }

  // Whether a new clip still fits today's allowance; says so in the log at most once an hour when it does not.
  #fits(text, personal) {
    if (this.day.left(personal) >= text.length) return true;
    if (!(Date.now() - this.warned < 3600e3)) { this.warned = Date.now(); console.error(`tts: today's ${personal ? 'player-name ' : ''}allowance is used up; new lines show as subtitles`); }
    return false;
  }

  // Buys a new clip if its characters still fit today's allowance, else null. Runs when the request is about to go out,
  // not when it is queued, so clips are always charged to the day they are bought.
  async #buy(id, text, who, personal) {
    if (this.disabled || !this.#fits(text, personal)) return null;
    const refund = this.day.take(text.length, personal);
    const url = await this.#generate(id, text, who);
    if (!url) refund(); // a refused request made no speech
    return url;
  }

  key(text, who = 'host') {
    return crypto.createHash('sha1').update(`${VOICES[who] || who}|${MODEL}|${text}`).digest('hex').slice(0, 20);
  }

  file(id) { return path.join(this.dir, `${id}.mp3`); }

  // Returns a URL if the clip is ready (generating it if needed), or null to fall back to TTS on the TV.
  async get(text, who = 'host', personal = false) {
    if (!text) return null;
    const id = this.key(text, who);
    if (fs.existsSync(this.file(id))) return `/voice/${id}.mp3`;
    if (this.disabled) return null;
    if (!this.inflight.has(id)) {
      if (!this.#fits(text, personal)) return null; // no point waiting in the queue for a no
      const made = this.#schedule(() => this.#buy(id, text, who, personal));
      this.inflight.set(id, made.finally(() => this.inflight.delete(id)));
    }
    return this.inflight.get(id);
  }

  cached(text, who = 'host') {
    if (!text) return null;
    const id = this.key(text, who);
    return fs.existsSync(this.file(id)) ? `/voice/${id}.mp3` : null;
  }

  // Clips are 96 kbps CBR MP3 (12 bytes per ms), so the file size gives the spoken length.
  durationMs(url) {
    const id = /^\/voice\/([0-9a-f]+)\.mp3$/.exec(url || '')?.[1];
    try { return id ? Math.round(fs.statSync(this.file(id)).size / 12) : 0; } catch { return 0; }
  }

  prefetch(lines) { for (const [text, who] of lines) this.get(text, who).catch(() => {}); }

  #schedule(fn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ fn, resolve, reject });
      this.#pump();
    });
  }

  #pump() {
    while (this.active < 3 && this.queue.length) {
      const { fn, resolve, reject } = this.queue.shift();
      this.active++;
      fn().then(resolve, reject).finally(() => { this.active--; this.#pump(); });
    }
  }

  async #generate(id, text, who) {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICES[who] || who}?output_format=mp3_44100_96`, {
      method: 'POST',
      headers: { 'xi-api-key': KEY, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: MODEL, voice_settings: SETTINGS[who] || SETTINGS.host }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.error(`tts ${res.status}: ${body.slice(0, 200)}`);
      if (res.status === 401 || /quota|limit/i.test(body)) this.pausedUntil = Date.now() + RETRY_MS;
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const tmp = `${this.file(id)}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, this.file(id));
    return `/voice/${id}.mp3`;
  }
}
