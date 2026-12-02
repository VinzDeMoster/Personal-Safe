import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { supabaseConfig } from "./supabase-config.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc,
  collection, query, where, onSnapshot, runTransaction, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { hashPin, generateSaltB64 } from "./crypto-utils.js";
import { getPinLockStatus, recordPinAttempt, formatWait } from "./account-lock.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// Supabase Storage memakai token Firebase Auth yang sedang aktif.
const supabase = createClient(supabaseConfig.url, supabaseConfig.anonKey, {
  accessToken: async () => auth.currentUser ? await auth.currentUser.getIdToken() : null
});
const STORAGE_BUCKET = supabaseConfig.bucket;

const FOLDER_MAX_ATTEMPTS = 5;
const FOLDER_LOCK_DURATION_MS = 15 * 60 * 1000;
const IDLE_TIMEOUT_MS = 5 * 60 * 1000; // 5 menit tanpa aktivitas -> auto keluar

let currentUid = null;
let currentFolderId = null;
let currentFolderName = null;
let pendingFolder = null;      // { id, data } sedang menunggu password untuk dibuka
let pendingLockFolder = null;  // { id, data } sedang dikelola kuncinya
let folderList = [];           // isi terbaru dari listener realtime (hanya aktif di beranda)
let fileList = [];             // isi folder/akar saat ini dari Storage
let folderUnsub = null;
let idleTimer = null;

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
function showModal(id) { document.getElementById(id).classList.remove("hidden"); }
function closeModal(overlay) {
  if (overlay.dataset.blobUrl) {
    URL.revokeObjectURL(overlay.dataset.blobUrl);
    delete overlay.dataset.blobUrl;
  }
  overlay.classList.add("hidden");
}
function errSuffix(err) {
  return err && err.code ? ` (${err.code})` : (err && err.message ? ` (${err.message})` : "");
}
document.querySelectorAll(".modal-overlay").forEach(overlay => {
  overlay.addEventListener("click", e => { if (e.target === overlay) closeModal(overlay); });
});
document.querySelectorAll("[data-close-modal]").forEach(btn => {
  btn.addEventListener("click", () => closeModal(btn.closest(".modal-overlay")));
});

// ---- Gerbang masuk: sesi login, lalu kode aktivasi, lalu PIN ----
onAuthStateChanged(auth, user => {
  if (!user) {
    currentUid = null;
    stopFolderListener();
    stopIdleTimer();
    show(views.noSession);
    return;
  }
  currentUid = user.uid;
  if (sessionStorage.getItem("vaultUnlocked") === "1") {
    enterVault();
  } else {
    show(views.code);
  }
});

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
    show(views.pin);
  } catch (err) {
    const map = {
      "not-found": "Kode tidak valid.",
      "mismatch": "Kode tidak cocok dengan sesi ini.",
      "used": "Kode sudah pernah dipakai.",
      "expired": "Kode sudah kedaluwarsa. Login ulang untuk kode baru."
    };
    setMsg(msg, map[err.message] || ("Gagal memeriksa kode" + errSuffix(err) + "."), "error");
  }
});

document.getElementById("pin-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = document.getElementById("pin-msg");
  const pin = document.getElementById("pin-input").value;
  setMsg(msg, "Memeriksa PIN...", "");
  try {
    const lock = await getPinLockStatus(db, currentUid);
    if (lock.locked) {
      return setMsg(msg, `Terlalu banyak PIN salah. Coba lagi dalam ${formatWait(lock.until)}.`, "error");
    }
    const uDoc = await getDoc(doc(db, "users", currentUid));
    if (!uDoc.exists()) return setMsg(msg, "Data akun tidak ditemukan.", "error");
    const data = uDoc.data();
    const computedHash = await hashPin(pin, data.pinSalt);

    if (computedHash !== data.pinHash) {
      const result = await recordPinAttempt(db, currentUid, false);
      if (result.locked) {
        await signOut(auth);
        sessionStorage.clear();
        return location.reload();
      }
      return setMsg(msg, `PIN salah. Sisa percobaan: ${result.remaining}.`, "error");
    }
    await recordPinAttempt(db, currentUid, true);
    sessionStorage.setItem("vaultUnlocked", "1");
    enterVault();
  } catch (err) {
    setMsg(msg, "Gagal memeriksa PIN" + errSuffix(err) + ".", "error");
  }
});

function enterVault() {
  show(views.vault);
  currentFolderId = null;
  currentFolderName = null;
  renderBreadcrumb();
  startFolderListener();
  refreshFiles();
  startIdleTimer();
}

