# Blueprint Jaringan Lokal Perlombaan 2-Port Terpisah (50–100 Pemain · 20 Pengawas · 1 Broadcast Zoom/YouTube)

Dokumen ini adalah panduan teknis siap pakai untuk menyiapkan **jaringan lokal (LAN/Wi-Fi tertutup)** perlombaan berskala **50–100 peserta (10–20 meja paralel)** dengan **pemisahan penuh 2 port**:
- **Port `3000` (`PORT`) — Khusus Pemain & Penonton Publik:** HANYA melayani permainan (`/`) dan layar penonton publik (`/spectator`, bebas koin rahasia). Seluruh akses Pengawas, Juri, Turnamen, dan Broadcast **diblokir keras (`403 Forbidden`)** di HTTP maupun WebSocket.
- **Port `4000` (`ADMIN_PORT`) — Khusus Server Panitia (20 Pengawas, Juri, Turnamen & Broadcast):** HANYA melayani `/pengawas`, `/broadcast`, `/turnamen`, dan `/juri`. Aksi bermain peserta ditolak di port ini, dan akses port `4000` bisa langsung diblokir dari Wi-Fi peserta lewat firewall router!

---

## 1. Mengapa Harus 2 Port Terpisah & Router Khusus di 50–100 Pemain?
- **Keamanan & Isolasi Firewall Lapis Ganda:** Dengan memisahkan port Pemain (`3000`) dan port Server (`4000`), admin jaringan cukup memblokir **TCP `4000`** pada SSID peserta (`LOMBA-PESERTA`). Meski peserta tahu IP server (`192.168.10.10`), halaman Pengawas, Juri, dan Broadcast sama sekali tidak dapat dijangkau dari Wi-Fi peserta — dan Port `3000` sendiri tidak pernah mengekspos endpoint maupun kode halaman panitia.
- **Kapasitas Wi-Fi:** Router rumahan biasa mulai *drop* di 25–30 perangkat, sedangkan server Node.js Stocklab sangat ringan (~125 koneksi WS = `< 80 MB` RAM, `< 5%` CPU, trafik LAN `< 1 Mbps`). Solusinya adalah membagi peserta ke **3 Access Point 5GHz** dan memberi **1 AP terpisah** untuk 20 pengawas.

---

## 2. Topologi Jaringan Lokal 2-Port yang Direkomendasikan

```mermaid
flowchart TD
    INET["Internet Venue / Modem 4G-5G\n(Khusus Upload Zoom & YouTube ≥15 Mbps)"]
    RTR["Router Lokal Utama + Firewall\n(MikroTik / TP-Link ER605)\nSubnet: 192.168.10.0/23\nDHCP: .10.50 - .11.200"]
    SW["Gigabit Switch 8-16 Port\n(Kabel Cat6)"]

    SRV["Server Utama Stocklab (Kabel LAN!)\nIP Statis: 192.168.10.10\nPORT=3000 (Pemain & Penonton)\nADMIN_PORT=4000 (Pengawas & Broadcast)"]
    HEAD["Laptop Ketua Juri / Panitia Pusat\nIP Statis: 192.168.10.12\nAkses :4000/pengawas & :4000/turnamen"]
    BC["PC Broadcast + OBS Studio (Dual-NIC)\nNIC 1 (LAN): 192.168.10.11 -> :4000/broadcast\nNIC 2 (Internet): Zoom & YouTube Live"]

    AP1["AP 1 (5GHz · Ch 36)\nSSID: LOMBA-PESERTA\nMeja 1-7 (~35 HP) -> Hanya :3000"]
    AP2["AP 2 (5GHz · Ch 44)\nSSID: LOMBA-PESERTA\nMeja 8-14 (~35 HP) -> Hanya :3000"]
    AP3["AP 3 (5GHz · Ch 149)\nSSID: LOMBA-PESERTA\nMeja 15-20 (~30 HP) -> Hanya :3000"]
    APJ["AP 4 Khusus Pengawas (5GHz · Ch 157)\nSSID: LOMBA-PENGAWAS\n20 HP/Tablet (P01-P20) -> Akses :4000"]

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

## 3. Skema Alokasi IP Statis, Port & Aturan Firewall

| Zona / Perangkat | Koneksi | Alamat IP / Rentang | Port & Akses Diizinkan |
|---|---|---|---|
| **Router Gateway** | Kabel LAN | `192.168.10.1` | DHCP Server (`/23`, mask `255.255.254.0` → muat hingga 500 perangkat) |
| **Server Stocklab Utama** | **WAJIB Kabel LAN Gigabit** | `192.168.10.10` | **TCP `3000`** (Pemain & Penonton) + **TCP `4000`** (Pengawas, Juri, Turnamen & Broadcast) |
| **Server Cadangan (Standby)** | Kabel LAN | `192.168.10.15` | Laptop cadangan dengan repo terbaru, siap ambil alih jika laptop utama bermasalah |
| **PC Broadcast (OBS/Zoom/YT)** | **Dual-NIC** (LAN + Internet) | `192.168.10.11` | `http://192.168.10.10:4000/broadcast?hud=0` di OBS Browser Source |
| **Laptop Ketua Juri / Panitia** | Kabel LAN | `192.168.10.12` | `:4000/pengawas?key=LOMBA2026` & `:4000/turnamen?key=LOMBA2026` |
| **20 Perangkat Pengawas (`P01`–`P20`)** | SSID `LOMBA-PENGAWAS` (5GHz) | `192.168.10.20 – .49` | **IZINKAN TCP `4000`** (dan `3000` jika perlu cek layar peserta) |
| **50–100 Perangkat Peserta & Penonton** | SSID `LOMBA-PESERTA` (5GHz, 3 AP) | `192.168.10.50 – 192.168.11.200` | **HANYA TCP `3000`**, **BLOKIR (DROP) TCP `4000`** di firewall router! |

