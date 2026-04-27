require('dotenv').config();
/**
 * app.js — Bot WhatsApp Calorie Tracker
 *
 * DAFTAR PERINTAH USER:
 *   /hapus          → Hapus log terakhir
 *   /rekap minggu   → Rekap kalori 7 hari ke Google Sheets
 *   /rekap bulan    → Rekap kalori 30 hari ke Google Sheets
 *   /total          → Total kalori hari ini
 *   /help           → Tampilkan bantuan
 *
 * PERINTAH ADMIN (dari nomor bot sendiri):
 *   PAUSE           → Matikan bot
 *   START           → Hidupkan bot
 */

const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, downloadMediaMessage } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const qrcode = require('qrcode-terminal');
const pino = require('pino');

const { getOrCreateUser, decrementQuota, incrementQuota, insertCalorieLog, deleteLastLog, getDailyTotal, getLogsForRange } = require('./db');
const { analyzeFood } = require('./gemini');
const { appendLog, exportRecap } = require('./sheets');

const SUPPORTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
let isBotActive = true;

const HELP_MSG =
  `📋 *Panduan Calorie Tracker Bot*\n\n` +
  `*Input Makanan:*\n` +
  `• Ketik nama makanan dan porsinya\n` +
  `  Contoh: _"nasi goreng 1 piring"_\n` +
  `• Kirim foto makanan (bisa + keterangan)\n\n` +
  `*Perintah:*\n` +
  `• */hapus* — Batalkan entri terakhir\n` +
  `• */total* — Lihat total kalori hari ini\n` +
  `• */rekap minggu* — Rekap 7 hari ke Sheets\n` +
  `• */rekap bulan* — Rekap 30 hari ke Sheets\n` +
  `• */help* — Tampilkan pesan ini`;

// ─── Normalisasi nomor telepon ────────────────────────────────────────────────
function normalizePhone(jid) {
  return jid.replace(/@.+$/, '');
}

// ─── Download gambar dari pesan ───────────────────────────────────────────────
async function downloadImage(msg) {
  try {
    const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
    const mimetype = msg.message?.imageMessage?.mimetype || 'image/jpeg';
    return { buffer, mimetype };
  } catch (err) {
    console.error('[downloadImage] Error:', err.message);
    return null;
  }
}

// ─── Handler perintah /hapus ──────────────────────────────────────────────────
async function handleDelete(sock, jid, phone, user) {
  const deleted = await deleteLastLog(phone);

  if (!deleted) {
    await sock.sendMessage(jid, { text: '📭 Tidak ada log yang bisa dihapus.' });
    return;
  }

  // Kembalikan kuota jika user FREE
  if (user.subscription_status === 'FREE') {
    await incrementQuota(phone);
  }

  const newTotal = await getDailyTotal(phone);
  await sock.sendMessage(jid, {
    text:
      `✅ *Entri dihapus*\n\n` +
      `🗑️ ${deleted.food_name} (${deleted.calories} kcal)\n\n` +
      `📈 Total kalori hari ini: *${newTotal} kcal*`,
  });
}

// ─── Handler perintah /total ──────────────────────────────────────────────────
async function handleTotal(sock, jid, phone) {
  const total = await getDailyTotal(phone);
  const status = total < 1500 ? '🟢 Di bawah target' : total < 2000 ? '🟡 Mendekati target' : '🔴 Melebihi target';
  await sock.sendMessage(jid, {
    text: `📊 *Total Kalori Hari Ini*\n\n🔥 *${total} kcal*\n${status}`,
  });
}