async function doLogout() {
  stopFolderListener();
  stopIdleTimer();
  try { await signOut(auth); } catch {}
  sessionStorage.clear();
  location.href = "index.html";
}
document.getElementById("logout-btn").addEventListener("click", doLogout);

// ---- Auto keluar kalau brankas tidak dipakai (tetap terbuka selama masih aktif) ----
function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(doLogout, IDLE_TIMEOUT_MS);
}
const idleEvents = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
function startIdleTimer() {
  idleEvents.forEach(evt => document.addEventListener(evt, resetIdleTimer));
  resetIdleTimer();
}
function stopIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  idleEvents.forEach(evt => document.removeEventListener(evt, resetIdleTimer));
}

// ---- Navigasi folder ----
function renderBreadcrumb() {
  const nav = document.getElementById("breadcrumb");
  nav.innerHTML = "";
  const rootBtn = document.createElement("button");
  rootBtn.type = "button";
  rootBtn.textContent = "Beranda";
  if (!currentFolderId) {
    rootBtn.classList.add("current");
  } else {
    rootBtn.addEventListener("click", goToRoot);
  }
  nav.appendChild(rootBtn);
  if (currentFolderId) {
    const sep = document.createElement("span");
    sep.className = "sep";
    sep.textContent = "/";
    nav.appendChild(sep);
    const cur = document.createElement("button");
    cur.type = "button";
    cur.className = "current";
    cur.textContent = currentFolderName;
    nav.appendChild(cur);
  }
  document.getElementById("back-btn").classList.toggle("hidden", !currentFolderId);
  document.getElementById("new-folder-btn").classList.toggle("hidden", !!currentFolderId);
}
function goToRoot() {
  currentFolderId = null;
  currentFolderName = null;
  renderBreadcrumb();
  startFolderListener();
  refreshFiles();
}
document.getElementById("back-btn").addEventListener("click", goToRoot);

async function openFolder(folderId, data) {
  const unlockedKey = "folderUnlocked:" + folderId;
  if (data.locked && sessionStorage.getItem(unlockedKey) !== "1") {
    pendingFolder = { id: folderId, data };
    document.getElementById("folder-password-label").textContent = `Masukkan password untuk folder "${data.name}".`;
    document.getElementById("folder-password-form").reset();
    setMsg(document.getElementById("folder-password-msg"), "", "");
    showModal("modal-folder-password");
    return;
  }
  enterFolder(folderId, data.name);
}
function enterFolder(id, name) {
  currentFolderId = id;
  currentFolderName = name;
  renderBreadcrumb();
  stopFolderListener(); // daftar folder cuma tampil di beranda
  fileList = [];
  renderGrid();
  refreshFiles();
}

document.getElementById("folder-password-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = document.getElementById("folder-password-msg");
  if (!pendingFolder) return;
  const { id, data } = pendingFolder;

  if (data.lockedUntil && data.lockedUntil > Date.now()) {
    return setMsg(msg, `Folder dikunci sementara. Coba lagi dalam ${formatWait(data.lockedUntil)}.`, "error");
  }
  try {
    const pass = document.getElementById("folder-password-input").value;
    const computed = await hashPin(pass, data.passwordSalt);
    const folderRef = doc(db, "folders", id);

    if (computed !== data.passwordHash) {
      const nextAttempts = (data.failedAttempts || 0) + 1;
      if (nextAttempts >= FOLDER_MAX_ATTEMPTS) {
        await updateDoc(folderRef, { failedAttempts: 0, lockedUntil: Date.now() + FOLDER_LOCK_DURATION_MS });
        return setMsg(msg, "Password salah berkali-kali. Folder dikunci sementara 15 menit.", "error");
      }
      await updateDoc(folderRef, { failedAttempts: nextAttempts });
      pendingFolder.data.failedAttempts = nextAttempts;
      return setMsg(msg, `Password salah. Sisa percobaan: ${FOLDER_MAX_ATTEMPTS - nextAttempts}.`, "error");
    }

    await updateDoc(folderRef, { failedAttempts: 0, lockedUntil: null });
    sessionStorage.setItem("folderUnlocked:" + id, "1");
    closeModal(document.getElementById("modal-folder-password"));
    enterFolder(id, data.name);
    pendingFolder = null;
  } catch (err) {
    setMsg(msg, "Gagal memeriksa password" + errSuffix(err) + ".", "error");
  }
});

