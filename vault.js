import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import {
  getFirestore, doc, getDoc, runTransaction
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import {
  getStorage, ref, uploadBytes, listAll, getDownloadURL, deleteObject, getMetadata
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-storage.js";
import { firebaseConfig } from "./firebase-config.js";
import { hashPin } from "./crypto-utils.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);

const MAX_PIN_ATTEMPTS = 5;
let pinAttempts = 0;
let currentUid = null;

const views = {
  noSession: document.getElementById("no-session"),
  code: document.getElementById("step-code"),
  pin: document.getElementById("step-pin"),
  vault: document.getElementById("step-vault"),
};
function show(view) {
  Object.values(views).forEach(v => v.classList.add("hidden"));
  view.classList.remove("hidden");
}
function setMsg(el, text, type) {
  el.textContent = text || "";
  el.className = "msg" + (type ? " " + type : "");
}

// Gerbang pertama: harus ada sesi login (dari index.html) di domain yang sama.
onAuthStateChanged(auth, user => {
  if (!user) {
    currentUid = null;
    show(views.noSession);
    return;
  }
  currentUid = user.uid;
  if (sessionStorage.getItem("vaultUnlocked") === "1") {
    show(views.vault);
    loadFiles();
  } else {
    show(views.code);
  }
});

// Gerbang kedua: kode aktivasi sekali pakai.
document.getElementById("code-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = document.getElementById("code-msg");
  const code = document.getElementById("code-input").value.trim();
  if (!code) return;
  setMsg(msg, "Memeriksa kode...", "");

  try {
    const codeRef = doc(db, "activationCodes", code);
    await runTransaction(db, async tx => {
      const snap = await tx.get(codeRef);
      if (!snap.exists()) throw new Error("not-found");
      const data = snap.data();
      if (data.uid !== currentUid) throw new Error("mismatch");
      if (data.used) throw new Error("used");
      if (Date.now() > data.expiresAt) throw new Error("expired");
      tx.update(codeRef, { used: true, claimedAt: Date.now() });
    });
    pinAttempts = 0;
    show(views.pin);
  } catch (err) {
    const map = {
      "not-found": "Kode tidak valid.",
      "mismatch": "Kode tidak cocok dengan sesi ini.",
      "used": "Kode sudah pernah dipakai.",
      "expired": "Kode sudah kedaluwarsa. Login ulang untuk kode baru."
    };
    setMsg(msg, map[err.message] || "Gagal memeriksa kode.", "error");
  }
});

// Gerbang ketiga: PIN, dibatasi 5x percobaan.
document.getElementById("pin-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = document.getElementById("pin-msg");
  const pin = document.getElementById("pin-input").value;
  setMsg(msg, "Memeriksa PIN...", "");

  try {
    const uDoc = await getDoc(doc(db, "users", currentUid));
    if (!uDoc.exists()) return setMsg(msg, "Data akun tidak ditemukan.", "error");
    const data = uDoc.data();
    const computedHash = await hashPin(pin, data.pinSalt);

    if (computedHash !== data.pinHash) {
      pinAttempts++;
      if (pinAttempts >= MAX_PIN_ATTEMPTS) {
        await signOut(auth);
        sessionStorage.clear();
        return location.reload();
      }
      return setMsg(msg, `PIN salah. Sisa percobaan: ${MAX_PIN_ATTEMPTS - pinAttempts}.`, "error");
    }

    sessionStorage.setItem("vaultUnlocked", "1");
    show(views.vault);
    loadFiles();
  } catch {
    setMsg(msg, "Gagal memeriksa PIN.", "error");
  }
});

// Keluar: logout penuh + kembali ke halaman login. Tidak auto-masuk lagi.
document.getElementById("logout-btn").addEventListener("click", async () => {
  await signOut(auth);
  sessionStorage.clear();
  location.href = "index.html";
});

// Unggah file
document.getElementById("file-input").addEventListener("change", async e => {
  const msg = document.getElementById("upload-msg");
  const files = Array.from(e.target.files);
  for (const file of files) {
    setMsg(msg, `Mengunggah ${file.name}...`, "");
    try {
      const path = `vault/${currentUid}/${Date.now()}_${file.name}`;
      await uploadBytes(ref(storage, path), file);
    } catch {
      setMsg(msg, `Gagal mengunggah ${file.name}.`, "error");
    }
  }
  setMsg(msg, "Selesai mengunggah.", "ok");
  e.target.value = "";
  loadFiles();
});

async function loadFiles() {
  const grid = document.getElementById("file-grid");
  grid.innerHTML = "Memuat...";
  try {
    const listing = await listAll(ref(storage, `vault/${currentUid}`));
    if (listing.items.length === 0) {
      grid.innerHTML = '<p class="sub">Belum ada file.</p>';
      return;
    }
    grid.innerHTML = "";
    for (const item of listing.items) {
      const [url, meta] = await Promise.all([getDownloadURL(item), getMetadata(item)]);
      const el = document.createElement("div");
      el.className = "file-item";
      el.innerHTML = `
        <div class="name">${meta.name}</div>
        <div class="actions">
          <a href="${url}" target="_blank" rel="noopener">Buka</a>
          <button type="button" data-path="${item.fullPath}">Hapus</button>
        </div>`;
      el.querySelector("button").addEventListener("click", async ev => {
        await deleteObject(ref(storage, ev.target.dataset.path));
        loadFiles();
      });
      grid.appendChild(el);
    }
  } catch {
    grid.innerHTML = '<p class="msg error">Gagal memuat file.</p>';
  }
}
