# Stocklab by Money Lab — Local Multiplayer Web App

Implementasi digital **Stocklab by Money Lab** untuk **3–5 pemain lintas perangkat (Wi-Fi / LAN lokal)** dengan arsitektur *server-authoritative* sehingga koin pemain, tawaran bidding, dan intipan *Info Bursa* dijaga rahasia di server.

Dibangun dengan **TypeScript (Node.js 22+ native)** dan **Vanilla HTML/CSS/JS** — **tanpa perlu `npm install`** sehingga sangat ringan dibuka, di-edit, dan di-debug langsung di **Visual Studio Code**.

---

## Cara Menjalankan di Visual Studio Code

### Prasyarat
- **Node.js v22.6 atau lebih baru** (cek lewat terminal VS Code: `node -v`).

### Langkah Cepat
1. Buka folder `stocklab` di **Visual Studio Code**.
2. Buka Terminal terintegrasi (`Ctrl + \``), lalu jalankan:
   ```bash
   npm start
   ```
   *(Atau gunakan `npm run dev` agar server otomatis restart saat kamu mengubah kode di `src/`.)*
3. Terminal akan menampilkan alamat lokal dan Wi-Fi/LAN:
   ```text
   Laptop ini : http://localhost:3000
   Wi-Fi/LAN  : http://192.168.1.xx:3000
   ```
4. **Testing lintas perangkat (HP & Laptop):**
   - Pastikan HP/laptop teman terhubung ke **Wi-Fi yang sama** (atau hotspot HP).
   - Buka alamat `http://192.168.1.xx:3000` di browser HP masing-masing.
   - Saat membuat room, Host dapat memilih **Ikut Bermain (Host + Pemain)** atau **Juri / Host Saja (Tidak Ikut Main)** — jika memilih *Juri / Host Saja*, Host tidak menempati slot 3–5 pemain dan otomatis masuk ke Panel Juri Lomba saat pertandingan dimulai!
   - Bagikan **Kode Room** (4 huruf) atau link langsung `/?room=XXXX` ke peserta.
5. **Testing sendiri di 1 laptop:**
   - Buka 3 tab browser ke `http://localhost:3000` (setiap tab punya sesi terpisah via `sessionStorage`), **atau**
   - Klik **"+ Tambah Bot AI"** di dalam Lobby untuk langsung bermain melawan Bot!
6. **Mode Penonton / Proyektor & Panel Juri Lomba (Sisi Server):**
   - **Penonton / Layar Proyektor Publik:** buka `http://localhost:3000/spectator` (atau lewat tombol **Penonton / Juri** di pojok kanan atas halaman utama). Koin & bid rahasia pemain tetap disembunyikan oleh server sehingga aman ditampilkan di proyektor.
   - **Panel Juri Lomba (Audit Penuh):** buka link 1-klik `http://localhost:3000/juri?key=<KODE>` yang tampil di terminal server saat `npm start` (atau masukkan **Kode Akses Juri** di halaman `/spectator`). Juri dapat melihat klasemen kekayaan bersih sementara, koin & bid aktif, intipan *Info Bursa*, spoiler 4 kartu ekonomi, toggle **Mode Proyektor**, kontrol lanjut Fase Ekonomi, serta **Export CSV / JSON**.
   - Untuk memakai kode juri tetap selama acara lomba, jalankan dengan variabel lingkungan `JUDGE_KEY`, misalnya: `JUDGE_KEY=LOMBA26 npm start`.

7. **Mode Turnamen / Bracket Maker (Banyak Meja Sekaligus):**
   - Buka `http://localhost:3000/turnamen` (tampilan papan bracket publik untuk peserta & proyektor) atau `http://localhost:3000/turnamen?key=<KODE>` untuk **Panel Panitia**.
   - Masukkan daftar 3–100 peserta, pilih ukuran meja (`3–5` pemain/meja), ukuran Grand Final, dan preset Timer. Sistem otomatis membagi peserta ke meja seimbang (Babak Penyisihan → Semifinal → Grand Final), membuat seluruh room Stocklab serentak dalam 1 klik, memantau progres live tiap meja, mengimpor skor akhir otomatis (atau input skor manual), serta meloloskan pemenang + wildcard ke babak berikutnya.