> **Aturan Firewall MikroTik / Router (Sangat Disarankan):**
> 1. **Izinkan** dari `192.168.10.50-192.168.11.200` → `192.168.10.10` **TCP Port `3000`** (Pemain `/` & Penonton `/spectator`).
> 2. **DROP / Blokir** dari `192.168.10.50-192.168.11.200` → `192.168.10.10` **TCP Port `4000`** (Pengawas, Juri, Turnamen & Broadcast).
> 3. **Matikan akses internet pada SSID `LOMBA-PESERTA`** (atau batasi `512 Kbps/klien`) agar peserta tidak membuka YouTube/TikTok yang membebani Wi-Fi atau mengintip siaran live!

---

## 4. Kebutuhan Perangkat Keras (Hardware Checklist)
- **1× Laptop/PC Server Utama** (CPU Core i5/Ryzen 5+, RAM ≥8 GB, port LAN Gigabit / USB-C Gigabit Adapter, terhubung **UPS** atau baterai penuh + charger).
- **1× Router Lokal** (MikroTik hEX / RB750Gr3 atau TP-Link Omada ER605) — mendukung aturan firewall per-port dan 200+ DHCP lease tanpa *hang*.
- **1× Gigabit Switch 8–16 Port** (TP-Link TL-SG108 / TL-SG1016D).
- **3–4× Access Point Dual-Band 5GHz** (TP-Link EAP225 / EAP610 atau Ubiquiti UniFi AC-Lite / U6-Lite):
  - **Untuk 50 pemain (10–13 meja):** 2 AP Peserta + 1 AP Pengawas (total 3 AP).
  - **Untuk 100 pemain (20 meja):** 3 AP Peserta + 1 AP Pengawas (total 4 AP), channel **5GHz non-overlapping: `36`, `44`, `149`, `157`**, lebar channel **`40 MHz`**.
- **1× PC Broadcast** (RAM ≥16 GB) dengan **2 jalur jaringan** (kabel LAN ke switch lomba + modem/internet khusus untuk Zoom & YouTube Live).

---

## 5. Cara Menjalankan Server & Mengoperasikan 20 Pengawas (`P01`–`P20`)

1. **Jalankan server dengan 2 port & Master Key tetap** di terminal VS Code laptop server:
   ```bash
   # macOS / Linux / Git Bash (default PORT=3000, ADMIN_PORT=4000)
   PORT=3000 ADMIN_PORT=4000 JUDGE_KEY=LOMBA2026 npm start

   # Windows PowerShell
   $env:PORT="3000"; $env:ADMIN_PORT="4000"; $env:JUDGE_KEY="LOMBA2026"; npm start
   ```
   *(Opsional: jika ingin Port Server hanya bisa diakses dari IP kartu LAN khusus panitia, tambahkan `ADMIN_HOST=192.168.10.10` atau `ADMIN_HOST=127.0.0.1`).*

2. **Link untuk Peserta & Penonton Publik (Port `3000`):**
   - **Peserta Masuk & Bermain:** `http://192.168.10.10:3000`
   - **Penonton Publik / Proyektor Ruang Tunggu:** `http://192.168.10.10:3000/spectator` *(mode publik murni, tanpa form login juri dan tanpa bocoran koin)*.

3. **Buka Mode Turnamen di Port Server (`4000`):**
   `http://192.168.10.10:4000/turnamen?key=LOMBA2026`
   - Masukkan 50–100 nama peserta (1 baris = 1 nama), pilih ukuran meja **5 pemain/meja** (100 pemain → otomatis 20 meja seimbang!).
   - Klik **Buat Bracket Turnamen** → klik **Buka Semua Room Babak Ini**.
   - Server **otomatis memetakan Meja 1–20 ke Pengawas `P01`–`P20`**, dan tombol **Salin Link Pemain** di Mode Turnamen otomatis menghasilkan link **Port `3000`** (`http://192.168.10.10:3000/?room=XXXX`).

