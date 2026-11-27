'use strict';
const crypto = require('crypto');
const path = require('path');
const fs = require('fs/promises');
const {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const { PairBanManager } = require('./pairBan');
const { createControlServer, normJid } = require('./controlServer');
const { createTelegramBot } = require('./telegramBot');
const { startHealthServer } = require('./health');

const APP = 'FIXO';
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const PORT = Number(process.env.PORT || 10000);
const CONTROL_PORT = Number(process.env.CONTROL_PORT || 47821);
const CONTROL_TOKEN = process.env.CONTROL_TOKEN || crypto.randomBytes(24).toString('hex');
const TG_TOKEN = process.env.TG_TOKEN;
const TG_ADMINS = (process.env.TG_ADMINS || '').split(',').map(Number).filter(Boolean);
const PHONE_NUMBER = (process.env.PHONE_NUMBER || '').replace(/\D/g, '');

let reconnectAttempts = 0;
let RESOLVED_DATA_DIR = DATA_DIR;

async function ensureDataDir(dir) {
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.access(dir, fs.constants.W_OK);
    return dir;
  } catch (e) {
    if (e.code === 'EACCES' || e.code === 'EROFS' || e.code === 'ENOENT' || e.code === 'EPERM') {
      const fallback = path.join(process.cwd(), 'data');
      console.warn(`[${APP}] ${dir} not writable (${e.code}) — falling back to ${fallback}`);
      await fs.mkdir(fallback, { recursive: true });
      return fallback;
    }
    throw e;
  }
}

async function startWhatsApp(pb) {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(RESOLVED_DATA_DIR, 'auth'));
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    auth: state,
    version,
    syncFullHistory: false
  });

  sock.ev.on('creds.update', saveCreds);

  if (!state.creds.registered) {
    console.log(`[${APP}] not registered — requesting pairing code for ${PHONE_NUMBER}`);
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(PHONE_NUMBER);
        console.log('============================================');
        console.log(`[${APP}] PAIRING CODE: ${code}`);
        console.log('WhatsApp → Settings → Linked Devices → Link with phone number');
        console.log('============================================');
      } catch (e) {
        console.error(`[${APP}] pairing code failed:`, e.message);
      }
    }, 5000);
  }

  sock.ev.on('messages.upsert', async ({ messages }) => {
    for (const m of messages) {
      if (!m.message) continue;
      const jid = normJid(m.key.participant || m.key.remoteJid);
      if (!jid) continue;

      if (m.pushName && !pb.seen.has(jid)) pb.seen.set(jid, m.pushName);

      if (pb.isBanned(jid)) continue;

      if (m.key.remoteJid === 'status@broadcast') {
        pb.recordStatus(jid);
        continue;
      }
    }
  });

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log(`[${APP}] QR available:`, qr);
    }
    if (connection === 'open') {
      reconnectAttempts = 0;
      console.log(`[${APP}] WhatsApp connected`);
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.error(`[${APP}] logged out — wipe ${RESOLVED_DATA_DIR}/auth and re-pair`);
        return;
      }
      reconnectAttempts++;
      const delay = Math.min(30000, 1000 * Math.pow(2, reconnectAttempts));
      console.log(`[${APP}] reconnect in ${delay}ms`);
      setTimeout(() => startWhatsApp(pb).catch(console.error), delay);
    }
  });

  return sock;
}

async function main() {
  if (!PHONE_NUMBER) {
    console.error(`[${APP}] PHONE_NUMBER env var is required — set it in Render dashboard`);
    process.exit(1);
  }

  RESOLVED_DATA_DIR = await ensureDataDir(DATA_DIR);
  console.log(`[${APP}] data dir: ${RESOLVED_DATA_DIR}`);

  const pb = await new PairBanManager({
    file: path.join(RESOLVED_DATA_DIR, 'fixo-pairban.json'),
    floodThreshold: 5,
    floodWindowMs: 3000,
    autoBanOnFlood: true
  }).init();
  pb.seen = new Map();

  pb.on('flood', ({ jid }) => console.log(`[${APP}:FLOOD]`, jid));
  pb.on('ban',   ({ a, b, reason }) => console.log(`[${APP}:BAN]`, a, b || '-', reason));
  pb.on('error', e => console.error(`[${APP}:ERR]`, e.message));

  await startWhatsApp(pb);

  createControlServer(pb, { port: CONTROL_PORT, token: CONTROL_TOKEN });
  console.log(`[${APP}:CTL] 127.0.0.1:${CONTROL_PORT}`);

  startHealthServer(PORT, pb);
  console.log(`[${APP}:HTTP] 0.0.0.0:${PORT}`);

  if (TG_TOKEN && TG_ADMINS.length) {
    const tg = createTelegramBot({
      token: TG_TOKEN,
      admins: TG_ADMINS,
      controlUrl: `http://127.0.0.1:${CONTROL_PORT}`,
      controlToken: CONTROL_TOKEN
    });
    tg.start({ onStart: () => console.log(`[${APP}:TG] control up`) });
  } else {
    console.log(`[${APP}:TG] disabled — TG_TOKEN/TG_ADMINS unset`);
  }

  const selfUrl = process.env.RENDER_EXTERNAL_URL;
  if (selfUrl) {
    setInterval(() => { fetch(`${selfUrl}/health`).catch(() => {}); }, 4 * 60 * 1000).unref();
  }
}

process.on('uncaughtException',  e => console.error(`[${APP}:uncaught]`, e));
process.on('unhandledRejection', e => console.error(`[${APP}:unhandled]`, e));

main().catch(e => { console.error(e); process.exit(1); });
