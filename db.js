/**
 * db.js — Modul Database (Firebase Firestore)
 */

const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');

const serviceAccount = require(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccountKey.json');
initializeApp({ credential: cert(serviceAccount) });

const db = getFirestore();
const usersCol = db.collection('users');
const logsCol  = db.collection('calorie_logs');
const DEFAULT_QUOTA = 30;

async function getOrCreateUser(phone) {
  const docRef = usersCol.doc(phone);
  const snapshot = await docRef.get();
  if (snapshot.exists) return { phone_number: phone, ...snapshot.data() };
  const newUser = {
    phone_number: phone,
    subscription_status: 'FREE',
    free_quota: DEFAULT_QUOTA,
    created_at: Timestamp.now(),
  };
  await docRef.set(newUser);
  console.log(`[DB] User baru: ${phone}`);
  return newUser;
}

async function decrementQuota(phone) {
  await usersCol.doc(phone).update({ free_quota: FieldValue.increment(-1) });
}

async function incrementQuota(phone) {
  await usersCol.doc(phone).update({ free_quota: FieldValue.increment(1) });
}

async function insertCalorieLog(phone, foodName, calories) {
  const ref = await logsCol.add({
    phone_number: phone,
    food_name: foodName,
    calories: Number(calories),
    created_at: Timestamp.now(),
  });
  console.log(`[DB] Log: ${phone} → ${foodName} (${calories} kcal)`);
  return ref.id;
}

/**
 * Hapus log terakhir user. Return data yang dihapus atau null jika tidak ada.
 */
async function deleteLastLog(phone) {
  const snapshot = await logsCol
    .where('phone_number', '==', phone)
    .orderBy('created_at', 'desc')
    .limit(1)
    .get();

  if (snapshot.empty) return null;

  const doc = snapshot.docs[0];
  const data = doc.data();
  await doc.ref.delete();
  console.log(`[DB] Hapus log: ${phone} → ${data.food_name}`);
  return { food_name: data.food_name, calories: data.calories };
}

async function getDailyTotal(phone) {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const snapshot = await logsCol
    .where('phone_number', '==', phone)
    .where('created_at', '>=', Timestamp.fromDate(startOfDay))
    .get();
  return snapshot.docs.reduce((sum, doc) => sum + (doc.data().calories || 0), 0);
}

async function getLogsForRange(phone, startDate, endDate) {
  const snapshot = await logsCol
    .where('phone_number', '==', phone)
    .where('created_at', '>=', Timestamp.fromDate(startDate))
    .where('created_at', '<=', Timestamp.fromDate(endDate))
    .orderBy('created_at', 'asc')
    .get();
  return snapshot.docs.map(doc => {
    const d = doc.data();
    return { food_name: d.food_name, calories: d.calories, created_at: d.created_at.toDate() };
  });
}

async function upgradeUser(phone) {
  await usersCol.doc(phone).update({ subscription_status: 'PREMIUM' });
}

module.exports = {
  getOrCreateUser, decrementQuota, incrementQuota,
  insertCalorieLog, deleteLastLog, getDailyTotal,
  getLogsForRange, upgradeUser,
};