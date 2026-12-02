# Brankas Pribadi — Firebase Vault App

Dua halaman, satu situs:
- `index.html` — login & daftar akun, menghasilkan kode aktivasi sekali pakai.
- `vault.html` — masukkan kode aktivasi + PIN, lalu simpan foto/video/file.

Semua file sengaja dibuat flat (tanpa subfolder) supaya langsung bisa di-push ke GitHub dan di-hosting lewat GitHub Pages.

**Penting:** `index.html` dan `vault.html` harus berada di domain yang sama (satu repo/satu situs GitHub Pages). Sesi login disimpan browser per-domain, jadi kalau dipisah ke dua repo/domain berbeda, `vault.html` tidak akan mengenali sesi dari `index.html` — fitur "login sekali, dapat kode, buka brankas" tidak akan jalan. Kalau kamu memang butuh dua domain yang benar-benar terpisah, itu bisa dibuat, tapi perlu tambahan Cloud Function untuk mengoper sesi dengan aman — bilang saja kalau mau versi itu.

## 1. Siapkan project Firebase
1. Buat project baru di https://console.firebase.google.com
2. **Authentication** → Sign-in method → aktifkan **Email/Password**.
3. **Firestore Database** → buat database (mode production).
4. **Storage** → aktifkan.
5. **Project settings** → General → Your apps → tambah Web app → salin config-nya.

## 2. Isi konfigurasi
Buka `firebase-config.js`, ganti semua nilai `ISI_...` dengan config dari project Firebase kamu.

## 3. Pasang Security Rules (wajib — ini lapisan proteksi sesungguhnya)
- Firestore → Rules → tempel isi `firestore.rules` → Publish.
- Storage → Rules → tempel isi `storage.rules` → Publish.

Validasi di JavaScript (`auth.js`/`vault.js`) hanya untuk pengalaman pengguna. Yang benar-benar mencegah orang lain membaca data akun lain adalah rules ini.

## 4. Push ke GitHub & aktifkan Pages
1. Buat repo baru, push semua file ini apa adanya (tanpa folder tambahan) ke branch utama.
2. Settings → Pages → Source: pilih branch tersebut, folder `/ (root)`.
3. Tunggu beberapa menit, situs aktif di `https://<username>.github.io/<nama-repo>/`.

## Alur pemakaian
1. Buka `index.html` → tab **Daftar** → isi username, email, password, PIN 6 digit.
2. Tab **Masuk** → username/email + password + PIN → muncul kode aktivasi (300 karakter, berlaku 3 menit, sekali pakai).
3. Klik "Buka penyimpanan" atau buka `vault.html` → tempel kode → **Lanjut**.
4. Masukkan PIN lagi → masuk ke brankas, bisa unggah/lihat/hapus file.
5. Tombol **Keluar** akan logout penuh dan kembali ke `index.html`. Untuk masuk lagi, harus login dari awal untuk dapat kode baru.

## Lapisan keamanan yang dipasang
- Password & sesi login ditangani Firebase Authentication.
- PIN tidak pernah disimpan mentah — dihash dengan PBKDF2 (150.000 iterasi) + salt acak, langsung di browser.
- Kode aktivasi: 300 karakter acak kriptografis, kedaluwarsa 3 menit, ditandai "used" lewat transaction supaya tidak bisa dipakai dua kali.
- Percobaan PIN di `vault.html` dibatasi 5x sebelum sesi dipaksa logout.
- Firestore & Storage Security Rules membatasi setiap akun hanya bisa membaca/menulis datanya sendiri.

## Catatan jujur soal keamanan
Ini aplikasi tanpa server sendiri (murni client + Firebase). Tidak ada sistem yang benar-benar "tidak bisa dibobol", apalagi tanpa backend sendiri untuk memantau dan membatasi percobaan akses. Lapisan di atas membuatnya cukup kuat untuk pemakaian pribadi, tapi kalau mau lebih kuat lagi, pertimbangkan:
- **Firebase App Check** — mencegah panggilan API dari luar aplikasi aslimu.
- **Cloud Functions** — untuk validasi tambahan yang tidak bisa diintip/diubah dari browser.
- **2FA email/SMS** tambahan sebelum kode aktivasi diterbitkan.
- Audit Security Rules secara berkala, terutama setelah menambah fitur baru.
