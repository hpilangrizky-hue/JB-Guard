
import express from 'express';
import pino from 'pino';
import * as baileys from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import fs from 'node:fs';
import path from 'node:path';

const { useMultiFileAuthState, DisconnectReason } = baileys;
const makeWASocket = baileys.default?.default ?? baileys.default ?? baileys.makeWASocket;

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const AUTH_DIR = process.env.AUTH_DIR || path.join(process.cwd(), 'data', 'auth');
const logger = pino({ level: 'silent' });

app.use(express.json({ limit: '32kb' }));
app.use(express.static('public'));

let sock = null;
let state = 'OFFLINE';
let qrCode = null;
let lastError = '';
let shouldReconnect = false;
let starting = false;

const groupSettings = new Map();
const recentMessages = new Map();

function authorized(req, res, next) {
  if (!ADMIN_PASSWORD) {
    return res.status(503).json({ error: 'ADMIN_PASSWORD belum diatur.' });
  }
  const supplied = req.headers.authorization?.replace(/^Bearer\s+/i, '') || req.body?.password;
  if (supplied !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Password dashboard salah.' });
  }
  next();
}

function publicStatus() {
  return { status: state, qr: qrCode, error: lastError };
}

async function startWhatsApp() {
  if (starting || state === 'ONLINE' || state === 'CONNECTING') return;

  starting = true;
  shouldReconnect = true;
  state = 'CONNECTING';
  qrCode = null;
  lastError = '';

  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const { state: authState, saveCreds } =
      await useMultiFileAuthState(AUTH_DIR);

    sock = makeWASocket({
      auth: authState,
      logger,
      printQRInTerminal: false,
      browser: ['JB Guard', 'Chrome', '1.0.0'],
      markOnlineOnConnect: false
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          qrCode = await QRCode.toDataURL(qr);
          state = 'SCAN_QR';
        } catch (err) {
          lastError = err.message;
        }
      }

      if (connection === 'open') {
        state = 'ONLINE';
        qrCode = null;
        lastError = '';
      }

      if (connection === 'close') {
        state = 'OFFLINE';
        qrCode = null;
        sock = null;

        const code = lastDisconnect?.error?.output?.statusCode;

        if (shouldReconnect && code !== DisconnectReason.loggedOut) {
          setTimeout(() => {
            if (shouldReconnect) {
              startWhatsApp().catch(err => {
                lastError = err.message;
                state = 'OFFLINE';
              });
            }
          }, 3000);
        } else if (code === DisconnectReason.loggedOut) {
          lastError = 'Sesi WhatsApp keluar. Hubungkan ulang.';
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        await handleMessage(msg).catch(() => {});
      }
    });

  } catch (err) {
    state = 'OFFLINE';
    lastError = err.message;
    throw err;
  } finally {
    starting = false;
  }
}

async function handleMessage(msg) {
  if (!msg.message || msg.key.fromMe) return;

  const jid = msg.key.remoteJid;
  if (!jid?.endsWith('@g.us')) return;

  const messageText = (
    msg.message.conversation ||
    msg.message.extendedTextMessage?.text ||
    ''
  ).trim();

  if (!messageText) return;

  const now = Date.now();
  const sender = msg.key.participant || jid;
  const key = `${jid}:${sender}`;
  const old = recentMessages.get(key) || [];
  const recent = old.filter(t => now - t < 10000);

  recent.push(now);
  recentMessages.set(key, recent);

  const settings = groupSettings.get(jid) || {
    antiLink: false,
    antiSpam: false,
    welcome: true
  };

  if (settings.antiSpam && recent.length >= 7) {
    await sock.sendMessage(jid, {
      text: '⚠️ Peringatan: jangan spam pesan ya.'
    });
    return;
  }

  if (
    settings.antiLink &&
    /(https?:\/\/|www\.|chat\.whatsapp\.com\/)/i.test(messageText)
  ) {
    await sock.sendMessage(jid, {
      text: '🔗 Link terdeteksi. Mohon ikuti aturan grup.'
    });
    return;
  }

  if (/^\.done\b/i.test(messageText)) {
    await sock.sendMessage(jid, {
      text: '✅ Transaksi ditandai DONE. Terima kasih!'
    });
  }

  if (/^\.menu$/i.test(messageText)) {
    await sock.sendMessage(jid, {
      text: '🤖 *JB GUARD MENU*\n.done — tandai transaksi selesai\n.menu — tampilkan menu'
    });
  }
}

app.get('/api/status', (_req, res) => {
  res.json(publicStatus());
});

app.post('/api/start', authorized, async (_req, res) => {
  try {
    if (state === 'ONLINE' || state === 'SCAN_QR' || starting) {
      return res.json({ ok: true, ...publicStatus() });
    }

    await startWhatsApp();
    res.json({ ok: true, ...publicStatus() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/stop', authorized, (_req, res) => {
  shouldReconnect = false;
  qrCode = null;

  if (sock) {
    try {
      sock.end(undefined);
    } catch {}
    sock = null;
  }

  state = 'OFFLINE';
  res.json({ ok: true, ...publicStatus() });
});

app.get('/api/groups', authorized, async (_req, res) => {
  try {
    if (!sock || state !== 'ONLINE') {
      return res.json({ groups: [] });
    }

    const groups = await sock.groupFetchAllParticipating();

    res.json({
      groups: Object.values(groups).map(g => ({
        id: g.id,
        subject: g.subject,
        participants: g.participants?.length || 0
      }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/group-settings', authorized, (req, res) => {
  const { id, antiLink, antiSpam, welcome } = req.body;

  if (!id || !id.endsWith('@g.us')) {
    return res.status(400).json({ error: 'ID grup tidak valid.' });
  }

  groupSettings.set(id, {
    antiLink: !!antiLink,
    antiSpam: !!antiSpam,
    welcome: !!welcome
  });

  res.json({ ok: true });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`JB Guard listening on ${PORT}`);
});