// ─── Handler perintah /rekap ──────────────────────────────────────────────────
async function handleRecap(sock, jid, phone, period) {
  await sock.sendMessage(jid, { text: `📊 Menyiapkan rekap ${period}...` });

  try {
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - (period === 'minggu' ? 7 : 30));
    startDate.setHours(0, 0, 0, 0);

    const logs = await getLogsForRange(phone, startDate, endDate);

    if (logs.length === 0) {
      await sock.sendMessage(jid, { text: `📭 Tidak ada data untuk rekap ${period} ini.` });
      return;
    }

    const recap = await exportRecap(phone, logs, period);

    await sock.sendMessage(jid, {
      text:
        `✅ *Rekap ${period === 'minggu' ? 'Mingguan' : 'Bulanan'} Selesai*\n\n` +
        `📅 Periode: ${logs.length} entri dalam ${recap.days} hari\n` +
        `🔥 Total: *${recap.totalCalories} kcal*\n` +
        `📊 Rata-rata: *${recap.avgCalories} kcal/hari*\n\n` +
        `🔗 Lihat di Google Sheets:\n${recap.sheetUrl}`,
    });
  } catch (err) {
    console.error('[handleRecap] Error:', err.message);
    const isSheetError = err.message.includes('SPREADSHEET_ID');
    await sock.sendMessage(jid, {
      text: isSheetError
        ? '⚠️ Fitur rekap belum dikonfigurasi. Hubungi admin untuk setup Google Sheets.'
        : '❌ Gagal membuat rekap. Coba lagi nanti.',
    });
  }
}

