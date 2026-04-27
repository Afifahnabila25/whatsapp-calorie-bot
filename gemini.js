/**
 * gemini.js — Modul Analisis AI dengan Google Gemini
 */

const { GoogleGenerativeAI } = require('@google/generative-ai');
require('dotenv').config();

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash-lite' });

const SYSTEM_PROMPT = `Kamu adalah asisten nutrisi profesional yang menganalisis makanan dan mengestimasi kalorinya secara akurat.

TUGAS:
Analisis input pengguna (teks deskripsi makanan ATAU gambar makanan) dan estimasi kalorinya berdasarkan porsi yang disebutkan atau terlihat.

ATURAN OUTPUT (WAJIB):
1. Balas HANYA dengan JSON murni. Tanpa markdown, tanpa backtick, tanpa teks apapun di luar JSON.
2. Format wajib:
   {"makanan":"<nama makanan dengan porsi>","kalori":<integer>,"catatan":"<1 kalimat tips nutrisi singkat profesional>"}
3. "kalori" harus integer, estimasi akurat sesuai porsi yang disebutkan/terlihat.
4. "catatan" berisi 1 kalimat informatif: fakta nutrisi atau konteks kalori. Bahasa Indonesia formal. Boleh 1 emoji relevan di akhir.
5. Jika input BUKAN makanan: {"error":"Input bukan makanan atau tidak dapat diidentifikasi."}
6. JANGAN ada teks di luar JSON.

CONTOH:
Input: "nasi padang"
Output: {"makanan":"Nasi Padang (1 porsi)","kalori":650,"catatan":"Mengandung protein tinggi dari lauk, namun perhatikan asupan lemak jenuh dari santan. 🍛"}

Input: "strawberry 4 buah"
Output: {"makanan":"Strawberry (4 buah)","kalori":15,"catatan":"Rendah kalori dan kaya vitamin C, pilihan camilan yang sangat baik. 🍓"}`;

function bufferToGeminiPart(buffer, mimetype) {
  return { inlineData: { data: buffer.toString('base64'), mimeType: mimetype } };
}

function parseGeminiResponse(rawText) {
  try {
    const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
    return JSON.parse(cleaned);
  } catch {
    console.error('[gemini] Gagal parse JSON:', rawText);
    return null;
  }
}

async function analyzeFood(input) {
  try {
    let parts;

    if (input.type === 'text') {
      parts = [{ text: SYSTEM_PROMPT }, { text: `Analisis: "${input.text}"` }];
    } else if (input.type === 'image') {
      const imagePart = bufferToGeminiPart(input.buffer, input.mimetype);
      const captionText = input.caption
        ? `Analisis makanan di gambar ini. Keterangan pengguna: "${input.caption}"`
        : 'Analisis makanan yang ada di gambar ini.';
      parts = [{ text: SYSTEM_PROMPT }, imagePart, { text: captionText }];
    } else {
      return { error: 'Tipe input tidak valid.' };
    }

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), 30_000)
    );

    const geminiPromise = model.generateContent({
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 256 },
    });

    const result = await Promise.race([geminiPromise, timeoutPromise]);
    const rawText = result.response.text();
    console.log(`[gemini] Response: ${rawText.substring(0, 200)}`);

    const parsed = parseGeminiResponse(rawText);
    if (!parsed) return { error: 'Format respons AI tidak valid.' };
    if (parsed.error) return { error: parsed.error };
    if (!parsed.makanan || typeof parsed.kalori !== 'number') {
      return { error: 'Data nutrisi tidak lengkap dari AI.' };
    }

    parsed.kalori = Math.max(0, Math.round(parsed.kalori));
    parsed.catatan = parsed.catatan || '';
    return parsed;

  } catch (err) {
    console.error('[gemini] Error:', err.message);
    if (err.message.includes('timeout')) return { error: 'AI timeout, coba lagi.' };
    if (err.message.includes('SAFETY')) return { error: 'Konten tidak dapat diproses.' };
    if (err.message.includes('429')) return { error: 'Limit API tercapai, coba lagi nanti.' };
    return { error: 'Gagal menghubungi AI.' };
  }
}

module.exports = { analyzeFood };