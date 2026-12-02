'use strict';
const fs = require('fs/promises');
const path = require('path');
const { EventEmitter } = require('events');

function extractDigits(jid) {
  if (!jid) return '';
  const local = String(jid).split('@')[0].split(':')[0];
  return local.replace(/\D/g, '');
}

class PairBanManager extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.file = opts.file || path.join(process.cwd(), 'fixo-pairban.json');
    this.floodThreshold = opts.floodThreshold ?? 5;
    this.floodWindowMs = opts.floodWindowMs ?? 3000;
    this.autoBanOnFlood = opts.autoBanOnFlood ?? true;
    this.banned = new Set();
    this.bannedNumbers = new Set();
    this.flagged = new Set();
    this.pairs = [];
    this.statusLog = new Map();
    this._loaded = false;
    this._queue = Promise.resolve();
  }

  async init() {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const d = JSON.parse(raw);
      this.banned = new Set(d.banned || []);
      this.bannedNumbers = new Set(d.bannedNumbers || []);
      this.flagged = new Set(d.flagged || []);
      this.pairs = d.pairs || [];
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    this._loaded = true;
    return this;
  }

  _persist() {
    this._queue = this._queue.then(async () => {
      const data = JSON.stringify({
        banned: [...this.banned],
        bannedNumbers: [...this.bannedNumbers],
        flagged: [...this.flagged],
        pairs: this.pairs
      }, null, 2);
      const tmp = this.file + '.tmp';
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, this.file);
    }).catch(err => this.emit('error', err));
    return this._queue;
  }

  _ensure() {
    if (!this._loaded) throw new Error('call await init() first');
  }

  isBanned(jid) {
    this._ensure();
    if (this.banned.has(jid)) return true;
    const digits = extractDigits(jid);
    if (digits && this.bannedNumbers.has(digits)) return true;
    return false;
  }

  isNumberBanned(digits) {
    this._ensure();
    if (!digits) return false;
    return this.bannedNumbers.has(String(digits).replace(/\D/g, ''));
  }

  isFlagged(jid) { this._ensure(); return this.flagged.has(jid); }

  async banNumber(digits, reason = 'manual') {
    this._ensure();
    digits = String(digits || '').replace(/\D/g, '');
    if (!digits) return false;
    if (this.bannedNumbers.has(digits)) return false;
    this.bannedNumbers.add(digits);

    if (this.seen) {
      for (const [jid] of this.seen.entries()) {
        if (extractDigits(jid) === digits) {
          this.banned.add(jid);
          this.flagged.delete(jid);
          this.statusLog.delete(jid);
        }
      }
    }
    this.emit('ban-number', { digits, reason });
    await this._persist();
    return true;
  }

  async banPair(a, b, reason = 'manual') {
    this._ensure();
    if (!a || !b || a === b) return false;
    if (this.banned.has(a) && this.banned.has(b)) return false;

    this.banned.add(a);
    this.banned.add(b);
    this.pairs.push({ a, b, at: Date.now(), reason });
    this.flagged.delete(a);
    this.flagged.delete(b);
    this.statusLog.delete(a);
    this.statusLog.delete(b);

    this.emit('ban', { a, b, reason });
    await this._persist();
    return true;
  }

  async unban(jid) {
    this._ensure();
    const had = this.banned.delete(jid);
    const before = this.pairs.length;
    this.pairs = this.pairs.filter(p => p.a !== jid && p.b !== jid);
    const removed = before - this.pairs.length;
    if (had || removed) await this._persist();
    return had || removed > 0;
  }

  async unbanNumber(digits) {
    this._ensure();
    digits = String(digits || '').replace(/\D/g, '');
    if (!digits) return false;
    const had = this.bannedNumbers.delete(digits);
    for (const jid of [...this.banned]) {
      if (extractDigits(jid) === digits) this.banned.delete(jid);
    }
    if (had) await this._persist();
    return had;
  }

  recordStatus(jid) {
    this._ensure();
    if (this.isBanned(jid)) return false;

    const now = Date.now();
    const log = this.statusLog.get(jid) || [];
    while (log.length && now - log[0] > this.floodWindowMs) log.shift();
    log.push(now);
    this.statusLog.set(jid, log);

    if (log.length >= this.floodThreshold) {
      this.flagged.add(jid);
      this.statusLog.set(jid, []);
      this.emit('flood', { jid, count: this.floodThreshold, windowMs: this.floodWindowMs });
      if (this.autoBanOnFlood) {
        this.banned.add(jid);
        const digits = extractDigits(jid);
        if (digits) this.bannedNumbers.add(digits);
        this.emit('ban', { a: jid, b: null, reason: 'status_flood' });
      }
      this._persist();
      return true;
    }
    return false;
  }
}

module.exports = { PairBanManager, extractDigits };
