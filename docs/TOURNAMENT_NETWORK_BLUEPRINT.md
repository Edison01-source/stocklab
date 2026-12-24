# Blueprint Jaringan Lokal Perlombaan (50–100 Pemain · 20 Pengawas · 1 Broadcast Zoom/YouTube)

Dokumen ini adalah panduan teknis siap pakai untuk menyiapkan **jaringan lokal (LAN/Wi-Fi tertutup)** perlombaan berskala **50–100 peserta (10–20 meja paralel)**, dilengkapi **20 Sisi Pengawas Resmi (`P01`–`P20`)** dan **1 jalur khusus Studio Broadcast untuk Zoom & YouTube Live** — tanpa perlu mempublikasikan server ke internet publik.

---

## 1. Mengapa Router Rumahan Biasa Gagal di 50–100 Pemain?
- Router Wi-Fi rumahan umumnya hanya stabil hingga **20–30 perangkat bersamaan** sebelum mengalami *packet drop* atau *disconnect* massal.
- Server Node.js Stocklab sendiri **sangat ringan**: 100 pemain + 20 pengawas + 1 broadcast = **~125 koneksi WebSocket aktif**, hanya memakai **< 60 MB RAM**, **< 5% CPU**, dan total trafik LAN **< 1 Mbps**.
- **Bottleneck sebenarnya ada di jumlah klien Wi-Fi per Access Point (AP)** dan bentroknya trafik *upload* video Zoom/YouTube jika dicampur dengan Wi-Fi peserta.

---

## 2. Topologi Jaringan Lokal yang Direkomendasikan

```mermaid
flowchart TD
    INET["Internet Venue / Modem 4G-5G\n(Khusus Upload Zoom & YouTube ≥15 Mbps)"]
    RTR["Router Lokal Utama\n(MikroTik / TP-Link ER605)\nSubnet: 192.168.10.0/23\nDHCP: .10.50 - .11.200"]
    SW["Gigabit Switch 8-16 Port\n(Kabel Cat6)"]

    SRV["Server Utama Stocklab (Kabel LAN!)\nIP Statis: 192.168.10.10:3000\nJUDGE_KEY=LOMBA2026 npm start"]
    HEAD["Laptop Ketua Juri / Panitia Pusat\nIP Statis: 192.168.10.12\nBuka /pengawas & /turnamen"]
    BC["PC Broadcast + OBS Studio (Dual-NIC)\nNIC 1 (LAN): 192.168.10.11 -> /broadcast\nNIC 2 (Internet): Zoom & YouTube Live"]

    AP1["AP 1 (5GHz · Ch 36)\nSSID: LOMBA-PESERTA\nMeja 1-7 (~35 HP)"]
    AP2["AP 2 (5GHz · Ch 44)\nSSID: LOMBA-PESERTA\nMeja 8-14 (~35 HP)"]
    AP3["AP 3 (5GHz · Ch 149)\nSSID: LOMBA-PESERTA\nMeja 15-20 (~30 HP)"]
    APJ["AP 4 Khusus Pengawas (5GHz · Ch 157)\nSSID: LOMBA-PENGAWAS\n20 HP/Tablet Pengawas (P01-P20)"]

    RTR --> SW
    SW --> SRV
    SW --> HEAD
    SW --> BC
    SW --> AP1
    SW --> AP2
    SW --> AP3
    SW --> APJ
    INET -. "Uplink Khusus Livestream\n(Terpisah dari LAN Peserta)" .-> BC
```

---

## 3. Skema Alokasi IP Statis & Segmentasi Wi-Fi

| Zona / Perangkat | Koneksi | Alamat IP / Rentang | Tujuan & Catatan Kritis |
|---|---|---|---|
| **Router Gateway** | Kabel LAN | `192.168.10.1` | DHCP Server (`/23`, mask `255.255.254.0` → muat hingga 500 perangkat) |
| **Server Stocklab Utama** | **WAJIB Kabel LAN Gigabit** | `192.168.10.10` | Menjalankan `JUDGE_KEY=LOMBA2026 npm start` (Port TCP `3000`) |
| **Server Cadangan (Standby)** | Kabel LAN | `192.168.10.15` | Laptop cadangan dengan repo & `git pull` terbaru, siap ambil alih jika laptop utama bermasalah |
| **PC Broadcast (OBS/Zoom/YT)** | **Dual-NIC** (LAN + Internet) | `192.168.10.11` | Membuka `http://192.168.10.10:3000/broadcast?hud=0` di OBS Browser Source |
| **Laptop Ketua Juri / Panitia** | Kabel LAN | `192.168.10.12` | Membuka `/turnamen?key=LOMBA2026` & `/pengawas?key=LOMBA2026` |
| **20 Perangkat Pengawas (`P01`–`P20`)** | SSID `LOMBA-PENGAWAS` (5GHz) | `192.168.10.20 – .49` | Terpisah dari peserta agar latensi nol saat menjeda timer / audit koin |
| **50–100 Perangkat Peserta** | SSID `LOMBA-PESERTA` (5GHz, 3 AP) | `192.168.10.50 – 192.168.11.200` | Maks 35 perangkat per AP; **AP/Client Isolation = OFF** agar bisa akses `192.168.10.10:3000` |

