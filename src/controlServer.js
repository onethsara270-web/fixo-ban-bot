'use strict';
const http = require('http');
const { URL } = require('url');
const { extractDigits } = require('./pairBan');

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

async function expandForms(tenantManager, tenant, input) {
  const resolved = await tenantManager.resolveJid(tenant, input);
  if (!resolved) return { forms: [], digits: '' };
  const out = new Set();
  for (const f of resolved.forms) {
    out.add(f);
    if (tenant.pb.seen) {
      const name = tenant.pb.seen.get(f);
      if (name) {
        for (const [j, n] of tenant.pb.seen.entries()) {
          if (n === name) out.add(j);
        }
      }
    }
  }
  const digits = resolved.digits || extractDigits(resolved.forms[0]);
  return { forms: [...out], digits };
}

function createControlServer(tenantManager, { port = 47821, token, host = '127.0.0.1' }) {
  if (!token) throw new Error('control token required');

  const server = http.createServer(async (req, res) => {
    if (req.headers['authorization'] !== `Bearer ${token}`) {
      res.writeHead(401); return res.end('unauthorized');
    }
    const tgId = req.headers['x-tenant'];
    const tenant = tenantManager.get(tgId);
    if (!tenant || !tenant.pb) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'tenant not found or not ready' }));
    }
    const pb = tenant.pb;
    const url = new URL(req.url, `http://${host}`);
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };

    try {
      if (req.method === 'GET' && url.pathname === '/status') {
        return send(200, {
          banned: pb.banned.size,
          banned_numbers: pb.bannedNumbers.size,
          flagged: pb.flagged.size,
          pairs: pb.pairs.length,
          wa_status: tenant.status,
          phone: tenant.phone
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
      if (req.method === 'GET' && url.pathname === '/numbers') {
        return send(200, { numbers: [...pb.bannedNumbers] });
      }
      if (req.method === 'GET' && url.pathname === '/lookup') {
        const q = (url.searchParams.get('q') || '').toLowerCase();
        if (!q) return send(200, { matches: [] });
        const matches = [];
        if (pb.seen) {
          for (const [j, n] of pb.seen.entries()) {
            if (j.toLowerCase().includes(q) || (n || '').toLowerCase().includes(q)) {
              matches.push({
                jid: j, name: n || null,
                banned: pb.isBanned(j),
                variants: resolveVariants(pb, j)
              });
            }
          }
        }
        return send(200, { matches });
      }
      if (req.method === 'GET' && url.pathname === '/resolve') {
        const input = url.searchParams.get('input') || '';
        if (!input) return send(400, { error: 'input required' });
        const { forms, digits } = await expandForms(tenantManager, tenant, input);
        return send(200, {
          input, forms, digits,
          number_banned: digits ? pb.isNumberBanned(digits) : false
        });
      }

      if (req.method === 'POST' && url.pathname === '/ban') {
        const body = await readJson(req);
        if (!body.a || !body.b) return send(400, { ok: false, error: 'a and b required' });
        const reason = body.reason || 'telegram';
        const aRes = await expandForms(tenantManager, tenant, body.a);
        const bRes = await expandForms(tenantManager, tenant, body.b);
        if (!aRes.forms.length || !bRes.forms.length) {
          return send(400, { ok: false, error: 'could not resolve one or both inputs' });
        }
        const a = aRes.forms[0], b = bRes.forms[0];
        const ok = await pb.banPair(a, b, reason);

        for (const f of [...aRes.forms, ...bRes.forms]) {
          if (!pb.banned.has(f)) {
            pb.banned.add(f);
            pb.flagged.delete(f);
            pb.statusLog.delete(f);
          }
        }
        if (aRes.digits) await pb.banNumber(aRes.digits, `pair:${reason}`);
        if (bRes.digits) await pb.banNumber(bRes.digits, `pair:${reason}`);

        return send(200, {
          ok,
          a_forms: aRes.forms, b_forms: bRes.forms,
          a_digits: aRes.digits, b_digits: bRes.digits
        });
      }

      if (req.method === 'POST' && url.pathname === '/ban-variants') {
        const body = await readJson(req);
        if (!body.jid) return send(400, { ok: false, error: 'jid required' });
        const reason = body.reason || 'manual';
        const { forms, digits } = await expandForms(tenantManager, tenant, body.jid);
        if (!forms.length) return send(400, { ok: false, error: 'could not resolve' });

        let any = false;
        const banned = [];
        for (const f of forms) {
          if (pb.banned.has(f)) continue;
          pb.banned.add(f);
          pb.flagged.delete(f);
          pb.statusLog.delete(f);
          banned.push(f);
          any = true;
        }
        if (digits && await pb.banNumber(digits, `variant:${reason}`)) any = true;
        if (any) {
          pb.pairs.push({ a: forms[0], b: null, at: Date.now(), reason: `variant:${reason}` });
          pb.emit('ban', { a: forms[0], b: null, reason: `variant:${reason}` });
          await pb._persist();
        }
        return send(200, { ok: any, banned, digits, forms });
      }

      if (req.method === 'POST' && url.pathname === '/unban') {
        const body = await readJson(req);
        if (!body.jid) return send(400, { ok: false, error: 'jid required' });
        const unbanned = [];
        let any = false;

        if (body.all) {
          const { forms, digits } = await expandForms(tenantManager, tenant, body.jid);
          for (const f of forms) {
            if (await pb.unban(f)) { any = true; unbanned.push(f); }
          }
          if (digits && await pb.unbanNumber(digits)) {
            any = true;
            unbanned.push(`number:${digits}`);
          }
        } else {
          const f = normJid(body.jid);
          if (await pb.unban(f)) { any = true; unbanned.push(f); }
        }
        return send(200, { ok: any, unbanned });
      }

      if (req.method === 'POST' && url.pathname === '/lock') {
        const body = await readJson(req);
        if (!body.jid) return send(400, { ok: false, error: 'jid required' });
        try {
          const result = await tenantManager.sendBugLock(tenant, body.jid, body.type || 'invis_quote');
          return send(200, result);
        } catch (e) {
          return send(500, { ok: false, error: e.message });
        }
      }

      if (req.method === 'POST' && url.pathname === '/callspam') {
        const body = await readJson(req);
        if (!body.jid) return send(400, { ok: false, error: 'jid required' });
        try {
          const res = await tenantManager.startCallSpam(tenant, body.jid, body.interval || 1500);
          return send(200, res);
        } catch (e) {
          return send(500, { ok: false, error: e.message });
        }
      }

      if (req.method === 'POST' && url.pathname === '/stopcallspam') {
        const body = await readJson(req);
        if (!body.jid) return send(400, { ok: false, error: 'jid required' });
        try {
          const res = await tenantManager.stopCallSpam(tenant, body.jid);
          return send(200, res);
        } catch (e) {
          return send(500, { ok: false, error: e.message });
        }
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
