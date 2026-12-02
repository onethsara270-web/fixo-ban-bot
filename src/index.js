'use strict';
const crypto = require('crypto');
const path = require('path');
const fs = require('fs/promises');
const { TenantManager } = require('./tenants');
const { EconomyManager } = require('./economy');
const { createControlServer } = require('./controlServer');
const { createTelegramBot } = require('./telegramBot');
const { startHealthServer } = require('./health');

const APP = 'FIXO';
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const PORT = Number(process.env.PORT || 10000);
const CONTROL_PORT = Number(process.env.CONTROL_PORT || 47821);
const CONTROL_TOKEN = process.env.CONTROL_TOKEN || crypto.randomBytes(24).toString('hex');
const TG_TOKEN = process.env.TG_TOKEN;

async function ensureDataDir(dir) {
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.access(dir, fs.constants.W_OK);
    return dir;
  } catch (e) {
    const fallback = path.join(process.cwd(), 'data');
    console.warn(`[${APP}] ${dir} not writable (${e.code}) — fallback ${fallback}`);
    await fs.mkdir(fallback, { recursive: true });
    return fallback;
  }
}

async function main() {
  if (!TG_TOKEN) {
    console.error(`[${APP}] TG_TOKEN required`);
    process.exit(1);
  }

  const resolvedDataDir = await ensureDataDir(DATA_DIR);
  console.log(`[${APP}] data dir: ${resolvedDataDir}`);

  const economy = await new EconomyManager(resolvedDataDir).init();

  let tgBot = null;
  const notifier = async (tgId, text, opts = {}) => {
    if (!tgBot) return;
    try { await tgBot.api.sendMessage(tgId, text, opts); } catch {}
  };

  const tm = await new TenantManager(resolvedDataDir, notifier).load();

  createControlServer(tm, { port: CONTROL_PORT, token: CONTROL_TOKEN });
  console.log(`[${APP}:CTL] 127.0.0.1:${CONTROL_PORT}`);

  startHealthServer(PORT, tm);
  console.log(`[${APP}:HTTP] 0.0.0.0:${PORT}`);

  tgBot = createTelegramBot({
    token: TG_TOKEN,
    controlUrl: `http://127.0.0.1:${CONTROL_PORT}`,
    controlToken: CONTROL_TOKEN,
    tenantManager: tm,
    economy
  });
  tgBot.start({ onStart: () => console.log(`[${APP}:TG] multi-tenant up`) });

  await tm.startAll();

  const selfUrl = process.env.RENDER_EXTERNAL_URL;
  if (selfUrl) {
    setInterval(() => { fetch(`${selfUrl}/health`).catch(() => {}); }, 4 * 60 * 1000).unref();
  }
}

process.on('uncaughtException',  e => console.error(`[${APP}:uncaught]`, e));
process.on('unhandledRejection', e => console.error(`[${APP}:unhandled]`, e));

main().catch(e => { console.error(e); process.exit(1); });