// ─── Handler pesan utama ──────────────────────────────────────────────────────
async function handleMessage(sock, msg) {
  const jid = msg.key.remoteJid;

  // Filter: grup, newsletter, broadcast
  if (!jid || jid === 'status@broadcast' || jid.endsWith('@g.us') || jid.endsWith('@newsletter')) return;

  const phone = normalizePhone(jid);
  const messageContent = msg.message;
  const isImage = !!messageContent?.imageMessage;
  const isText = !!messageContent?.conversation || !!messageContent?.extendedTextMessage;

  if (!isText && !isImage) return;

  const rawText = (
    messageContent?.conversation ||
    messageContent?.extendedTextMessage?.text ||
    messageContent?.imageMessage?.caption ||
    ''
  ).trim();

  // ── Perintah admin (dari nomor bot sendiri) ──────────────────────────────
  if (msg.key.fromMe) {
    const cmd = rawText.toUpperCase();
    if (cmd === 'PAUSE') {
      isBotActive = false;
      await sock.sendMessage(jid, { text: '🛑 Bot dinonaktifkan.' });
    } else if (cmd === 'START') {
      isBotActive = true;
      await sock.sendMessage(jid, { text: '✅ Bot diaktifkan.' });
    }
    return;
  }

  if (!isBotActive) return;

  const cmd = rawText.toLowerCase();

  // ── Perintah /help ────────────────────────────────────────────────────────
  if (cmd === '/help' || cmd === 'help') {
    await sock.sendMessage(jid, { text: HELP_MSG });
    return;
  }

  // ── Perintah /total ───────────────────────────────────────────────────────
  if (cmd === '/total') {
    await handleTotal(sock, jid, phone);
    return;
  }

  console.log(`[MSG] ${phone} | ${isImage ? 'Gambar' : 'Teks'} | "${rawText.substring(0, 60)}"`);

  try {
    // ── Auth & Paywall ────────────────────────────────────────────────────────
    const user = await getOrCreateUser(phone);

    // ── Perintah /hapus (butuh user terdaftar) ────────────────────────────────
    if (cmd === '/hapus' || cmd === 'hapus') {
      await handleDelete(sock, jid, phone, user);
      return;
    }

    // ── Perintah /rekap ───────────────────────────────────────────────────────
    if (cmd.startsWith('/rekap')) {
      const period = cmd.includes('bulan') ? 'bulan' : 'minggu';
      await handleRecap(sock, jid, phone, period);
      return;
    }

    // ── Cek kuota ─────────────────────────────────────────────────────────────
    if (user.subscription_status === 'FREE' && user.free_quota <= 0) {
      await sock.sendMessage(jid, {
        text:
          `⚠️ *Kuota analisis habis.*\n\n` +
          `Upgrade ke PREMIUM untuk akses tanpa batas.\n` +
          `Ketik */help* untuk informasi lebih lanjut.`,
      });
      return;
    }

    // ── Kirim status processing ───────────────────────────────────────────────
    await sock.sendMessage(jid, { text: '🔍 Menganalisis makananmu...' });

    // ── Siapkan input Gemini ──────────────────────────────────────────────────
    let geminiInput;

    if (isImage) {
      const imageData = await downloadImage(msg);
      if (!imageData || !SUPPORTED_IMAGE_TYPES.includes(imageData.mimetype)) {
        await sock.sendMessage(jid, { text: '❌ Format gambar tidak didukung. Gunakan JPG, PNG, atau WEBP.' });
        return;
      }
      geminiInput = { type: 'image', buffer: imageData.buffer, mimetype: imageData.mimetype, caption: rawText };
    } else {
      if (!rawText) return;
      geminiInput = { type: 'text', text: rawText };
    }

    // ── Analisis Gemini ───────────────────────────────────────────────────────
    const result = await analyzeFood(geminiInput);

    if (!result || result.error) {
      await sock.sendMessage(jid, { text: `❌ ${result?.error || 'Terjadi kesalahan, coba lagi.'}` });
      return;
    }

    // ── Simpan ke DB & kurangi kuota ──────────────────────────────────────────
    if (user.subscription_status === 'FREE') await decrementQuota(phone);
    await insertCalorieLog(phone, result.makanan, result.kalori);

    const dailyTotal = await getDailyTotal(phone);
    const sisaKuota = user.subscription_status === 'FREE'
      ? `\n📋 Sisa kuota: *${user.free_quota - 1}* analisis`
      : '\n⭐ Status: *PREMIUM*';

    // ── Kirim ke Google Sheets (async, tidak block reply) ─────────────────────
    appendLog(phone, result.makanan, result.kalori, dailyTotal).catch(() => {});

    // ── Reply ke user ─────────────────────────────────────────────────────────
    const replyText =
      `🍽️ *${result.makanan}*\n` +
      `🔥 Kalori: *${result.kalori} kcal*\n\n` +
      `💡 ${result.catatan}\n\n` +
      `📈 Total hari ini: *${dailyTotal} kcal*` +
      sisaKuota +
      `\n\n_Salah input? Ketik /hapus untuk membatalkan._`;

    await sock.sendMessage(jid, { text: replyText }, { quoted: msg });

  } catch (err) {
    console.error(`[handleMessage] Error ${phone}:`, err.message);
    await sock.sendMessage(jid, { text: '❌ Terjadi kesalahan internal. Coba lagi.' });
  }
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────
async function startBot() {
  const { version } = await fetchLatestBaileysVersion();
  console.log(`[BOOT] Baileys v${version.join('.')}`);

  const { state, saveCreds } = await useMultiFileAuthState('./auth_info_baileys');

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'warn' }),
    auth: state,
    browser: ['Calorie Bot', 'Chrome', '1.0.0'],
    getMessage: async () => undefined,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      qrcode.generate(qr, { small: true });
      console.log('\n[QR] Scan QR code dengan WhatsApp kamu!\n');
    }
    if (connection === 'close') {
      const shouldReconnect = (lastDisconnect?.error instanceof Boom)
        ? lastDisconnect.error.output.statusCode !== DisconnectReason.loggedOut
        : true;
      if (shouldReconnect) {
        console.log('[CONN] Reconnecting dalam 5 detik...');
        setTimeout(startBot, 5000);
      } else {
        console.log('[CONN] Logged out. Hapus folder auth_info_baileys dan jalankan ulang.');
        process.exit(0);
      }
    } else if (connection === 'open') {
      console.log('\n✅ Bot terhubung ke WhatsApp!\n');
      console.log('Perintah tersedia: /help, /hapus, /total, /rekap minggu, /rekap bulan\n');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) await handleMessage(sock, msg);
  });
}

startBot().catch(err => {
  console.error('[FATAL]', err);
  process.exit(1);
});