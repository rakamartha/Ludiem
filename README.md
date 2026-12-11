# Ludiem

**Semua layanan web, chat, dan aplikasi Windows kamu dalam satu jendela multi-panel yang ringan.**

Ludiem adalah aplikasi desktop Windows ringan berbasis **Tauri 2 + WebView2** (dikustomisasi dari basis [Sodium](https://github.com/aindranto/Sodium), MIT License, yang terinspirasi konsep [Ferdium](https://github.com/ferdium/ferdium-app)).

## Fitur Utama

- **Ringan & Hemat RAM**: Memakai WebView2 bawaan Windows tanpa membundel Chromium. Atur batas layanan aktif bersamaan (*Hidup bareng*), pin layanan penting, atau gunakan tombol **Bebaskan RAM** kapan saja.
- **Split Screen 2, 3, dan 4 Panel**:
  - **2 Panel** (`1×2` kiri & kanan)
  - **3 Panel — 3 Kolom** (`1×3`)
  - **3 Panel — 1 Kiri + 2 Kanan**
  - **4 Panel — Grid 2×2**
  - Pembatas vertikal dan horizontal dapat diseret untuk mengatur ukuran panel.
- **Dock Aplikasi Windows Terbuka**: Di setiap slot panel split, pilih tab **Aplikasi Terbuka** untuk menempelkan jendela aplikasi Windows lain (Spotify, VS Code, Notepad, File Explorer, Discord, dll.) tepat di dalam panel Ludiem, lengkap dengan tombol **Fokus** dan **Lepas (Detach)**.
- **Bilingual (Bahasa Indonesia & English)**: Ganti bahasa secara instan di **Pengaturan → Tampilan → Bahasa** atau lewat **Quick Switcher (`Alt+Space`)**, otomatis tersinkron hingga ke menu system tray dan prompt Windows Hello.
- **Multi-Akun & Manajemen Layanan**: Katalog 31 layanan populer + custom URL, sesi login terisolasi per layanan, pengelompokan layanan, zoom per layanan, YouTube Adblock, Mode Senyap + Jadwal Tenang, Panel Notifikasi, Panel Unduhan, Kunci Aplikasi (PIN + Windows Hello), Tema **Obsidian Lu** & **Glass**, serta Ekspor/Impor konfigurasi JSON.
- **Update dari GitHub Releases**: Terhubung ke [rakamartha/Ludiem](https://github.com/rakamartha/Ludiem/releases).

## Pengembangan & Rilis

Persyaratan di Windows: Rust (`stable-x86_64-pc-windows-msvc`), Node.js 20+, Visual Studio C++ Build Tools (Windows SDK), dan WebView2.

```powershell
npm install
npm run dev     # mode pengembangan
npm run build   # hasil installer di src-tauri/target/release/bundle
```

Untuk merilis versi baru ke GitHub Releases (agar fitur **Cek update** otomatis mendeteksi rilis terbaru):

```powershell
git tag v0.1.0
git push origin main --tags
```

GitHub Actions (`.github/workflows/build.yml`) akan otomatis membangun installer NSIS (`setup.exe`) dan MSI lalu melampirkannya ke halaman Releases lengkap dengan digest SHA-256.

## Lisensi

MIT. Lihat [LICENSE](LICENSE). Dibangun di atas basis [aindranto/Sodium](https://github.com/aindranto/Sodium) (MIT).
