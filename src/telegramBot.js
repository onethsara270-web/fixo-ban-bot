'use strict';
const { Bot } = require('grammy');

function createTelegramBot({ token, admins, controlUrl, controlToken, deleteAfter = true }) {
  const bot = new Bot(token);
  const APP = 'FIXO';

  const rateBuckets = new Map();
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

  bot.use(async (ctx, next) => {
    if (!ctx.from) return;
    if (rateLimited(ctx.from.id)) return;
    await next();
  });

  bot.command('start', ctx => ctx.reply(
    `${APP} — pair ban control\n\npublic:\n/id /help\n\nadmin commands: authorized users only.`
  ));

  bot.command('help', ctx => ctx.reply(
    `public: /start /help /id\n\nadmin: /status /flagged /pairs /seen /find <name> /ban <jid1> <jid2> [reason] /banvariant <jid> [reason] /unbanall <jid> /unban <jid>`
  ));

  bot.command('id', ctx => ctx.reply(String(ctx.from.id)));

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
      `${p.a} ↔ ${p.b || '(solo)'} [${p.reason}]`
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
    const q = ctx.match.trim();
    if (!q) return ctx.reply('usage: /find <name>');
    const { matches } = await api(`/lookup?q=${encodeURIComponent(q)}`);
    if (!matches.length) return ctx.reply('no match');
    const lines = [];
    for (const m of matches) {
      lines.push(`${m.name || '-'} → ${m.jid}${m.banned ? ' [BANNED]' : ''}`);
      if (m.variants.length > 1) {
        for (const v of m.variants) {
          if (v !== m.jid) lines.push(`  alias: ${v}`);
        }
      }
    }
    await ctx.reply(lines.join('\n'));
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
    if (r.ok) {
      const extras = r.aliases && r.aliases.length > 2
        ? `\naliases banned: ${r.aliases.length}`
        : '';
      await ctx.reply(`${APP}: banned${extras}`);
    } else {
      await ctx.reply('already banned / invalid');
    }
    if (deleteAfter) await ctx.deleteMessage().catch(() => {});
  });

  bot.command('banvariant', async ctx => {
    if (!isAdmin(ctx.from.id)) return;
    const parts = ctx.match.trim().split(/\s+/);
    if (!parts[0]) return ctx.reply('usage: /banvariant <jid> [reason]');
    const [jid, ...rest] = parts;
    const r = await api('/ban-variants', {
      method: 'POST',
      body: JSON.stringify({ jid, reason: rest.join(' ') || 'telegram' })
    });
    await ctx.reply(r.ok
      ? `${APP}: banned ${r.banned.length} variant(s)\n${r.banned.join('\n')}`
      : 'already banned / no variants');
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

  bot.command('unbanall', async ctx => {
    if (!isAdmin(ctx.from.id)) return;
    const jid = ctx.match.trim();
    if (!jid) return ctx.reply('usage: /unbanall <jid>');
    const r = await api('/unban', {
      method: 'POST',
      body: JSON.stringify({ jid, all: true })
    });
    await ctx.reply(r.ok
      ? `${APP}: unbanned\n${r.unbanned.join('\n')}`
      : 'not found');
    if (deleteAfter) await ctx.deleteMessage().catch(() => {});
  });

  return bot;
}

module.exports = { createTelegramBot };
