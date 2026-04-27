/**
 * firebase-schema.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Ini adalah referensi skema Firebase Firestore yang menggantikan file .sql
 * tradisional. Firestore adalah NoSQL, jadi tidak ada DDL seperti SQL.
 *
 * Jalankan file ini SATU KALI untuk membuat dokumen contoh / seed awal:
 *   node firebase-schema.js
 *
 * Struktur Koleksi:
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * KOLEKSI: users
 * Setara dengan tabel SQL:
 *   CREATE TABLE users (
 *     phone_number      VARCHAR(20) PRIMARY KEY,
 *     subscription_status ENUM('FREE','PREMIUM') DEFAULT 'FREE',
 *     free_quota        INT DEFAULT 30,
 *     created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP
 *   );
 *
 * Dokumen: users/{phone_number}
 * {
 *   "phone_number":        "6281234567890",
 *   "subscription_status": "FREE",         // atau "PREMIUM"
 *   "free_quota":          30,
 *   "created_at":          Timestamp
 * }
 *
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * KOLEKSI: calorie_logs
 * Setara dengan tabel SQL:
 *   CREATE TABLE calorie_logs (
 *     id           VARCHAR(20) PRIMARY KEY,   -- Auto-generated Firestore doc ID
 *     phone_number VARCHAR(20) NOT NULL,
 *     food_name    VARCHAR(255) NOT NULL,
 *     calories     INT NOT NULL,
 *     created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 *     FOREIGN KEY (phone_number) REFERENCES users(phone_number)
 *   );
 *
 * Dokumen: calorie_logs/{auto_id}
 * {
 *   "phone_number": "6281234567890",
 *   "food_name":    "Nasi Padang",
 *   "calories":     650,
 *   "created_at":   Timestamp
 * }
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * FIRESTORE INDEXES YANG DIBUTUHKAN (Composite Index)
 * ─────────────────────────────────────────────────────────────────────────────
 * Untuk query getDailyTotal() yang memfilter berdasarkan phone_number DAN
 * created_at secara bersamaan, Firestore membutuhkan composite index.
 *
 * Buat di: Firebase Console → Firestore → Indexes → Add Index
 *
 * Koleksi: calorie_logs
 * Field 1: phone_number  (Ascending)
 * Field 2: created_at    (Ascending)
 *
 * ATAU jalankan perintah Firebase CLI:
 *   firebase deploy --only firestore:indexes
 *
 * Dengan file firestore.indexes.json:
 * {
 *   "indexes": [{
 *     "collectionGroup": "calorie_logs",
 *     "queryScope": "COLLECTION",
 *     "fields": [
 *       { "fieldPath": "phone_number", "order": "ASCENDING" },
 *       { "fieldPath": "created_at",   "order": "ASCENDING" }
 *     ]
 *   }]
 * }
 */

require('dotenv').config();
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');

const serviceAccount = require(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccountKey.json');
initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

async function seedDatabase() {
  console.log('🔥 Seeding Firebase Firestore...\n');

  // ── Buat contoh user FREE ─────────────────────────────────────────────────
  const testPhone = '6281234567890';
  await db.collection('users').doc(testPhone).set({
    phone_number: testPhone,
    subscription_status: 'FREE',
    free_quota: 30,
    created_at: Timestamp.now(),
  });
  console.log(`✅ User contoh dibuat: ${testPhone}`);

  // ── Buat contoh log kalori ────────────────────────────────────────────────
  await db.collection('calorie_logs').add({
    phone_number: testPhone,
    food_name: 'Nasi Goreng',
    calories: 550,
    created_at: Timestamp.now(),
  });
  console.log('✅ Log kalori contoh dibuat: Nasi Goreng (550 kcal)');

  console.log('\n🎉 Seeding selesai! Database siap digunakan.');
  process.exit(0);
}

seedDatabase().catch(err => {
  console.error('❌ Gagal seeding:', err);
  process.exit(1);
});