### Menjalankan Tes Otomatis
```bash
npm test
```

---

## Struktur Folder
```text
stocklab/
├── src/
│   ├── shared/
│   │   ├── types.ts              # Definisi tipe data kartu, state, aksi, turnamen
│   │   └── constants.ts          # Papan harga 4 sektor, resep 60 kartu bursa & 36 kartu ekonomi
│   ├── server/
│   │   ├── engine.ts             # Game engine utama Stocklab & filter privasi per pemain
│   │   ├── bot.ts                # Bot AI untuk testing solo / campuran
│   │   ├── roomManager.ts        # Manajemen room, timer fase, reconnect token, broadcast state
│   │   ├── supervisorManager.ts  # Registry 20 Sisi Pengawas Resmi (P01-P20), kode unik, & insiden
│   │   ├── tournamentManager.ts  # Bracket maker multi-meja (hingga 100 pemain) & sinkronisasi live
│   │   ├── ws.ts                 # Server WebSocket RFC 6455 (zero-dependency)
│   │   └── server.ts             # HTTP static server + API LAN/Turnamen/Pengawas + WebSocket upgrade
│   └── tests/
│       ├── engine.test.ts        # Unit test seluruh aturan, 10 kartu Ungu, & Reksadana
│       └── server.test.ts        # Integration test WebSocket, Timer, 20 Pengawas, Broadcast, & 100 Pemain
├── public/
│   ├── index.html                # Halaman utama pemain & Host
│   ├── spectator.html            # Halaman Penonton Publik & Juri Lomba (/spectator, /juri)
│   ├── tournament.html           # Halaman Mode Turnamen, Full Table Dashboard & Bracket (/turnamen)
│   ├── supervisors.html          # Pusat Komando 20 Sisi Pengawas Resmi & Telemetri LAN (/pengawas)
│   ├── broadcast.html            # Studio Broadcast 16:9 untuk OBS, Zoom & YouTube Live (/broadcast)
│   ├── styles.css                # Desain papan bursa, 3D card flip, Crash/Split FX, dashboard & studio
│   ├── assets/
│   │   ├── cards/                # Ilustrasi WebP 5 Kartu Aksi, 4 Kartu Ekonomi, & belakang kartu
│   │   └── icons/                # Ikon SVG 4 Sektor, Reksadana, Koin, Crash, Split, Piala, Suara
│   └── js/
│       ├── app.js                # Klien WebSocket, auto-reconnect, manajemen tampilan
│       ├── board.js              # Papan 5 kolom harga (mode penuh & 1 layar) + Sidebar pemain & log
│       ├── actions.js            # UI Bidding 1 layar, Bursa bergambar, Ekonomi bertahap, Jual, Klasemen
│       ├── economyPlayback.js    # Mesin pemutar Kartu Ekonomi 1-per-1, spotlight, & sinkronisasi papan
│       ├── fx.js                 # Animasi 3D flip, floating coin delta, Crash/Split FX, konfeti
│       ├── sfx.js                # Synthesizer efek suara Web Audio API + toggle Suara/Bisu
│       ├── judgeView.js          # Konsol Host/Juri & Spectator broadcast bersama
│       ├── lobby.js              # UI Lobby, preset timer, salin link LAN, dan Modal Panduan
│       ├── spectator.js          # Logika Penonton Publik & Juri Lomba
│       ├── supervisors.js        # Logika Pusat Komando & Konsol 20 Sisi Pengawas Resmi (P01-P20)
│       ├── broadcast.js          # Logika Studio Broadcast Zoom/YouTube (3 Scene + OBS Overlay)
│       ├── tournament.js         # Logika Mode Turnamen, WebSocket live sync, & Bracket Maker
│       ├── tournamentDashboard.js# Renderer Full Table Dashboard & panel Live Leaderboard
│       ├── timerUi.js            # Countdown tersinkron server, urgency bar, & kunci baca Ekonomi
│       └── utils.js              # Helper warna, label, toast, clipboard
└── docs/
    ├── TOURNAMENT_NETWORK_BLUEPRINT.md  # Blueprint Jaringan Lokal 50-100 Pemain, 20 Pengawas & Zoom/YT
    └── ONLINE_MULTIPLAYER_GUIDE.md      # Panduan porting dari lokal ke online multiplayer
```

