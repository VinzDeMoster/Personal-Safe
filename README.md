# Brankas Pribadi — Firebase + Supabase Storage

Dua halaman, satu situs:
- `index.html` — login & daftar akun, menghasilkan kode aktivasi sekali pakai.
- `vault.html` — masukkan kode aktivasi + PIN, lalu simpan folder, foto, video, dan file.
- `account-lock.js` — modul bersama untuk kunci percobaan PIN di level akun (dipakai `auth.js` dan `vault.js`).

**Penyimpanan file menggunakan Supabase Storage (paket Free), sedangkan Firebase tetap dipakai untuk Authentication dan Firestore.** `storage.rules` lama tidak lagi dipakai. Jangan hapus konfigurasi Firebase karena login dan data folder masih bergantung padanya.

Semua file sengaja dibuat flat (tanpa subfolder) supaya langsung bisa di-push ke GitHub dan di-hosting lewat GitHub Pages.

**Penting:** `index.html` dan `vault.html` harus berada di domain yang sama (satu repo/satu situs GitHub Pages). Sesi login disimpan browser per-domain, jadi kalau dipisah ke dua repo/domain berbeda, `vault.html` tidak akan mengenali sesi dari `index.html` — fitur "login sekali, dapat kode, buka brankas" tidak akan jalan. Kalau kamu memang butuh dua domain yang benar-benar terpisah, itu bisa dibuat, tapi perlu tambahan Cloud Function untuk mengoper sesi dengan aman — bilang saja kalau mau versi itu.

## Kalau folder/file yang kamu buat tidak muncul
Penyebab paling umum: **Security Rules yang baru belum di-publish** di Firebase Console. Firestore dan Storage itu "tolak semua secara default" — begitu ada koleksi/path baru (seperti folder) yang belum ada aturan izinnya di versi yang sedang live, penulisannya ditolak walau kodenya benar.

Sekarang pesan error di halaman akan menampilkan kode errornya, misal "Gagal membuat folder (permission-denied)." — kalau kamu lihat `permission-denied`, itu tandanya rules belum di-publish ulang. Perbaikannya ada di langkah 3 di bawah.

## 1. Siapkan project Firebase
1. Buat project di Firebase Console.
2. Authentication → Sign-in method → aktifkan Email/Password.
3. Firestore Database → buat database (mode production).
4. Project settings → General → Your apps → tambah Web app → salin config ke `firebase-config.js`.
5. Publish isi `firestore.rules` ke Firestore → Rules.

## 2. Siapkan Supabase Storage gratis
1. Buat project di Supabase dengan paket **Free**.
2. Buka **Authentication → Third-Party Auth → Add provider → Firebase** lalu masukkan Firebase Project ID: `privateweb-721db`. Simpan integrasinya. Ini membuat Supabase menerima token login Firebase tanpa memindahkan sistem akun.
3. Buka **Storage** lalu buat bucket bernama `brankas`. Pastikan bucket **Private** (jangan public).
4. Buka **Project Settings → API**. Salin Project URL dan publishable/anon key ke `supabase-config.js`:
   - `url`: Project URL
   - `anonKey`: publishable key (atau anon key lama)
   - `bucket`: tetap `brankas`
5. Buka **SQL Editor**, tempel seluruh isi `supabase-storage-policies.sql`, lalu jalankan. Policy ini membatasi daftar, unggah, dan hapus file ke UID pemilik dari token Firebase.
6. Paket Free Supabase saat ini mencakup 1 GB file storage, 5 GB egress, dan batas ukuran unggahan 50 MB per file. Proyek Free dapat dijeda setelah 1 minggu tidak aktif. Periksa halaman harga Supabase untuk kuota terbaru sebelum menyimpan file penting.

## 3. Konfigurasi dan keamanan
- `firebase-config.js` tetap digunakan untuk login dan Firestore.
- `supabase-config.js` hanya untuk Storage. Jangan pernah memasukkan `service_role` key ke website; gunakan publishable/anon key saja.
- `firestore.rules` tetap harus dipublikasikan di Firebase.
- `storage.rules` Firebase sudah tidak digunakan setelah migrasi ini.
- Bucket Supabase wajib Private dan policy SQL wajib dijalankan. Jangan membuat bucket public atau menghapus policy.

## 4. Push ke GitHub & aktifkan Pages
1. Buat repo baru, push semua file ini apa adanya (tanpa folder tambahan) ke branch utama.
2. Settings → Pages → Source: pilih branch tersebut, folder `/ (root)`.
3. Tunggu beberapa menit, situs aktif di `https://<username>.github.io/<nama-repo>/`.

