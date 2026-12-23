// Small in-memory limits for a server anyone on the internet can open. They reset when the process restarts.

// Counts distinct values per key in a window, so eight phones retrying one old room code are a single value while
// someone trying codes in turn runs out.
export class DistinctLimit {
  constructor(max, windowMs) { Object.assign(this, { max, windowMs, keys: new Map() }); }
  #entry(key, now) {
    const e = this.keys.get(key);
    if (e && now - e.at < this.windowMs) return e;
    this.keys.delete(key);
    return null;
  }
  full(key, now = Date.now()) { return (this.#entry(key, now)?.values.size || 0) >= this.max; }
  add(key, value, now = Date.now()) {
    let e = this.#entry(key, now);
    if (!e) {
      if (this.keys.size >= 5000) this.sweep(now);
      if (this.keys.size >= 5000) this.keys.delete(this.keys.keys().next().value);
      this.keys.set(key, e = { at: now, values: new Set() });
    }
    if (e.values.size < this.max) e.values.add(value);
  }
  sweep(now = Date.now()) { for (const k of [...this.keys.keys()]) this.#entry(k, now); }
}

// A spending allowance that refills in full once per window. Spending marked `shared` may take only `share` of it, and
// both counts refill together.
export class Allowance {
  constructor(max, share = max, windowMs = 24 * 3600e3) { Object.assign(this, { max, share, windowMs, at: 0, used: 0, usedShare: 0 }); }
  left(shared = false, now = Date.now()) {
    if (now - this.at >= this.windowMs) Object.assign(this, { at: now, used: 0, usedShare: 0 });
    return shared ? Math.min(this.max - this.used, this.share - this.usedShare) : this.max - this.used;
  }
  // Takes n and returns how to give it back, or null when it no longer fits. A refund that arrives after a refill does
  // nothing: that window's spending is already forgotten.
  take(n, shared = false, now = Date.now()) {
    if (this.left(shared, now) < n) return null;
    const add = (k) => { this.used += k; if (shared) this.usedShare += k; };
    add(n);
    const { at } = this;
    return () => { if (this.at === at) add(-n); };
  }
}

// The visitor's address. Cloudflare sets cf-connecting-ip on the public route. One home usually has a whole IPv6 /64.
export function visitor(req) {
  const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '').trim().replace(/^::ffff:(?=\d+\.)/i, '');
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}
