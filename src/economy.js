'use strict';
const fs = require('fs/promises');
const path = require('path');

class EconomyManager {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'users.json');
    this.users = {};
  }

  async init() {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      this.users = JSON.parse(raw);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    return this;
  }

  async save() {
    await fs.writeFile(this.file, JSON.stringify(this.users, null, 2));
  }

  getUser(id) {
    id = String(id);
    if (!this.users[id]) {
      this.users[id] = {
        coins: 60,
        refBy: null,
        refs: 0,
        createdAt: Date.now(),
        hasStarted: false
      };
    }
    return this.users[id];
  }

  async markStarted(id) {
    const u = this.getUser(id);
    if (!u.hasStarted) {
      u.hasStarted = true;
      await this.save();
    }
  }

  async addCoins(id, amount) {
    const u = this.getUser(id);
    u.coins += amount;
    await this.save();
  }

  async deductCoins(id, amount) {
    const u = this.getUser(id);
    if (u.coins >= amount) {
      u.coins -= amount;
      await this.save();
      return true;
    }
    return false;
  }

  async handleReferral(newUserId, refId) {
    newUserId = String(newUserId);
    refId = String(refId);
    
    if (newUserId === refId) return false;
    if (!this.users[refId]) return false;
    
    const u = this.getUser(newUserId);
    if (u.refBy) return false;

    u.refBy = refId;
    const r = this.getUser(refId);
    r.coins += 20;
    r.refs += 1;
    
    await this.save();
    return true;
  }
}

module.exports = { EconomyManager };
