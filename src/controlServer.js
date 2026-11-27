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

function normJid(jid) {
  if (!jid || !jid.includes('@')) return jid;
  const [u, s] = jid.split('@');
  return `${u.split(':')[0]}@${s}`;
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
      if (req.method === 'POST' && url.pathname === '/ban') {
        const body = await readJson(req);
        const a = normJid(body.a), b = normJid(body.b);
        const ok = await pb.banPair(a, b, body.reason || 'telegram');
        return send(200, { ok });
      }
      if (req.method === 'POST' && url.pathname === '/unban') {
        const body = await readJson(req);
        const ok = await pb.unban(normJid(body.jid));
        return send(200, { ok });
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
