# Catatan & Panduan Porting ke Web-Based Online Multiplayer

Arsitektur proyek ini **sudah didesain sejak awal agar mudah di-port ke online multiplayer** tanpa perlu menulis ulang game engine. Berikut hal-hal penting yang perlu diperhatikan saat naik dari testing lokal (Wi-Fi/LAN) ke produksi online:

## 1. Privasi Data & Anti-Cheat (Sudah Siap di `engine.ts`)
- **Jangan pernah percaya client.** Semua validasi (jumlah koin, legalitas Akuisisi, batas Rumor, urutan kartu ekonomi) dijalankan di `src/server/engine.ts`.
- Fungsi `getPublicGameStateForPlayer(state, viewerId)` memastikan:
  - Koin pemain lain dikirim sebagai `null` (bukan disembunyikan pakai CSS!).
  - Isi `economyDeck`, `marketDeck`, tawaran bidding pemain lain sebelum dibuka, dan hasil intip `Info Bursa` tidak pernah masuk payload jaringan lawan.
- **Tambahan saat online:** tambahkan *rate limiting* per koneksi WebSocket (misal maks 15 pesan/detik) dan validasi origin HTTP (`req.headers.origin`) di `src/server/ws.ts`.

## 2. Hosting yang Mendukung WebSocket Persisten
Karena game ini memakai koneksi WebSocket *stateful* dalam memori:
- **Cocok:** Google Cloud Run (aktifkan *session affinity* + `max-instances=1` untuk tahap awal), Railway, Render (Web Service), Fly.io, atau VPS (DigitalOcean/Lightsail) dengan Nginx/Caddy sebagai reverse proxy HTTPS.
- **Tidak cocok:** Serverless *stateless* biasa (seperti Vercel Functions standar atau Cloud Functions) karena koneksi WebSocket tidak persisten dan state RAM antar request tidak dibagikan.
- Klien `public/js/app.js` **sudah otomatis memakai `wss://`** saat diakses lewat `https://` dan `ws://` saat lokal.
- Server `src/server/server.ts` sudah membaca `process.env.PORT` dan menyediakan endpoint `GET /health`.

## 3. Penanganan Disconnect, Reconnect & AFK Online
- **Reconnect Token (sudah ada):** Saat pindah dari testing multi-tab lokal ke online, kamu bisa mengganti `sessionStorage` di `public/js/app.js` menjadi `localStorage` agar jika tab browser HP tertutup tidak sengaja, pemain masih bisa masuk kembali ke kursi yang sama.
- **Turn Timer (perlu ditambah saat online):** Di jaringan internet publik, pemain bisa tiba-tiba AFK atau kehabisan baterai. Tambahkan timer per fase (misal 45 detik untuk Bidding/Jual, 60 detik untuk giliran Bursa) dengan *auto-fallback* (auto-bid 1 koin, auto-keep kartu pertama, atau auto-tahan saham di Fase Jual) agar satu pemain AFK tidak membuat 4 pemain lain macet.
- **Host Transfer:** Jika Host terputus > 60 detik saat game berjalan, otomatis pindahkan hak Host (misalnya tombol "Lanjut Fase Ekonomi") ke pemain manusia lain yang masih terhubung.

## 4. Scaling & Persistensi (Jika Pemain Ramai)
- **Tahap 1 (1–500 pemain bersamaan):** 1 instance Node.js dalam RAM sudah sangat cukup (sangat hemat & latensi rendah).
- **Tahap 2 (Multi-instance / Riwayat Leaderboard):**
  - Simpan snapshot `GameState` ke **Redis** agar server bisa di-restart tanpa memutus game yang sedang berjalan.
  - Simpan profil pemain, autentikasi (misal Firebase Auth / Google Sign-In), dan histori pertandingan ke database (Firestore / PostgreSQL).

## 5. Firewall Lokal Saat Testing Wi-Fi Sebelum Online
Jika teman di Wi-Fi yang sama belum bisa membuka `http://192.168.x.x:3000`:
- **Windows:** Izinkan Node.js di *Windows Defender Firewall* (Private Network) atau buka port TCP `3000`.
- **Wi-Fi Kampus/Kafe:** Biasanya mengaktifkan *AP Isolation* (memblokir komunikasi antar perangkat). Gunakan **Hotspot HP** untuk testing lokal paling lancar.