// ---- Buat folder baru ----
document.getElementById("new-folder-btn").addEventListener("click", () => {
  document.getElementById("new-folder-form").reset();
  document.getElementById("new-folder-password-fields").classList.add("hidden");
  setMsg(document.getElementById("new-folder-msg"), "", "");
  showModal("modal-new-folder");
});
document.getElementById("new-folder-lock-toggle").addEventListener("change", e => {
  document.getElementById("new-folder-password-fields").classList.toggle("hidden", !e.target.checked);
});
document.getElementById("new-folder-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = document.getElementById("new-folder-msg");
  const name = document.getElementById("new-folder-name").value.trim();
  const lockOn = document.getElementById("new-folder-lock-toggle").checked;
  if (!name) return;

  let passwordHash = null, passwordSalt = null;
  if (lockOn) {
    const p1 = document.getElementById("new-folder-password").value;
    const p2 = document.getElementById("new-folder-password-confirm").value;
    if (p1.length < 4) return setMsg(msg, "Password folder minimal 4 karakter.", "error");
    if (p1 !== p2) return setMsg(msg, "Konfirmasi password tidak sama.", "error");
    passwordSalt = generateSaltB64();
    passwordHash = await hashPin(p1, passwordSalt);
  }
  try {
    const newRef = doc(collection(db, "folders"));
    await setDoc(newRef, {
      uid: currentUid, name, createdAt: serverTimestamp(),
      locked: lockOn, passwordHash, passwordSalt,
      failedAttempts: 0, lockedUntil: null
    });
    if (lockOn) sessionStorage.setItem("folderUnlocked:" + newRef.id, "1");
    closeModal(document.getElementById("modal-new-folder"));
    // Daftar folder akan otomatis ter-update lewat listener realtime di beranda.
  } catch (err) {
    setMsg(msg, "Gagal membuat folder" + errSuffix(err) + ". Kalau ini baru pertama kali muncul, cek apakah firestore.rules sudah di-publish ulang di Firebase Console.", "error");
  }
});

// ---- Kelola kunci folder (set / ganti / lepas) ----
function openLockManage(folderId, data) {
  pendingLockFolder = { id: folderId, data };
  document.getElementById("lock-manage-title").textContent = data.locked ? "Ganti atau lepas kunci folder" : "Kunci folder ini";
  document.getElementById("lock-remove-btn").classList.toggle("hidden", !data.locked);
  document.getElementById("lock-manage-form").reset();
  setMsg(document.getElementById("lock-manage-msg"), "", "");
  showModal("modal-lock-manage");
}
document.getElementById("lock-manage-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = document.getElementById("lock-manage-msg");
  const p1 = document.getElementById("lock-new-password").value;
  const p2 = document.getElementById("lock-new-password-confirm").value;
  if (p1.length < 4) return setMsg(msg, "Password minimal 4 karakter.", "error");
  if (p1 !== p2) return setMsg(msg, "Konfirmasi password tidak sama.", "error");
  try {
    const salt = generateSaltB64();
    const hash = await hashPin(p1, salt);
    await updateDoc(doc(db, "folders", pendingLockFolder.id), {
      locked: true, passwordHash: hash, passwordSalt: salt, failedAttempts: 0, lockedUntil: null
    });
    sessionStorage.setItem("folderUnlocked:" + pendingLockFolder.id, "1");
    closeModal(document.getElementById("modal-lock-manage"));
  } catch (err) {
    setMsg(msg, "Gagal menyimpan kunci" + errSuffix(err) + ".", "error");
  }
});
document.getElementById("lock-remove-btn").addEventListener("click", async () => {
  const msg = document.getElementById("lock-manage-msg");
  try {
    await updateDoc(doc(db, "folders", pendingLockFolder.id), {
      locked: false, passwordHash: null, passwordSalt: null, failedAttempts: 0, lockedUntil: null
    });
    sessionStorage.removeItem("folderUnlocked:" + pendingLockFolder.id);
    closeModal(document.getElementById("modal-lock-manage"));
  } catch (err) {
    setMsg(msg, "Gagal melepas kunci" + errSuffix(err) + ".", "error");
  }
});

async function deleteFolder(folderId, name) {
  if (!confirm(`Hapus folder "${name}" beserta semua isinya? Tindakan ini tidak bisa dibatalkan.`)) return;
  try {
    const folderPath = `vault/${currentUid}/${folderId}`;
    const { data: listing, error: listError } = await supabase.storage.from(STORAGE_BUCKET).list(folderPath, { limit: 1000 });
    if (listError) throw listError;
    const filePaths = (listing || []).filter(item => item.id).map(item => `${folderPath}/${item.name}`);
    if (filePaths.length) {
      const { error: removeError } = await supabase.storage.from(STORAGE_BUCKET).remove(filePaths);
      if (removeError) throw removeError;
    }
    await deleteDoc(doc(db, "folders", folderId));
    sessionStorage.removeItem("folderUnlocked:" + folderId);
    // Hilang dari beranda otomatis lewat listener realtime.
  } catch (err) {
    alert("Gagal menghapus folder" + errSuffix(err) + ".");
  }
}

