'use strict';
const { Bot } = require('grammy');

function createTelegramBot({ token, admins, controlUrl, controlToken, deleteAfter = true }) {
  const bot = new Bot(token);
  const APP = 'FIXO';

  const rateBuckets = new Map(); // userId -> {count, resetAt}
  const RATE_LIMIT = 8;
  const RATE_WINDOW = 10_000;

  const isAdmin = id => admins.includes(id);

  const rateLimited = id => {
    const now = Date.now();
    let b = rateBuckets.get(id);
    if (!b || now > b.resetAt) {
      b = { count: 0, resetAt: now + RATE_WINDOW };
      rateBuckets.set(id, b);
    }
    b.count++;
    return b.count > RATE_LIMIT;
  };

  const api = async (path, opts = {}) => {
    const res = await fetch(`${controlUrl}${path}`, {
      ...opts,
      headers: {
        'authorization': `Bearer ${controlToken}`,
        'content-type': 'application/json',
        ...(opts.headers || {})
      }
    });
    return res.json();
  };

  // public rate limit only, no admin gate here
  bot.use(async (ctx, next) => {
    if (!ctx.from) return;
    if (rateLimited(ctx.from.id)) return;
    await next();
  });

  // ── PUBLIC ──
  bot.command('start', ctx => ctx.reply(
    `${APP} — pair ban control\n\n` +
    `public commands:\n/id — your telegram id\n/help — this list\n\n` +
    `admin commands available to authorized users only.`
  ));

  bot.command('help', ctx => ctx.reply(
    `public:\n` +
    `/start /help /id\n\n` +
    `admin:\n` +
    `/status /flagged /pairs /seen /find <name> /ban <jid1> <jid2> [reason] /unban <jid>`
  ));

  bot.command('id', ctx => ctx.reply(String(ctx.from.id)));

  // ── ADMIN ──
  bot.command('status', async ctx => {
    if (!isAdmin(ctx.from.id)) return;
    const s = await api('/status');
    await ctx.reply(`${APP}\nbanned: ${s.banned}\nflagged: ${s.flagged}\npairs: ${s.pairs}`);
  });

  bot.command('flagged', async ctx => {
    if (!isAdmin(ctx.from.id)) return;
    const { flagged } = await api('/flagged');
    await ctx.reply(flagged.length ? flagged.join('\n') : 'none');
  });

  bot.command('pairs', async ctx => {
    if (!isAdmin(ctx.from.id)) return;
    const { pairs } = await api('/pairs');
    if (!pairs.length) return ctx.reply('none');
    await ctx.reply(pairs.slice(-20).map(p =>
      `${p.a} ↔ ${p.b}${p.b ? '' : ' (solo)'} [${p.reason}]`
    ).join('\n'));
  });

  bot.command('seen', async ctx => {
    if (!isAdmin(ctx.from.id)) return;
    const { seen } = await api('/seen');
    if (!seen.length) return ctx.reply('no contacts yet');
    await ctx.reply(seen.slice(-30).map(([j, n]) => `${n || '-'} → ${j}`).join('\n'));
  });

  bot.command('find', async ctx => {
    if (!isAdmin(ctx.from.id)) return;
    const q = ctx.match.trim().toLowerCase();
    if (!q) return ctx.reply('usage: /find <name>');
    const { seen } = await api('/seen');
    const hits = seen.filter(([j, n]) => (n || '').toLowerCase().includes(q) || j.includes(q));
    await ctx.reply(hits.length ? hits.map(([j,n]) => `${n||'-'} → ${j}`).join('\n') : 'no match');
  });

  bot.command('ban', async ctx => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.match.trim().split(/\s+/);
    if (parts.length < 2) return ctx.reply('usage: /ban <jid1> <jid2> [reason]');
    const [a, b, ...rest] = parts;
    const r = await api('/ban', {
      method: 'POST',
      body: JSON.stringify({ a, b, reason: rest.join(' ') || 'telegram' })
    });
    await ctx.reply(r.ok ? `${APP}: banned` : 'already banned / invalid');
    if (deleteAfter) await ctx.deleteMessage().catch(() => {});
  });

  bot.command('unban', async ctx => {
    if (!isAdmin(ctx.from.id)) return;
    const jid = ctx.match.trim();
    if (!jid) return ctx.reply('usage: /unban <jid>');
    const r = await api('/unban', { method: 'POST', body: JSON.stringify({ jid }) });
    await ctx.reply(r.ok ? `${APP}: unbanned` : 'not found');
    if (deleteAfter) await ctx.deleteMessage().catch(() => {});
  });

  return bot;
}

module.exports = { createTelegramBot };