> **Tips Keamanan Jaringan Peserta:**
> - **Matikan akses internet pada SSID `LOMBA-PESERTA`** (hanya izinkan trafik lokal ke `192.168.10.10:3000`) atau batasi bandwidth internet ke `512 Kbps/klien`. Ini mencegah peserta membuka YouTube/TikTok yang memacetkan Wi-Fi sekaligus mencegah peserta mengintip siaran YouTube/Zoom lomba!
> - **Matikan AP Isolation** pada router/AP agar perangkat peserta dapat mengakses server lokal `192.168.10.10:3000`, namun tetap blokir port selain `3000` pada firewall server.

---

## 4. Kebutuhan Perangkat Keras (Hardware Checklist)
- **1× Laptop/PC Server Utama** (CPU Core i5/Ryzen 5+, RAM ≥8 GB, port LAN Gigabit / USB-C Gigabit Adapter, terhubung **UPS** atau baterai penuh + charger).
- **1× Router Lokal** (MikroTik hEX / RB750Gr3 atau TP-Link Omada ER605) — cukup untuk 200+ DHCP lease tanpa *hang*.
- **1× Gigabit Switch 8–16 Port** (TP-Link TL-SG108 / TL-SG1016D).
- **3–4× Access Point Dual-Band 5GHz** (TP-Link EAP225 / EAP610 atau Ubiquiti UniFi AC-Lite / U6-Lite):
  - **Untuk 50 pemain (10–13 meja):** 2 AP Peserta + 1 AP Pengawas (total 3 AP).
  - **Untuk 100 pemain (20 meja):** 3 AP Peserta + 1 AP Pengawas (total 4 AP), gunakan channel **5GHz non-overlapping: `36`, `44`, `149`, `157`**, lebar channel **`40 MHz`** (bukan 80 MHz agar minim interferensi di aula!).
- **1× PC Broadcast** (RAM ≥16 GB, GPU opsional untuk encoding NVENC/QuickSync) dengan **2 jalur jaringan** (kabel LAN ke switch lomba + modem/internet khusus untuk Zoom & YouTube Live).

---

## 5. Cara Mengoperasikan 20 Sisi Pengawas Resmi (`P01`–`P20`)

1. **Jalankan server dengan Master Key tetap** di terminal VS Code laptop server:
   ```bash
   # macOS / Linux
   JUDGE_KEY=LOMBA2026 npm start

   # Windows PowerShell
   $env:JUDGE_KEY="LOMBA2026"; npm start
   ```
   *(Dengan `JUDGE_KEY` tetap, seluruh 20 kode unik Pengawas `P01-XXXXXX` s/d `P20-XXXXXX` selalu konsisten dan tidak berubah walau server perlu di-restart).*

2. **Buka Mode Turnamen** di Laptop Panitia Pusat:
   `http://192.168.10.10:3000/turnamen?key=LOMBA2026`
   - Masukkan 50–100 nama peserta (1 baris = 1 nama), pilih ukuran meja **5 pemain/meja** (100 pemain → otomatis 20 meja seimbang!).
   - Klik **Buat Bracket Turnamen** → klik **Buka Semua Room Babak Ini**.
   - Server **otomatis memetakan Meja 1–20 ke Pengawas `P01`–`P20`**!

3. **Bagikan 20 Akses Pengawas** dari Pusat Komando:
   `http://192.168.10.10:3000/pengawas?key=LOMBA2026`
   - Klik **Unduh 20 Kode Pengawas (CSV)** untuk mencetak kartu tugas atau kirim **Salin Link** ke masing-masing 20 pengawas via grup panitia.
   - Setiap pengawas membuka link uniknya (`/pengawas?seat=P01&code=P01-XXXXXX`) → langsung melihat Meja Tugasnya, klik **Buka Panel Audit Meja Tugas** untuk melihat koin rahasia meja tersebut, menjeda/melanjutkan timer jika ada kendala HP peserta, dan mengirim **🚩 Laporan Insiden** langsung ke layar Panitia Pusat.
   - Ketua Juri melihat status online real-time (`20/20 Online`), peringatan otomatis jika ada pengawas yang salah membuka room meja, serta beban koneksi WebSocket & RAM server.

