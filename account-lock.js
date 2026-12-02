// Pengaman brute-force di level akun untuk percobaan PIN.
// Dipakai bersama oleh auth.js (saat login) dan vault.js (saat buka brankas),
// jadi percobaan salah di satu halaman ikut terhitung di halaman lain.
import { doc, getDoc, updateDoc } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

const MAX_ATTEMPTS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000; // 15 menit

// Mengembalikan { locked: boolean, until: number|null }
export async function getPinLockStatus(db, uid) {
  const snap = await getDoc(doc(db, "users", uid));
  if (!snap.exists()) return { locked: false, until: null };
  const data = snap.data();
  const until = data.pinLockedUntil || null;
  return { locked: !!until && until > Date.now(), until };
}

// Catat hasil percobaan PIN. Reset counter kalau benar, naikkan &
// kunci sementara kalau salah berkali-kali.
export async function recordPinAttempt(db, uid, success) {
  if (success) {
    await updateDoc(doc(db, "users", uid), { failedPinAttempts: 0, pinLockedUntil: null });
    return { locked: false, remaining: MAX_ATTEMPTS };
  }
  const snap = await getDoc(doc(db, "users", uid));
  const current = (snap.exists() && snap.data().failedPinAttempts) || 0;
  const next = current + 1;
  if (next >= MAX_ATTEMPTS) {
    await updateDoc(doc(db, "users", uid), {
      failedPinAttempts: 0,
      pinLockedUntil: Date.now() + LOCK_DURATION_MS
    });
    return { locked: true, remaining: 0 };
  }
  await updateDoc(doc(db, "users", uid), { failedPinAttempts: next });
  return { locked: false, remaining: MAX_ATTEMPTS - next };
}

export function formatWait(untilMs) {
  const mins = Math.max(1, Math.ceil((untilMs - Date.now()) / 60000));
  return `${mins} menit`;
}
