// Fungsi bantu kriptografi yang dipakai bersama oleh auth.js dan vault.js.
// Semua proses ini berjalan di browser (Web Crypto API), tidak ada server.

export function bytesToBase64(bytes) {
  let bin = "";
  bytes.forEach(b => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function generateSaltB64() {
  return bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
}

// Hash PIN dengan PBKDF2 (150.000 iterasi, SHA-256) + salt acak.
// Ini bukan sekuat hashing di server (bcrypt/argon2 dengan pepper rahasia),
// tapi jauh lebih aman daripada menyimpan PIN apa adanya.
export async function hashPin(pin, saltB64) {
  const salt = base64ToBytes(saltB64);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 150000, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return bytesToBase64(new Uint8Array(bits));
}

// Kode aktivasi: 300 karakter acak kriptografis (huruf besar/kecil + angka),
// dibuat dengan rejection sampling supaya distribusinya benar-benar rata.
const CODE_CHARSET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export function generateActivationCode(length = 300) {
  const n = CODE_CHARSET.length;
  const maxValid = Math.floor(256 / n) * n;
  let out = "";
  const buf = new Uint8Array(1);
  while (out.length < length) {
    crypto.getRandomValues(buf);
    if (buf[0] < maxValid) out += CODE_CHARSET[buf[0] % n];
  }
  return out;
}

export function looksLikeEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}