---

## 6. Cara Porting 1 Jalur Broadcast ke Zoom & YouTube Live (`/broadcast`)

Halaman **`http://192.168.10.10:3000/broadcast`** dibuat khusus untuk siaran publik dan **secara arsitektural tidak pernah menerima koin tunai rahasia peserta** dari server (anti-cheat 100%).

### 3 Scene Siaran (Ganti Instan via Toolbar atau Tombol Keyboard `1` / `2` / `3`):
| Tombol | Scene | Fungsi di Siaran Zoom / YouTube |
|---|---|---|
| **`1`** | **Papan Turnamen & Klasemen Live** | Menampilkan grid 20 meja yang **berputar otomatis setiap 8 detik** (6 meja/halaman) + **Top 10 Klasemen Live** (nilai portofolio publik / skor akhir) + status zona lolos/wildcard. |
| **`2`** | **Sorotan Meja Utama** | Layar penuh 1 meja pilihan (misalnya Meja Grand Final atau meja paling sengit): papan 5 sektor, kartu bursa, eksekusi kartu ekonomi 1-per-1, dan portofolio publik pemain. |
| **`3`** | **Overlay OBS / Zoom** | Khusus untuk ditumpuk di atas kamera MC/komentator! Menampilkan *Top 5 Leaderboard* di pojok kanan atas + *Lower-Third News Ticker* berjalan di bawah. |

- Tekan **`H`** (atau tambahkan `?hud=0` di URL) untuk menyembunyikan toolbar sutradara agar tampilan bersih 100% di siaran.

### A. Porting ke OBS Studio → YouTube Live & Zoom
1. Di **PC Broadcast**, pastikan terhubung ke LAN lomba (`192.168.10.11`) DAN internet uplink (`≥15 Mbps` upload).
2. Buka **OBS Studio** → tambahkan Source **`Browser`**:
   - **URL (Scene Utama Full 16:9):**
     `http://192.168.10.10:3000/broadcast?scene=overview&bg=studio&hud=0`
   - **URL (Overlay Transparan di atas Kamera Komentator):**
     `http://192.168.10.10:3000/broadcast?scene=overlay&bg=transparent&hud=0`
   - **Width:** `1920`, **Height:** `1080`, **FPS:** `30`.
3. **Untuk YouTube Live:** Masukkan *Stream Key* YouTube Studio di *OBS Settings → Stream* → klik **Start Streaming** (disarankan set **Latency: Normal / Delay 15–30 detik** di YouTube sebagai lapisan keamanan tambahan!).
4. **Untuk Zoom:** Klik **Start Virtual Camera** di OBS Studio → di Zoom pilih kamera **`OBS Virtual Camera`** (atau gunakan *Zoom Share Screen* ke jendela Chrome yang membuka `/broadcast` dalam mode Fullscreen `F11` dengan `HUD` disembunyikan lewat tombol `H`).
   - Jika pakai **Green Screen / Chroma Key** di vMix atau Zoom: gunakan `?scene=overlay&bg=chroma&hud=0` (latar hijau standar `#00b140`).

---

## 7. Checklist Uji Coba H-1 Sebelum Lomba
- [ ] Uji ping dari 3 sudut aula ke `192.168.10.10` (`< 10 ms`, 0% packet loss).
- [ ] Buka Windows Defender Firewall di Laptop Server → buat Inbound Rule **Allow TCP Port `3000`** pada profil **Private**.
- [ ] Jalankan `npm test` di Laptop Server untuk memastikan seluruh 32+ skenario (termasuk simulasi **100 pemain + 20 pengawas + 1 broadcast**) lulus 100%.
- [ ] Cek `/pengawas?key=LOMBA2026` → unduh CSV 20 pengawas → tes minimal 3 HP pengawas login dengan link 1-klik.
- [ ] Cek PC Broadcast → tes OBS Browser Source `/broadcast?hud=0` → pastikan **koin tunai peserta tidak pernah tampil** selama pertandingan berlangsung.
- [ ] Siapkan **UPS** / stop kontak terpisah untuk Router, Switch, dan Laptop Server Utama.
