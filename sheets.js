/**
 * sheets.js — Modul Integrasi Google Sheets
 *
 * Menggunakan Google Sheets API v4 via service account (sama dengan Firebase).
 * User cukup share spreadsheet mereka ke email service account.
 *
 * Setup:
 *  1. Aktifkan Google Sheets API di Google Cloud Console
 *  2. Buat spreadsheet baru di Google Sheets
 *  3. Share spreadsheet ke email service account (ada di serviceAccountKey.json → client_email)
 *  4. Copy spreadsheet ID dari URL: docs.google.com/spreadsheets/d/[SPREADSHEET_ID]/edit
 *  5. Simpan SPREADSHEET_ID di .env
 */

const { google } = require('googleapis');
const serviceAccount = require(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccountKey.json');

// ─── Inisialisasi Google Auth ─────────────────────────────────────────────────
const auth = new google.auth.GoogleAuth({
  credentials: serviceAccount,
  scopes: ['https://www.googleapis.com/auth/spreadsheets'],
});

const sheetsAPI = google.sheets({ version: 'v4', auth });

// ─── Helper: Format tanggal Indonesia ────────────────────────────────────────
function formatDate(date) {
  return date.toLocaleDateString('id-ID', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  });
}

// ─── Helper: Format hanya tanggal ────────────────────────────────────────────
function formatDateOnly(date) {
  return date.toLocaleDateString('id-ID', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
}

// ─── ensureSheetExists ────────────────────────────────────────────────────────
/**
 * Cek apakah sheet dengan nama tertentu sudah ada, jika tidak buat baru.
 * Sheet dinamai berdasarkan nomor telepon user.
 */
async function ensureSheetExists(spreadsheetId, sheetName) {
  const spreadsheet = await sheetsAPI.spreadsheets.get({ spreadsheetId });
  const sheets = spreadsheet.data.sheets || [];
  const exists = sheets.some(s => s.properties.title === sheetName);

  if (!exists) {
    await sheetsAPI.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [{
          addSheet: {
            properties: {
              title: sheetName,
              gridProperties: { rowCount: 1000, columnCount: 6 },
            },
          },
        }],
      },
    });

    // Tambahkan header row
    await sheetsAPI.spreadsheets.values.update({
      spreadsheetId,
      range: `${sheetName}!A1:E1`,
      valueInputOption: 'RAW',
      requestBody: {
        values: [['Tanggal & Waktu', 'Makanan', 'Kalori (kcal)', 'Total Harian (kcal)', 'Catatan']],
      },
    });

    console.log(`[Sheets] Sheet baru dibuat: ${sheetName}`);
  }
}

// ─── appendLog ────────────────────────────────────────────────────────────────
/**
 * Tambahkan satu baris log kalori ke Google Sheets.
 * Sheet dinamai berdasarkan nomor telepon (misal: "628123456789").
 *
 * @param {string} phone
 * @param {string} foodName
 * @param {number} calories
 * @param {number} dailyTotal
 */
async function appendLog(phone, foodName, calories, dailyTotal) {
  const spreadsheetId = process.env.SPREADSHEET_ID;
  if (!spreadsheetId) {
    console.warn('[Sheets] SPREADSHEET_ID tidak diset, skip logging ke Sheets.');
    return;
  }

  try {
    const sheetName = `User_${phone}`;
    await ensureSheetExists(spreadsheetId, sheetName);

    const now = new Date();
    await sheetsAPI.spreadsheets.values.append({
      spreadsheetId,
      range: `${sheetName}!A:E`,
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
      requestBody: {
        values: [[
          formatDate(now),
          foodName,
          calories,
          dailyTotal,
          '',
        ]],
      },
    });

    console.log(`[Sheets] Log ditambahkan: ${phone} → ${foodName}`);
  } catch (err) {
    // Jangan crash bot jika Sheets gagal, cukup log error
    console.error('[Sheets] Gagal append log:', err.message);
  }
}

// ─── exportRecap ──────────────────────────────────────────────────────────────
/**
 * Export rekap kalori ke sheet khusus "Rekap_Mingguan" atau "Rekap_Bulanan".
 * Mengelompokkan data per hari dan menghitung total & rata-rata.
 *
 * @param {string} phone
 * @param {Array} logs - Array dari getLogsForRange()
 * @param {string} period - 'minggu' | 'bulan'
 * @returns {object} { sheetUrl, totalCalories, avgCalories, days }
 */
async function exportRecap(phone, logs, period) {
  const spreadsheetId = process.env.SPREADSHEET_ID;
  if (!spreadsheetId) throw new Error('SPREADSHEET_ID tidak diset di .env');

  // Kelompokkan log per hari
  const perDay = {};
  for (const log of logs) {
    const dayKey = formatDateOnly(log.created_at);
    if (!perDay[dayKey]) perDay[dayKey] = { total: 0, items: [] };
    perDay[dayKey].total += log.calories;
    perDay[dayKey].items.push(`${log.food_name} (${log.calories})`);
  }

  const days = Object.keys(perDay).sort();
  const totalCalories = days.reduce((sum, d) => sum + perDay[d].total, 0);
  const avgCalories = days.length > 0 ? Math.round(totalCalories / days.length) : 0;

  // Buat nama sheet rekap
  const timestamp = new Date().toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit' });
  const sheetName = `Rekap_${period === 'minggu' ? 'Minggu' : 'Bulan'}_${phone}_${timestamp}`;

  await ensureSheetExists(spreadsheetId, sheetName);

  // Baris header rekap
  const rows = [
    [`REKAP KALORI ${period.toUpperCase()} - ${phone}`],
    [`Digenerate: ${formatDate(new Date())}`],
    [''],
    ['Tanggal', 'Total Kalori (kcal)', 'Detail Makanan'],
  ];

  // Baris per hari
  for (const day of days) {
    rows.push([
      day,
      perDay[day].total,
      perDay[day].items.join(', '),
    ]);
  }

  // Baris summary
  rows.push(['']);
  rows.push(['TOTAL', totalCalories, `${days.length} hari`]);
  rows.push(['RATA-RATA/HARI', avgCalories, '']);

  // Tulis ke sheet
  await sheetsAPI.spreadsheets.values.update({
    spreadsheetId,
    range: `${sheetName}!A1`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: rows },
  });

  const sheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
  console.log(`[Sheets] Rekap dibuat: ${sheetName}`);

  return { sheetUrl, totalCalories, avgCalories, days: days.length };
}

module.exports = { appendLog, exportRecap };