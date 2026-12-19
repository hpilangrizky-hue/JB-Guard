import express from 'express';
import pino from 'pino';
import * as baileys from '@whiskeysockets/baileys';const { useMultiFileAuthState, DisconnectReason } = baileys;
const makeWASocket = baileys.default?.default ?? baileys.default ?? baileys.makeWASocket;
import fs from 'node:fs';
import path from 'node:path';

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const AUTH_DIR = process.env.AUTH_DIR || path.join(process.cwd(), 'data', 'auth');
const logger = pino({ level: 'silent' });
app.use(express.json({ limit: '32kb' }));
app.use(express.static('public'));

let sock = null;
let state = 'OFFLINE';
let lastError = '';
let pairingCode = '';
let shouldReconnect = false;
let starting = false;
let pairResolver = null;
let pairRejecter = null;
const groupSettings = new Map();
const recentMessages = new Map();

function authorized(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'ADMIN_PASSWORD belum diatur di Railway Variables.' });
  const supplied = req.headers.authorization?.replace(/^Bearer\s+/i, '') || req.body?.password;
  if (supplied !== ADMIN_PASSWORD) return res.status(401).json({ error: 'Password dashboard salah.' });
  next();
}
function publicStatus() {
  return { status: state, connected: state === 'ONLINE', pairingCode: pairingCode || null, lastError: lastError || null };
}

async function startWhatsApp(phoneNumber = '') {
  if (starting) throw new Error('Proses koneksi sedang berjalan. Tunggu sebentar.');
  if (sock && state === 'ONLINE') throw new Error('WhatsApp sudah terhubung.');
  starting = true;
  shouldReconnect = true;
  pairingCode = '';
  lastError = '';
  state = 'CONNECTING';
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  sock = makeWASocket({ auth: authState, logger, printQRInTerminal: false, browser: ['JB Guard', 'Chrome', '1.0.0'], markOnlineOnConnect: false });
  sock.ev.on('creds.update', saveCreds);

  const codePromise = phoneNumber && !authState.creds.registered ? new Promise((resolve, reject) => {
    pairResolver = resolve;
    pairRejecter = reject;
    setTimeout(() => { if (pairResolver) { pairResolver = null; pairRejecter = null; reject(new Error('Waktu meminta kode habis. Coba lagi.')); } }, 60000).unref();
  }) : Promise.resolve(null);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr && phoneNumber && !authState.creds.registered && pairResolver) {
      try {
        const code = await sock.requestPairingCode(phoneNumber);
        pairingCode = code;
        pairResolver?.(code);
        pairResolver = null;
        pairRejecter = null;
      } catch (err) {
        lastError = err.message;
        pairRejecter?.(err);
        pairResolver = null;
        pairRejecter = null;
      }
    }
    if (connection === 'open') { state = 'ONLINE'; pairingCode = ''; lastError = ''; }
    if (connection === 'close') {
      state = 'OFFLINE';
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      if (shouldReconnect && statusCode !== DisconnectReason.loggedOut) {
        setTimeout(() => { if (shouldReconnect) startWhatsApp().catch(e => { lastError = e.message; state = 'OFFLINE'; }); }, 2500).unref();
      } else if (statusCode === DisconnectReason.loggedOut) {
        lastError = 'Sesi WhatsApp keluar. Hubungkan ulang dengan pairing.';
      }
    }
  });
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) await handleMessage(msg).catch(() => {});
  });
  starting = false;
  return await codePromise;
}

async function handleMessage(msg) {
  if (!msg.message || msg.key.fromMe) return;
  const jid = msg.key.remoteJid;
  if (!jid?.endsWith('@g.us')) return;
  const text = (msg.message.conversation || msg.message.extendedTextMessage?.text || '').trim();
  if (!text) return;
  const now = Date.now();
  const sender = msg.key.participant || msg.key.remoteJid;
  const key = `${jid}:${sender}`;
  const old = recentMessages.get(key) || [];
  const recent = old.filter(t => now - t < 10000);
  recent.push(now); recentMessages.set(key, recent);
  const settings = groupSettings.get(jid) || { antiLink: false, antiSpam: false, welcome: true };

  if (settings.antiSpam && recent.length >= 7) {
    await sock.sendMessage(jid, { text: '⚠️ Peringatan: jangan spam pesan ya.' });
    return;
  }
  if (settings.antiLink && /(https?:\/\/|www\.|chat\.whatsapp\.com\/)/i.test(text)) {
    await sock.sendMessage(jid, { text: '🔗 Link terdeteksi. Mohon ikuti aturan grup.' });
    return;
  }
  if (/^\.done\b/i.test(text)) await sock.sendMessage(jid, { text: '✅ Transaksi ditandai DONE. Terima kasih sudah menggunakan JB Guard.' });
  if (/^\.menu$/i.test(text)) await sock.sendMessage(jid, { text: '🤖 *JB GUARD MENU*\n.done — tandai transaksi selesai\n.menu — tampilkan menu\n\nFitur admin lainnya bisa diaktifkan dari dashboard.' });
}

app.get('/api/status', (_req, res) => res.json(publicStatus()));
app.post('/api/connect', authorized, async (req, res) => {
  try {
    const number = String(req.body.number || '').replace(/\D/g, '');
    if (!/^\d{10,15}$/.test(number)) return res.status(400).json({ error: 'Masukkan nomor WhatsApp dengan kode negara, angka saja. Contoh Indonesia: 62812xxxxxxx.' });
    if (state === 'ONLINE') return res.status(409).json({ error: 'WhatsApp sudah terhubung.' });
    const code = await startWhatsApp(number);
    res.json({ ok: true, pairingCode: code, message: 'Masukkan kode ini di WhatsApp: Setelan > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon.' });
  } catch (e) { starting = false; state = 'OFFLINE'; lastError = e.message; res.status(500).json({ error: e.message }); }
});
app.post('/api/start', authorized, async (_req, res) => {
  try {
    if (state === 'ONLINE' || state === 'CONNECTING') return res.json({ ok: true, ...publicStatus() });
    await startWhatsApp();
    res.json({ ok: true, ...publicStatus() });
  } catch (e) { starting = false; state = 'OFFLINE'; lastError = e.message; res.status(500).json({ error: e.message }); }
});
app.post('/api/stop', authorized, async (_req, res) => {
  shouldReconnect = false;
  pairingCode = '';
  if (sock) { try { sock.end(undefined); } catch {} sock = null; }
  state = 'OFFLINE';
  res.json({ ok: true, ...publicStatus(), message: 'Bot dimatikan. Data sesi tetap disimpan.' });
});
app.get('/api/groups', authorized, async (_req, res) => {
  try {
    if (!sock || state !== 'ONLINE') return res.json({ groups: [] });
    const groups = await sock.groupFetchAllParticipating();
    res.json({ groups: Object.values(groups).map(g => ({ id: g.id, subject: g.subject, participants: g.participants?.length || 0 })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/group-settings', authorized, (req, res) => {
  const { id, antiLink, antiSpam, welcome } = req.body;
  if (!id || !id.endsWith('@g.us')) return res.status(400).json({ error: 'ID grup tidak valid.' });
  groupSettings.set(id, { antiLink: !!antiLink, antiSpam: !!antiSpam, welcome: !!welcome });
  res.json({ ok: true });
});
app.listen(PORT, '0.0.0.0', () => console.log(`JB Guard listening on ${PORT}`));
