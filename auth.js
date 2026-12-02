import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { generateSaltB64, hashPin, generateActivationCode, looksLikeEmail } from "./crypto-utils.js";
import { getPinLockStatus, recordPinAttempt, formatWait } from "./account-lock.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const ACTIVATION_CODE_LENGTH = 300;
const ACTIVATION_CODE_TTL_MS = 3 * 60 * 1000; // 3 menit

// ---- Tab switching (Masuk / Daftar) ----
document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById(tab.dataset.tab + "-form").classList.add("active");
  });
});

function setMsg(el, text, type) {
  el.textContent = text || "";
  el.className = "msg" + (type ? " " + type : "");
}

// ---- Daftar akun ----
document.getElementById("signup-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = document.getElementById("signup-msg");
  setMsg(msg, "Memproses...", "");

  const username = document.getElementById("signup-username").value.trim();
  const usernameLower = username.toLowerCase();
  const email = document.getElementById("signup-email").value.trim();
  const password = document.getElementById("signup-password").value;
  const pin = document.getElementById("signup-pin").value;

  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
    return setMsg(msg, "Username 3-20 karakter: huruf, angka, atau underscore.", "error");
  }
  if (!/^\d{6}$/.test(pin)) {
    return setMsg(msg, "PIN harus 6 digit angka.", "error");
  }

  try {
    const usernameDoc = await getDoc(doc(db, "usernames", usernameLower));
    if (usernameDoc.exists()) {
      return setMsg(msg, "Username sudah dipakai.", "error");
    }

    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const salt = generateSaltB64();
    const pinHash = await hashPin(pin, salt);

    await setDoc(doc(db, "users", cred.user.uid), {
      username, email, pinSalt: salt, pinHash, createdAt: serverTimestamp()
    });
    await setDoc(doc(db, "usernames", usernameLower), { email });

    await signOut(auth);
    setMsg(msg, "Akun dibuat. Silakan masuk.", "ok");
    document.querySelector('.tab[data-tab="login"]').click();
    e.target.reset();
  } catch (err) {
    setMsg(msg, translateError(err), "error");
  }
});

// ---- Masuk + buat kode aktivasi ----
document.getElementById("login-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = document.getElementById("login-msg");
  setMsg(msg, "Memproses...", "");

  const idInput = document.getElementById("login-id").value.trim();
  const password = document.getElementById("login-password").value;
  const pin = document.getElementById("login-pin").value;

  try {
    let email = idInput;
    if (!looksLikeEmail(idInput)) {
      const uDoc = await getDoc(doc(db, "usernames", idInput.toLowerCase()));
      if (!uDoc.exists()) return setMsg(msg, "Username/email atau password salah.", "error");
      email = uDoc.data().email;
    }

    const cred = await signInWithEmailAndPassword(auth, email, password);
    const uDoc = await getDoc(doc(db, "users", cred.user.uid));
    if (!uDoc.exists()) {
      await signOut(auth);
      return setMsg(msg, "Data akun tidak ditemukan.", "error");
    }

    const data = uDoc.data();

    const lock = await getPinLockStatus(db, cred.user.uid);
    if (lock.locked) {
      await signOut(auth);
      return setMsg(msg, `Terlalu banyak PIN salah. Coba lagi dalam ${formatWait(lock.until)}.`, "error");
    }

    const computedHash = await hashPin(pin, data.pinSalt);
    if (computedHash !== data.pinHash) {
      const result = await recordPinAttempt(db, cred.user.uid, false);
      await signOut(auth);
      if (result.locked) {
        return setMsg(msg, "PIN salah berkali-kali. Akun dikunci sementara 15 menit.", "error");
      }
      return setMsg(msg, `PIN salah. Sisa percobaan: ${result.remaining}.`, "error");
    }
    await recordPinAttempt(db, cred.user.uid, true);

    const code = generateActivationCode(ACTIVATION_CODE_LENGTH);
    await setDoc(doc(db, "activationCodes", code), {
      uid: cred.user.uid,
      createdAt: serverTimestamp(),
      expiresAt: Date.now() + ACTIVATION_CODE_TTL_MS,
      used: false
    });

    setMsg(msg, "Berhasil masuk.", "ok");
    document.getElementById("code-output").value = code;
    document.getElementById("code-box").classList.remove("hidden");
  } catch (err) {
    setMsg(msg, translateError(err), "error");
  }
});

document.getElementById("copy-code").addEventListener("click", async () => {
  const el = document.getElementById("code-output");
  el.select();
  try { await navigator.clipboard.writeText(el.value); } catch { document.execCommand("copy"); }
});

function translateError(err) {
  const code = err && err.code;
  const map = {
    "auth/email-already-in-use": "Email sudah terdaftar.",
    "auth/invalid-email": "Format email tidak valid.",
    "auth/weak-password": "Password minimal 6 karakter.",
    "auth/invalid-credential": "Username/email atau password salah.",
    "auth/wrong-password": "Username/email atau password salah.",
    "auth/user-not-found": "Username/email atau password salah.",
    "auth/too-many-requests": "Terlalu banyak percobaan. Coba lagi nanti."
  };
  return map[code] || (code ? `Terjadi kesalahan (${code}).` : "Terjadi kesalahan. Coba lagi.");
}