4. **Bagikan 20 Akses Pengawas dari Port Server (`4000`):**
   `http://192.168.10.10:4000/pengawas?key=LOMBA2026`
   - Klik **Unduh 20 Kode Pengawas (CSV)** atau kirim **Salin Link** (otomatis mengarah ke `:4000/pengawas?seat=P01&code=P01-XXXXXX`) ke masing-masing 20 pengawas di SSID `LOMBA-PENGAWAS`.
   - Setiap pengawas melihat meja tugasnya, membuka **Panel Audit Meja Tugas** (`:4000/juri`), menjeda/melanjutkan timer jika ada kendala, dan mengirim **🚩 Laporan Insiden** langsung ke layar Panitia Pusat.

---

## 6. Cara Porting 1 Jalur Broadcast ke Zoom & YouTube Live (`:4000/broadcast`)

Halaman **`http://192.168.10.10:4000/broadcast`** berjalan di **Port Server (`4000`)** khusus untuk PC Broadcast / operator OBS, namun **secara arsitektural tetap 100% publik-aman** (tidak pernah menerima koin tunai rahasia peserta dari server).

### 3 Scene Siaran (Shortcut Keyboard `1` / `2` / `3`, tekan `H` sembunyikan HUD):
| Tombol | Scene | Fungsi di Siaran Zoom / YouTube |
|---|---|---|
| **`1`** | **Papan Turnamen & Klasemen Live** | Grid 20 meja berputar otomatis tiap 8 detik (6 meja/halaman) + **Top 10 Klasemen Live** (portofolio publik / skor akhir) + status lolos/wildcard. |
| **`2`** | **Sorotan Meja Utama** | Layar penuh 1 meja pilihan (Grand Final / meja sengit): papan 5 sektor, kartu bursa, eksekusi kartu ekonomi 1-per-1, dan portofolio publik. |
| **`3`** | **Overlay OBS / Zoom** | Untuk ditumpuk di atas kamera komentator: *Top 5 Leaderboard* kanan-atas + *Lower-Third News Ticker* bawah. |

### Setup OBS Studio → YouTube Live & Zoom
1. Di **PC Broadcast** (`192.168.10.11`, LAN + Internet terpisah), tambahkan Source **`Browser`** di OBS Studio:
   - **Scene Utama Full 16:9 (Tanpa HUD):**
     `http://192.168.10.10:4000/broadcast?scene=overview&bg=studio&hud=0`
   - **Overlay Transparan di atas Kamera Komentator:**
     `http://192.168.10.10:4000/broadcast?scene=overlay&bg=transparent&hud=0`
   - **Overlay Chroma Key Hijau (`#00b140`):**
     `http://192.168.10.10:4000/broadcast?scene=overlay&bg=chroma&hud=0`
   - **Width:** `1920`, **Height:** `1080`, **FPS:** `30`.
2. **YouTube Live:** Gunakan *Stream Key* YouTube Studio di OBS + aktifkan **Latency: Normal (delay 15–30 detik)**.
3. **Zoom:** Klik **Start Virtual Camera** di OBS Studio lalu pilih **`OBS Virtual Camera`** di Zoom (atau *Share Screen* jendela Chrome `/broadcast?hud=0` mode Fullscreen `F11`).

---

## 7. Checklist Uji Coba H-1 Sebelum Lomba
- [ ] Uji ping dari 3 sudut aula ke `192.168.10.10` (`< 10 ms`, 0% packet loss).
- [ ] Buka Windows Defender Firewall di Laptop Server → buat Inbound Rule **Allow TCP `3000`** & **Allow TCP `4000`** pada profil **Private** (dan di Router blokir TCP `4000` dari rentang IP SSID `LOMBA-PESERTA`).
- [ ] Uji dari HP peserta di `LOMBA-PESERTA`: buka `http://192.168.10.10:3000` (harus bisa masuk bermain), lalu coba buka `http://192.168.10.10:3000/pengawas` (harus tertolak `403`) dan `http://192.168.10.10:4000` (harus diblokir firewall router).
- [ ] Uji dari HP pengawas di `LOMBA-PENGAWAS`: buka `http://192.168.10.10:4000/pengawas?key=LOMBA2026` → unduh CSV 20 pengawas → tes login 3 kursi pengawas.
- [ ] Uji dari PC Broadcast: buka `http://192.168.10.10:4000/broadcast?hud=0` di OBS → pastikan **koin tunai peserta tidak pernah tampil**.
- [ ] Jalankan `npm test` di Laptop Server untuk memastikan seluruh pengujian otomatis (termasuk pemisahan 2 port & simulasi 100 pemain) lulus 100%.