// ---- Unggah file ----
document.getElementById("file-input").addEventListener("change", async e => {
  const msg = document.getElementById("upload-msg");
  const files = Array.from(e.target.files);
  let okCount = 0;
  for (const file of files) {
    setMsg(msg, `Mengunggah ${file.name}...`, "");
    try {
      const base = currentFolderId ? `vault/${currentUid}/${currentFolderId}` : `vault/${currentUid}`;
      const objectPath = `${base}/${Date.now()}_${file.name}`;
      const { error } = await supabase.storage.from(STORAGE_BUCKET).upload(objectPath, file, {
        upsert: false,
        contentType: file.type || "application/octet-stream"
      });
      if (error) throw error;
      okCount++;
    } catch (err) {
      setMsg(msg, `Gagal mengunggah ${file.name}${errSuffix(err)}.`, "error");
    }
  }
  if (okCount === files.length) setMsg(msg, "Selesai mengunggah.", "ok");
  e.target.value = "";
  await refreshFiles();
});

// ---- Daftar folder: realtime lewat onSnapshot, hanya aktif di beranda ----
function startFolderListener() {
  stopFolderListener();
  const q = query(collection(db, "folders"), where("uid", "==", currentUid));
  folderUnsub = onSnapshot(q, snap => {
    folderList = [];
    snap.forEach(d => folderList.push({ id: d.id, data: d.data() }));
    folderList.sort((a, b) => a.data.name.localeCompare(b.data.name, "id"));
    renderGrid();
  }, err => {
    const grid = document.getElementById("item-grid");
    grid.innerHTML = "";
    const p = document.createElement("p");
    p.className = "msg error";
    p.textContent = "Gagal memuat daftar folder" + errSuffix(err) + ".";
    grid.appendChild(p);
  });
}
function stopFolderListener() {
  if (folderUnsub) { folderUnsub(); folderUnsub = null; }
  folderList = [];
}

// ---- Daftar file: Storage tidak punya listener realtime, jadi diambil ulang
//      setiap kali ada perubahan (upload/hapus/pindah folder).
//      Supabase Storage mengembalikan daftar objek pada path tersebut. ----
async function refreshFiles() {
  try {
    const basePath = currentFolderId ? `vault/${currentUid}/${currentFolderId}` : `vault/${currentUid}`;
    const { data: listing, error } = await supabase.storage.from(STORAGE_BUCKET).list(basePath, {
      limit: 1000,
      sortBy: { column: "name", order: "asc" }
    });
    if (error) throw error;
    fileList = (listing || []).filter(item => item.id).map(item => ({
      name: item.name,
      fullPath: `${basePath}/${item.name}`
    }));
    renderGrid();
  } catch (err) {
    const grid = document.getElementById("item-grid");
    grid.innerHTML = "";
    const p = document.createElement("p");
    p.className = "msg error";
    p.textContent = "Gagal memuat isi brankas" + errSuffix(err) + ".";
    grid.appendChild(p);
  }
}

function renderGrid() {
  const grid = document.getElementById("item-grid");
  grid.innerHTML = "";
  const folders = currentFolderId ? [] : folderList;
  if (folders.length === 0 && fileList.length === 0) {
    const p = document.createElement("p");
    p.className = "empty-note";
    p.textContent = currentFolderId ? "Folder ini masih kosong." : "Belum ada folder atau file.";
    grid.appendChild(p);
    return;
  }
  folders.forEach(f => grid.appendChild(createFolderCard(f.id, f.data)));
  fileList.forEach(item => grid.appendChild(createFileCard(item)));
}

