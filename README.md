# JB Guard — starter project

Project awal bot WhatsApp berbasis Node.js + Baileys dan dashboard web hitam-hijau.

## Penting sebelum dipakai
- Ini starter yang perlu diuji pada akun WhatsApp khusus. Baileys adalah integrasi WhatsApp Web tidak resmi, bukan WhatsApp Business Platform resmi; perubahan protokol dapat memutus koneksi dan penggunaan dapat berisiko pada akun.
- Jangan pernah membagikan kode pairing, kredensial sesi, atau password dashboard.
- Fitur anti-link/anti-spam di versi awal hanya memberi peringatan; belum menghapus pesan atau mengeluarkan anggota. Bot tidak boleh mengklaim dapat melakukan moderasi penuh tanpa hak admin grup dan implementasi tambahan.
- Welcome, penyimpanan pengaturan grup permanen, autentikasi admin yang lebih kuat, dan database masih perlu dikembangkan.

## Deploy ke Railway
1. Upload folder project ini ke repository GitHub pribadi.
2. Railway → New Project → Deploy from GitHub Repo → pilih repository.
3. Di Variables, tambahkan `ADMIN_PASSWORD` dengan password acak yang kuat.
4. Tambahkan Volume pada service dan atur Mount Path menjadi `/app/data`.
5. Pastikan service menjalankan `npm start` (Railway biasanya mendeteksi package.json otomatis).
6. Generate domain publik, buka URL tersebut, masukkan password dashboard.
7. Untuk pairing, masukkan nomor format internasional angka saja, contoh `62812xxxxxxx`.
8. Masukkan kode yang tampil di WhatsApp: Setelan → Perangkat tertaut → Tautkan perangkat → Tautkan dengan nomor telepon.

## ON/OFF
- MATIKAN BOT menutup koneksi aktif tanpa menghapus file sesi.
- NYALAKAN BOT mencoba memakai sesi tersimpan untuk menyambung kembali.
- Volume `/app/data` diperlukan agar sesi bertahan melewati redeploy/restart.

## Local run
Node.js 20+:
```bash
npm install
ADMIN_PASSWORD='ganti-password-panjang' npm start
```
Buka http://localhost:3000