## Fitur brankas (vault.html)
- **Tampilan file manager** — toolbar (Folder baru / Unggah file) dan daftar isi rata atas dan penuh lebar layar, bukan kartu kecil yang mengambang di tengah.
- **Folder, realtime** — buat folder di beranda, klik untuk masuk, unggah foto/video/file ke dalamnya, lalu kembali ke beranda dan foldernya tetap ada beserta isinya. Daftar folder di beranda memakai listener realtime (Firestore `onSnapshot`), jadi begitu folder dibuat/dihapus, tampilannya langsung berubah tanpa perlu refresh manual.
- **Lebih cepat** — daftar file sekarang dibangun langsung dari hasil satu panggilan `listAll()` tanpa menunggu info detail tiap file satu per satu, jadi tulisan "Memuat..." seharusnya hilang nyaris seketika. Detail file baru diambil saat filenya benar-benar dibuka.
- **Kunci folder** — setiap folder bisa dikunci dengan password sendiri (terpisah dari PIN akun), bisa langsung diisi saat membuat folder atau belakangan. Folder terkunci minta password lagi tiap kali dibuka dalam sesi baru. Password bisa diganti atau dilepas lewat tombol "Kelola kunci" (hanya muncul setelah folder dalam keadaan terbuka).
- **Lihat foto/video langsung** — klik file untuk pratinjau di dalam halaman (gambar dan video tampil langsung, file lain diunduh).
- **Hapus** — folder maupun file bisa dihapus kapan saja oleh pemiliknya; menghapus folder juga menghapus semua isi di dalamnya. Selain itu, penyimpanan bersifat permanen: file/folder tidak pernah otomatis terhapus, dan isinya sama persis setiap kali kamu login lagi (walau kode aktivasinya selalu baru) karena semuanya terikat ke akun/uid-mu, bukan ke kode aktivasinya.
- **Auto keluar kalau idle** — kalau brankas dibiarkan tanpa ada interaksi (sentuh/klik/ketik/scroll) selama 5 menit, sistem otomatis logout dan kembali ke `index.html`. Selama kamu masih aktif memakainya, sesi tidak akan terputus sendiri.

## Alur pemakaian
1. Buka `index.html` → tab **Daftar** → isi username, email, password, PIN 6 digit.
2. Tab **Masuk** → username/email + password + PIN → muncul kode aktivasi (300 karakter, berlaku 3 menit, sekali pakai).
3. Klik "Buka penyimpanan" atau buka `vault.html` → tempel kode → **Lanjut**.
4. Masukkan PIN lagi → masuk ke brankas, bisa unggah/lihat/hapus file.
5. Tombol **Keluar** akan logout penuh dan kembali ke `index.html`. Untuk masuk lagi, harus login dari awal untuk dapat kode baru.

## Lapisan keamanan yang dipasang
- Password & sesi login ditangani Firebase Authentication. Token Firebase juga dipakai untuk mengotorisasi akses Supabase Storage.
- PIN dan password folder tidak pernah disimpan mentah — dihash dengan PBKDF2 (150.000 iterasi) + salt acak, langsung di browser.
- Kode aktivasi: 300 karakter acak kriptografis, kedaluwarsa 3 menit, ditandai "used" lewat transaction supaya tidak bisa dipakai dua kali.
- **Kunci percobaan di level akun**: PIN salah 5x (baik saat login di `index.html` maupun saat membuka brankas di `vault.html`) akan mengunci akun selama 15 menit. Statusnya disimpan di Firestore (`users/{uid}`), jadi berlaku lintas halaman dan lintas sesi, bukan cuma di satu tab.
- **Kunci percobaan per folder**: password folder salah 5x akan mengunci folder itu selama 15 menit, terpisah dari kunci akun.
- **Tidak ada tautan unduh publik**: pratinjau/unduh file mengambil data lewat pemanggilan SDK yang diperiksa Security Rules (`getBytes`), lalu ditampilkan sebagai blob sementara di browser — bukan `getDownloadURL` yang menghasilkan tautan bertoken yang bisa dipakai siapa pun tanpa login ulang kalau bocor.
- Nama file dirender lewat `textContent`/DOM API, bukan `innerHTML`, supaya nama file yang aneh-aneh tidak bisa menyuntikkan script (anti-XSS).
- Batas unggahan mengikuti paket Supabase Free (maksimal 50 MB per file).
- Firestore & Storage Security Rules membatasi setiap akun hanya bisa membaca/menulis datanya (dan folder/filenya) sendiri.

## Catatan jujur soal keamanan
Ini aplikasi tanpa server sendiri (murni client + Firebase). Tidak ada sistem yang benar-benar "tidak bisa dibobol", apalagi tanpa backend sendiri untuk memantau dan membatasi percobaan akses. Lapisan di atas membuatnya cukup kuat untuk pemakaian pribadi, tapi kalau mau lebih kuat lagi, pertimbangkan:
- **Firebase App Check** — mencegah panggilan API dari luar aplikasi aslimu.
- **Cloud Functions** — untuk validasi tambahan yang tidak bisa diintip/diubah dari browser.
- **2FA email/SMS** tambahan sebelum kode aktivasi diterbitkan.
- Audit Security Rules secara berkala, terutama setelah menambah fitur baru.


## Catatan paket gratis
Supabase Free bukan penyimpanan tanpa batas: kuotanya 1 GB dan batas unggahan 50 MB per file. Jika kuota penuh, unggahan baru bisa gagal sampai ruang dikosongkan atau kuota berubah. Simpan salinan file penting di perangkat lain; layanan cloud gratis tidak menggantikan backup.