function createFolderCard(folderId, data) {
  const card = document.createElement("div");
  card.className = "item-card";

  const icon = document.createElement("div");
  icon.className = "item-icon";
  icon.textContent = "📁";
  card.appendChild(icon);

  const name = document.createElement("div");
  name.className = "item-name";
  name.textContent = data.name;
  card.appendChild(name);

  if (data.locked) {
    const badge = document.createElement("div");
    badge.className = "item-lock-badge";
    badge.textContent = "🔒";
    card.appendChild(badge);
  }

  const actions = document.createElement("div");
  actions.className = "item-actions";
  const unlockedNow = sessionStorage.getItem("folderUnlocked:" + folderId) === "1";
  if (!data.locked || unlockedNow) {
    const lockBtn = document.createElement("button");
    lockBtn.type = "button";
    lockBtn.textContent = data.locked ? "Kelola kunci" : "Kunci";
    lockBtn.addEventListener("click", ev => { ev.stopPropagation(); openLockManage(folderId, data); });
    actions.appendChild(lockBtn);
  }
  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "danger";
  delBtn.textContent = "Hapus";
  delBtn.addEventListener("click", ev => { ev.stopPropagation(); deleteFolder(folderId, data.name); });
  actions.appendChild(delBtn);
  card.appendChild(actions);

  card.addEventListener("click", () => openFolder(folderId, data));
  return card;
}

// Dibuat SINKRON dan tanpa getMetadata supaya daftar langsung tampil dari
// Hasil listing dipakai langsung agar daftar file cepat tampil.
// Detail file baru diambil saat file benar-benar dibuka/di-preview.
function createFileCard(itemRef) {
  const card = document.createElement("div");
  card.className = "item-card";
  const displayName = itemRef.name.replace(/^\d+_/, "");
  const kind = kindOf(displayName);
  const ext = (displayName.split(".").pop() || "").toUpperCase();

  const icon = document.createElement("div");
  icon.className = "item-icon";
  icon.textContent = iconFor(kind);
  card.appendChild(icon);

  const name = document.createElement("div");
  name.className = "item-name";
  name.textContent = displayName;
  card.appendChild(name);

  const metaEl = document.createElement("div");
  metaEl.className = "item-meta";
  metaEl.textContent = ext;
  card.appendChild(metaEl);

  const actions = document.createElement("div");
  actions.className = "item-actions";
  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "danger";
  delBtn.textContent = "Hapus";
  delBtn.addEventListener("click", async ev => {
    ev.stopPropagation();
    if (!confirm(`Hapus file "${displayName}"?`)) return;
    try {
      const { error } = await supabase.storage.from(STORAGE_BUCKET).remove([itemRef.fullPath]);
      if (error) throw error;
      await refreshFiles();
    } catch (err) { alert("Gagal menghapus file" + errSuffix(err) + "."); }
  });
  actions.appendChild(delBtn);
  card.appendChild(actions);

  card.addEventListener("click", () => openFilePreview(itemRef, displayName, kind));
  return card;
}

function kindOf(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (["png","jpg","jpeg","gif","webp","bmp","svg"].includes(ext)) return "image";
  if (["mp4","webm","mov","mkv","avi"].includes(ext)) return "video";
  return "file";
}
function iconFor(kind) {
  return kind === "image" ? "🖼️" : kind === "video" ? "🎬" : "📄";
}

// Pratinjau/unduh file TANPA membuat tautan publik: ambil byte-nya lewat
// SDK yang sudah lolos Security Rules, lalu tampilkan sebagai blob lokal.
// Ini satu-satunya tempat yang memanggil getMetadata/getBytes, jadi
// biayanya cuma ditanggung saat file benar-benar dibuka, bukan saat listing.
async function openFilePreview(itemRef, name, kind) {
  document.getElementById("preview-name").textContent = name;
  const body = document.getElementById("preview-body");
  body.innerHTML = "";
  const loading = document.createElement("div");
  loading.className = "generic-preview";
  loading.textContent = "Memuat...";
  body.appendChild(loading);
  showModal("modal-preview");

  try {
    const { data: blob, error } = await supabase.storage.from(STORAGE_BUCKET).download(itemRef.fullPath);
    if (error) throw error;
    const url = URL.createObjectURL(blob);
    const overlay = document.getElementById("modal-preview");
    overlay.dataset.blobUrl = url;
    body.innerHTML = "";

    if (kind === "image") {
      const img = document.createElement("img");
      img.src = url;
      img.alt = name;
      body.appendChild(img);
    } else if (kind === "video") {
      const video = document.createElement("video");
      video.src = url;
      video.controls = true;
      body.appendChild(video);
    } else {
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.className = "btn-primary";
      a.textContent = "Unduh file";
      const wrap = document.createElement("div");
      wrap.className = "generic-preview";
      wrap.appendChild(a);
      body.appendChild(wrap);
    }
  } catch (err) {
    body.innerHTML = "";
    const errEl = document.createElement("div");
    errEl.className = "generic-preview";
    errEl.textContent = "Gagal memuat file" + errSuffix(err) + ".";
    body.appendChild(errEl);
  }
}
