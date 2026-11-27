'use strict';
const http = require('http');
const { URL } = require('url');

function readJson(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', c => d += c);
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

// strips device suffix: 9477:12@s.whatsapp.net -> 9477@s.whatsapp.net
// also handles @lid form without change
function normJid(jid) {
  if (!jid || !jid.includes('@')) return jid;
  const [u, s] = jid.split('@');
  return `${u.split(':')[0]}@${s}`;
}

// find all JIDs that belong to the same person (same pushName in pb.seen)
function resolveVariants(pb, jid) {
  const variants = new Set([jid]);
  if (!pb.seen) return [...variants];
  const name = pb.seen.get(jid);
  if (name) {
    for (const [j, n] of pb.seen.entries()) {
      if (n === name) variants.add(j);
    }
  }
  return [...variants];
}

async function banAllVariants(pb, jid, reason) {
  const variants = resolveVariants(pb, jid);
  const newlyBanned = [];
  for (const v of variants) {
    if (pb.banned.has(v)) continue;
    pb.banned.add(v);
    pb.flagged.delete(v);
    pb.statusLog.delete(v);
    newlyBanned.push(v);
  }
  if (newlyBanned.length) {
    pb.pairs.push({ a: jid, b: null, at: Date.now(), reason: `variant:${reason}` });
    pb.emit('ban', { a: jid, b: null, reason: `variant:${reason}` });
    await pb._persist();
  }
  return { variants, newlyBanned };
}

function createControlServer(pb, { port = 47821, token, host = '127.0.0.1' }) {
  if (!token) throw new Error('control token required');

  const server = http.createServer(async (req, res) => {
    if (req.headers['authorization'] !== `Bearer ${token}`) {
      res.writeHead(401); return res.end('unauthorized');
    }
    const url = new URL(req.url, `http://${host}`);
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };

    try {
      if (req.method === 'GET' && url.pathname === '/status') {
        return send(200, {
          banned: pb.banned.size,
          flagged: pb.flagged.size,
          pairs: pb.pairs.length
        });
      }
      if (req.method === 'GET' && url.pathname === '/flagged') {
        return send(200, { flagged: [...pb.flagged] });
      }
      if (req.method === 'GET' && url.pathname === '/pairs') {
        return send(200, { pairs: pb.pairs });
      }
      if (req.method === 'GET' && url.pathname === '/seen') {
        return send(200, { seen: pb.seen ? [...pb.seen.entries()] : [] });
      }

      // ?q=<name or jid substring> — returns matches with banned status + aliases
      if (req.method === 'GET' && url.pathname === '/lookup') {
        const q = (url.searchParams.get('q') || '').toLowerCase();
        if (!q) return send(200, { matches: [] });
        const matches = [];
        if (pb.seen) {
          for (const [j, n] of pb.seen.entries()) {
            if (j.toLowerCase().includes(q) || (n || '').toLowerCase().includes(q)) {
              matches.push({
                jid: j,
                name: n || null,
                banned: pb.isBanned(j),
                variants: resolveVariants(pb, j)
              });
            }
          }
        }
        return send(200, { matches });
      }

      if (req.method === 'POST' && url.pathname === '/ban') {
        const body = await readJson(req);
        const a = normJid(body.a), b = normJid(body.b);
        if (!a || !b) return send(400, { ok: false, error: 'a and b required' });
        const ok = await pb.banPair(a, b, body.reason || 'telegram');

        // also ban all aliases of both, so @lid vs @s.whatsapp.net mismatch doesn't leak
        const allAliases = new Set();
        const aRes = await banAllVariants(pb, a, body.reason || 'telegram');
        const bRes = await banAllVariants(pb, b, body.reason || 'telegram');
        for (const v of aRes.variants) allAliases.add(v);
        for (const v of bRes.variants) allAliases.add(v);

        return send(200, { ok, aliases: [...allAliases] });
      }

      // POST { jid, reason } — ban a single user + all their known aliases
      if (req.method === 'POST' && url.pathname === '/ban-variants') {
        const body = await readJson(req);
        const jid = normJid(body.jid);
        if (!jid) return send(400, { ok: false, error: 'jid required' });
        const { variants, newlyBanned } = await banAllVariants(pb, jid, body.reason || 'manual');
        return send(200, { ok: newlyBanned.length > 0, banned: newlyBanned, variants });
      }

      if (req.method === 'POST' && url.pathname === '/unban') {
        const body = await readJson(req);
        const jid = normJid(body.jid);
        if (!jid) return send(400, { ok: false, error: 'jid required' });
        const targets = body.all ? resolveVariants(pb, jid) : [jid];
        let any = false;
        for (const v of targets) {
          if (await pb.unban(v)) any = true;
        }
        return send(200, { ok: any, unbanned: targets });
      }

      send(404, { error: 'not found' });
    } catch (e) {
      send(500, { error: e.message });
    }
  });

  server.listen(port, host);
  return server;
}

module.exports = { createControlServer, normJid };