---

## Ringkasan Aturan yang Diimplementasikan
- **Modal awal**: 15 koin (rahasia).
- **Pemain & Durasi**: 3–5 pemain per meja (atau 3–100 peserta di Mode Turnamen), 6 minggu.
- **Batas Waktu (Timer) & Preset Lobi**: Host dapat memilih preset **Standar** *(default: 10s Urutan · 15s Bidding · 15s Aksi · 12s Jual · 20s Ekonomi)*, **Blitz / Cepat** *(10s · 5s · 7s · 5s · 20s)*, **Santai** *(15s · 25s · 25s · 20s · 25s)*, **Custom**, atau **Tanpa Timer**. Host/Juri juga dapat menjeda (**Jeda**) dan melanjutkan (**▶ Lanjut**) timer kapan saja saat game berjalan.
  - **Auto-Timeout**: Urutan otomatis pilih kartu acak; Bidding otomatis bid minimal (1 koin / utang jika koin 0); Aksi otomatis ambil & simpan 1 kartu saham teraman di meja; Jual otomatis tahan seluruh saham; Ekonomi menjalankan kartu **satu per satu sesuai prioritas** lengkap dengan spotlight dampak ke saham/koin masing-masing pemain, **kunci baca 5 detik awal** sebelum tombol Lanjut aktif, dan otomatis lanjut saat 20 detik habis.
- **Urutan Fase**: Awal game **Pilih Kartu Urutan tertutup (1–N)** untuk tie-breaker Minggu 1 → tiap minggu: `Buka Kartu Bursa (2 × pemain)` → `Bidding` → `Bursa / Aksi` → `Fase Jual` → `Fase Ekonomi`.
- **Bidding**: kelipatan 1, minimal 1 koin (tidak boleh 0 kecuali darurat koin 0 & utang sudah 5/5), semua bid masuk bank; tie-breaker urutan sebelumnya lebih kecil jalan duluan.
- **Papan 4 Sektor + Reksadana**:
  - Keuangan `[1, 3, 4, 5, 6, 7, 9]`, Konsumer `[1, 2, 3, 4, 5, 6, 7, 8]`, Agrikultur `[1, 2, 4, 5, 6, 8, 9]`, Tambang `[2, 3, 5, 6, 8, 9]` (harga awal 5; 1 poin = 1 langkah papan).
  - 4 sektor diacak di awal game; **Reksadana** selalu di tengah dengan harga `⌊(kiri + kanan) / 2⌋`, **tidak dapat dijual saat Fase Jual**, dan terjual otomatis di akhir permainan.
- **5 Kartu Aksi** (60 kartu bursa): Info Bursa (+2 koin & pilih 2 sektor untuk intip kartu ekonominya), Rumor (±2 poin di 1 sektor atau ±1 poin di 2 sektor berbeda, tidak memicu Crash/Split), Quickbuy (buang kartu + ambil 2 kartu lain tanpa memicu biaya Trading Fee + skip), Trading Fee (jual 1 sektor sebelum Fase Jual, atau bayar 1 koin/saham termasuk kartu ini jika disimpan), Akuisisi (saham ≥ lawan, bukan Reksadana, kompensasi bank `⌊harga/2⌋`).
- **36 Kartu Ekonomi**: Merah (9), Hijau (9), Biru (8), dan 10 Kartu Ungu Prioritas lengkap (Restrukturisasi, World Oil Regulation, Merger, Resesi, Tax Amnesty, Buyback, Penerbitan Saham Baru, Extra Fee, Pajak Jalan, Stimulus Ekonomi).
- **Utang**: Kapan saja, jatah 5× per pemain (+10 koin sekarang, -13 koin di akhir game).
