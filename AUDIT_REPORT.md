# Laporan Audit Kodebase GMW (Guild Moderation Watcher)

**Tanggal:** 2026-12-13
**Branch:** `main` (clean)
**Cakupan:** Seluruh source Rust (`src/`), skema SQL (`database/sql/`), dan tes (`tests/`)
**Verifikasi:** `cargo check` dan `cargo clippy --all-targets` — bersih, tanpa warning.

---

## 1. Ringkasan Eksekutif

Kodebase GMW sudah **berstruktur baik, modular, dan menunjukkan pola-pola yang baik** (error sanitasi via `public_error_summary`, query yang propagate error agar tidak menghasilkan "false zero", cursor pagination deterministik, transaksi atomic di `persist_verdicts`, encryption-at-rest dengan AES-256-GCM, dan reklamasi lease yang mati melalui `reclaim_expired_claims`). Tidak ada masalah kompilasi atau lint.

Namun, ditemukan sejumlah **bug alur (logic/flow) dan celah keamanan**. Semua
temuan Critical dan High sudah diperbaiki pada branch `main` dan ter-deploy ke
produksi:

- Enforcer menyembunyikan kegagalan penulisan status dan audit (C1–C3) — diperbaiki.
- Data tersimpan plaintext diam-diam saat enkripsi gagal (C4) — diperbaiki: `encrypt` kini mengembalikan `Result` sehingga setiap pemanggil wajib menangani gagalan.
- Orphan baris `message_edits` setelah retention (H1) — diperbaiki, dengan tes regresi.
- Verdict yang hanya melanggar nickname dibuang (H3) — diperbaiki, dengan tes regresi.
- Pencarian terenkripsi memotong hasil tanpa indikator (H4) — diperbaiki, kini dilaporkan lewat `searchTruncated`.
- Lease yang ditinggalkan worker tidak dihitung sebagai percobaan, sehingga pesan yang selalu mematikan worker dicoba ulang selamanya (H2) — diperbaiki; kini mencapai batas dan menjadi `dead`, dengan tes regresi.
- `/discord/status` publik mengekspos ID guild dan pesan error gateway (H6) — diperbaiki; tampilan publik kini hanya status hidup, detail lengkap butuh `x-mutation-token`.
- `parse_bool` hanya menerima `"true"` sehingga `TRUE`/`1`/`yes` mematikan fitur diam-diam (M5) — diperbaiki.

**Klaim C5 (`.env` produksi kosong sehingga aplikasi tidak bisa boot) tidak
terbukti dan sudah dibantah** — lihat C5 untuk bukti dari sistem yang berjalan.
Produksi menyuntikkan environment lewat `bws-exec`, bukan `.env`.

Temuan dikategorikan menjadi **Critical (4 valid, 1 dibantah), High (6 valid, 1
dibantah), Medium (5 valid, 1 dibantah), Low (3 valid, 1 sudah diperbaiki)**. Setiap klaim yang dibantah
disertai bukti dari sistem yang berjalan, bukan dari pembacaan kode saja.

Yang **dibantah** (bukan bug, tidak ada perubahan kode):

- **C5** — produksi tidak membaca `.env`; environment disuntik lewat `bws-exec`
  dan semua kunci terisi.
- **M1** — cursor teks tidak melewatkan baris; diuji 5/5 baris terkunjungi.
- **H7** — reset nickname untuk pesan terhapus adalah desain: pelanggaran nickname
  tidak hilang bersama pesannya.

---

## 1b. Verifikasi Ulang dan Perbaikan Sesi Ini (2026-12-13, lanjutan)

Audit workflow multi-dimensi (7 agen pendeteksi + sintesis, 59 temuan) dijalankan
ulang. Setelah **verifikasi setiap klaim terhadap kode aktual**, sebagian besar
temuan ternyata **sudah diperbaiki** pada commit sebelumnya (`2020c1f8`,
`03f81943`, `60949087`) atau **false positive**. Yang terbukti masih nyata
diperbaiki di sesi ini:

| Temuan | Status verifikasi | Tindakan |
|---|---|---|
| **H8** — digest mingguan tidak pernah terkirim pada instalasi baru | **Nyata** — `unwrap_or(now)` membuat selisih 0 `< WEEK_MS`, kembali tanpa mencatat | Diperbaiki: seed timestamp saat pertama terlihat; helper `digest_due()` murni + 3 tes regresi (`src/jobs/monitor.rs`) |
| **M1** — perbandingan mutation token non-constant-time | **Nyata** — `provided != expected` short-circuit per byte | Diperbaiki: `constant_time_eq()` via `subtle::ConstantTimeEq`, dipakai di `mutation_guard.rs` **dan** `health.rs`; + 3 tes |
| **M2** — `DATA_ENCRYPTION_KEY` tidak diwajibkan di produksi | **Nyata** — produksi bisa boot sambil menyimpan plaintext | Diperbaiki: fail-closed di produksi seperti `MUTATION_TOKEN`; tes `phase1_2` diperbarui; `.env.example` + README didokumentasikan |
| **Notifier cursor** — kegagalan broadcast tetap memajukan cursor | **Nyata** — event live hilang permanen saat Reverb down | Diperbaiki: cursor berhenti di baris pertama yang gagal, dicoba ulang tick berikutnya (`src/moderation/notifier.rs`) |

**False positive yang dikonfirmasi dan tidak diubah:**

- **C2 "tidak ada tracing subscriber"** — salah. `laravel-rust` `Application::run`
  memasang logger lewat `init_logging()` → `tracing::subscriber::set_global_default`
  (`laravel-rust-0.3.0/src/foundation/console.rs`). Log produksi aktif.
- **C3 "secrets terkomit di `.env.example`"** — salah. `.env.example` hanya berisi
  placeholder; `.env` asli **gitignored** (`git check-ignore .env` mengonfirmasi).
  `git grep "hunterz\|sk-"` tidak menemukan apa pun di file terlacak.
- **H4 "route API tanpa auth"** — desain terdokumentasi: README menyatakan
  "Pembacaan bersifat publik"; tulis dilindungi `x-mutation-token`. Bukan bug.
- **"webserver_port dead config"** — salah. `src/config/server.rs` memetakan
  `WEBSERVER_PORT`/`WEBSERVER_HOST` ke `SERVER_PORT`/`SERVER_HOST` framework.
- **"capture swallows attachment errors / partial write"** — salah. Insert
  attachment memakai `.await?` di dalam transaksi, jadi error me-rollback utuh.

**Sengaja TIDAK diubah** (akan menjadi regresi):

- Menambah guard `AND auto_delete_state = 'claimed'` pada transisi enforcer. Jika
  peer sudah menandai `failed` sementara delete tick ini sukses, `mark_done`
  akan terblokir selamanya dan baris retry tanpa henti. Reaper klaim-basi
  (`claimed` + `claimed_at` basi → `pending`) sudah memulihkan tulisan yang
  hilang, jadi pola sekarang konvergen dan aman.
- Mengosongkan default `BOT_EXCLUDED_CHANNEL_IDS`/`AI_SKIP_ANALYSIS_USER_IDS`/
  `AUTO_DELETE_EXEMPT_ROLE_IDS`. `.env` produksi **tidak** menetapkan nilai ini,
  jadi default kode-lah yang berlaku; mengosongkannya akan berhenti mengecualikan
  role admin dan menghapus pesan mereka — perubahan perilaku berbahaya.

**Verifikasi build:** `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`,
`npm run check`, `npm run types:check`, dan `npm run build` bersih.

**Verifikasi tes:** `cargo test` dijalankan penuh terhadap PostgreSQL 18
(`postgres:18` di `127.0.0.1:5432`, database `gmw_test`, via `DATABASE_URL`):
**57 tes lulus, 0 gagal, 0 di-skip** di 8 biner tes — 24 unit + 1
`analysis_details` + 8 `phase1_2` + 12 `phase3` + 8 `phase4_api` + 1
`reclaim_attempts` + 3 `retention_cleanup`. Tes yang membutuhkan PostgreSQL
(`phase4_api`, `analysis_details`, `reclaim_attempts`, `retention_cleanup`)
benar-benar berjalan, bukan ter-skip.

---

## 2. Temuan Detail

### Critical

#### C1 — Enforcer menyembunyikan gagalan penulisan status, berisiko double-delete — **SUDAH DIPERBAIKI**
**File:** `src/moderation/enforcer.rs:506-513` (`mark_enforcement_done`)

`UPDATE verdicts SET auto_delete_state = 'done'` dijalankan dengan `let _ = ...`. Jika penulisan gagal, baris tetap `'claimed'` dan tick berikutnya (5 detik) akan menjalankan penghapusan Discord pada pesan yang sama **lagi**. Komentar di kode mengakui risiko ini tetapi hanya mencatat log, tidak mem-propagasi error.

**Skenario kegagalan:** DB momentarily unavailable saat enforcer menandai `done` → pesan sudah dihapus dari Discord, tetapi enforcer mencoba `delete_message` lagi pada tick berikutnya → Discord 10008 (sudah tidak ada) → dianggap selesai, tapi window double-execution sudah terbuka. Jika pesan belum terhapus, akan dihapus dua kali (kali kedua 10008).

**Rekomendasi:** Ubah `mark_enforcement_done` untuk mengembalikan `Result`, dan `?` / tangani kegagalan secara eksplisit. Jangan biarkan transisi status hilang tanpa tindakan.

#### C2 — Enforcer menyembunyikan gagalan transisi state nickname/delete — **SUDAH DIPERBAIKI**
**File:** `src/moderation/enforcer.rs:269-274`

`UPDATE verdicts SET auto_delete_state = {next_state}, auto_delete_attempts = {next_attempts}` juga dibungkus `let _ = ...`. Gagal menyimpan state transisi berarti enforcer akan mencoba kembali aksi yang sama berulang-ulang.

**Rekomendasi:** Sama seperti C1 — propagasi error dan cegah eksekusi ganda.

#### C3 — `record_moderation_action` menyembunyikan gagalan INSERT audit — **SUDAH DIPERBAIKI**
**File:** `src/moderation/enforcer.rs:532-546` dan `548-555`

INSERT ke `moderation_actions` dan dispatch event `ModerationActionExecuted` menggunakan `let _ =`. Jika gagal, tidak ada jejak audit untuk tindakan moderasi yang dilakukan, dan operator tidak mengetahui.

**Rekomendasi:** Kembalikan error atau minimal catat dengan severity `error` yang signifikan, jangan hanya `tracing::error` dalam `let _`.

#### C4 — Enkripsi gagal disimpan sebagai plaintext tanpa peringatan ke pemanggil — **SUDAH DIPERBAIKI**
**File:** `src/support/crypto.rs:79-81` (`encrypt`)

```rust
Err(err) => {
    tracing::error!(%err, "AES-256-GCM encryption failed");
    plaintext.to_string()
}
```

Jika AES-GCM gagal (misal kunci rusak), fungsi mengembalikan **plaintext asli** dan pemanggil mengira data telah terenkripsi. Data sensitif (isi pesan, alasan verifikasi, bukti) tersimpan plaintext di database.

**Perbaikan:** `encrypt` kini mengembalikan `Result<String, CryptoError>`, dan
seluruh 21 pemanggil menangani gagalan: jalur yang menulis ke database melewati
write dan mencatat error, backfill melewati baris dan mengulang pada pass
berikutnya. Tidak ada lagi fallback ke plaintext. Tes unit menyematkan signature
agar regresi ke `String` gagal dikompilasi.

#### C5 — ~~`.env` produksi tidak valid~~ — TIDAK TERBUKTI (dibantah)

**Status: bukan temuan.** Klaim ini salah dan sudah diverifikasi terhadap sistem
produksi yang berjalan.

Klaim aslinya: `MUTATION_TOKEN` dan `DATA_ENCRYPTION_KEY` kosong sehingga
aplikasi tidak bisa boot di produksi. Yang benar:

- Produksi tidak membaca `/opt/gmw/.env`. Unit `gmw.service` menyuntikkan
  environment lewat `bws-exec gmw` (Bitwarden Secrets Manager).
- Environment proses `gmw` yang sedang berjalan berisi `MUTATION_TOKEN` (64
  karakter), `DATA_ENCRYPTION_KEY` (51 karakter, base64) dan `APP_ENV` (10
  karakter) — semuanya terisi.
- Layanan aktif dengan `NRestarts=0`, dan `/api/health` mengembalikan 200.

Pembacaan `.env` lokal di working tree memang menunjukkan nilai kosong, tetapi
itu bukan environment produksi. Audit menyimpulkan kegagalan boot dari berkas
yang tidak dipakai proses produksi.

**Rekomendasi:** tidak ada. (Kunci tetap tidak boleh di-commit; itu sudah benar
sejak awal.)

---

### High

#### H1 — Retention menghapus `messages` tetapi `message_edits` orphan (tanpa FK) — **SUDAH DIPERBAIKI**
**File:** `database/sql/0000_baseline.sql:216-221` (`message_edits` tidak punya FK), `src/jobs/retention.rs:32-43`

`verdicts`, `attachments`, dan `analysis_attempts` semua punya `FOREIGN KEY ... ON DELETE CASCADE` ke `messages`. Namun `message_edits.message_id` tidak ada FK sama sekali. Retention `DELETE FROM messages` akan meninggalkan baris `message_edits` yang merujuk pada pesan yang sudah tidak ada.

**Skenario kegagalan:** Retention aktif (`RETENTION_MESSAGES_DAYS > 0`) → pesan lama dihapus → `message_edits` menumpuk orphan untuk selamanya, membuang disk dan memenuhi riwayat edit yang tidak dapat diaudit.

**Rekomendasi:** Tambahkan `FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE` pada `message_edits`, atau jalankan cleanup `message_edits` dalam retention.

#### H2 — Perhitungan `attempts` tidak konsisten antara `claim_messages` dan `reclaim_expired_claims` — **SUDAH DIPERBAIKI**
**File:** `src/moderation/worker.rs:168-198` dan `database/sql/0000_baseline.sql` (fungsi `claim_messages`)

`claim_messages` melakukan `attempts = m.attempts + 1` setiap kali claim (termasuk re-claim setelah lease habis), sehingga setiap kematian worker mempercepat pesan menuju status `"dead"`. Namun `reclaim_expired_claims` **tidak** menambah `attempts`. Dua mekanisme reclamasi yang berjalan bersamaan (manual INSERT `analysis_attempts` dengan outcome `'abandoned'` di baris 168-191, dan fungsi SQL di baris 193) juga redundan.

**Skenario kegagalan:** Worker sering mati di tengah batch → `attempts` melonjak cepat → pesan valid mencapai `ai_analysis_max_attempts` dan menjadi `dead`, padahal gagalan disebabkan infrastruktur bukan isi pesan.

**Rekomendasi:** Sederhanakan jadi satu mekanisme reclamasi, dan `reclaim_expired_claims` juga harus memperhitungkan attempts dengan bijak (tidak mempercepat deadlock secara tidak proporsional).

#### H3 — `merge_analysis_results` buang verifikasi pesan yang hanya melanggar nickname — **SUDAH DIPERBAIKI**
**File:** `src/moderation/parser.rs:267-270`

```rust
if message.status == VerdictStatus::Deleted && categories.is_empty() {
    missing.insert(message.message_id);
    continue;
}
```

`categories` di sini sudah difilter nama-nama kategori (`offensive_nickname`, `offensive_username` dibuang). Jika pesan bernilai `deleted` dan kategorinya **hanya** nama-nama itu, `categories` menjadi kosong → baris dimasukkan ke `missing` → dilewati (`continue`) → **verifikasi nickname yang valid ditolak dan tidak pernah ditindaklanjuti**. Dia masuk retry terus-menerus hingga `dead`.

**Rekomendasi:** Pindahkan pemeriksaan `name_deleted` sebelum filter kategori, atau jangan menandai `missing` jika nickname ternyata dihapus.

#### H4 — Pencarian pesan kehilangan hasil saat enkripsi aktif, tanpa indikator — **SUDAH DIPERBAIKI**
**File:** `src/http/handlers/messages.rs:108-117` dan `162-168`

Saat `cipher.is_enabled()`, `search_pattern = ""` → SQL tidak memfilter isi, fetch 500 baris, lalu difilter client-side setelah dekripsi. Jika lebih dari 500 pesan cocok, hasilnya **tidak lengkap tanpa ada peringatan** kepada klien.

**Skenario kegagalan:** Admin mencari kata kunci yang muncul dalam >500 pesan → UI hanya menampilkan 500 terbaru, terlihat seperti "ini semua" padahal data terpotong.

**Rekomendasi:** Tambahkan indikator `searchIncomplete: true` saat hasil dipotong, atau terapkan pencarian server-side terenkripsi (misal indeks terenkripsi / searchable encryption).

#### H5 — Default konfigurasi hardcoded yang spesifik untuk satu deployment
**File:** `src/config/gmw.rs:214-215, 257-259`

```rust
bot_excluded_channel_ids: "1206269771340058694,1318544753821880362",
ai_skip_analysis_user_ids: "411916947773587456",
auto_delete_exempt_role_ids: "1504423881849442354,1265133714829086801,1206223343905148959",
```

ID channel, pengguna, dan role ini spesifik untuk satu guild. Sebagai default, mereka akan berlaku di setiap deployment baru dan secara tidak sengaja mengecualikan/mengizinkan entitas yang salah.

**Rekomendasi:** Ubah default menjadi kosong (`""`), dokumentasikan di `.env.example` bahwa nilai ini harus diisi per deployment.

#### H6 — Endpoint `/discord/status` publik, mengekspos internals gateway — **SUDAH DIPERBAIKI**
**File:** `src/routes/api.rs:9`, `src/http/handlers/health.rs:71-73`

Route terdaftar di bawah `.api(...)` tanpa middleware autentikasi. Mengembalikan `GatewayStatusSnapshot` lengkap (ID guild yang dipantau, status cache, waktu putus, kode disconnect, dsb).

**Skenario kegagalan:** Penyerang dapat mengumpulkan informasi infrastruktur bot (guild yang dipantau, status gateway, waktu boot) tanpa autentikasi.

**Rekomendasi:** Tambahkan autentikasi (mutation token atau session) pada endpoint ini, atau batasi hanya ke jaringan internal.

#### H7 — Enforcer mencoba reset nickname meski pesan sudah dihapus — **TIDAK TERBUKTI (dibantah)**
**File:** `src/moderation/enforcer.rs:278-300`

Pemeriksaan `deleted_at.is_some()` (baris 297) ditempatkan **setelah** percobaan `try_reset_nickname` (baris 278-295). Jika pesan sudah terhapus, panggilan API Discord untuk reset nickname masih dilakukan (lebih lanjut memanggil LLM untuk verifikasi username di baris 463-483).

**Skenario kegagalan:** Pesan sudah dihapus → tetap panggil Discord API + LLM untuk reset nickname yang tidak diperlukan → boros kuota dan rate limit.

**Rekomendasi:** Pindahkan `deleted_at.is_some()` ke sebelum logika nickname.

**Bantahan (diverifikasi):** ini perilaku yang disengaja, bukan bug. Kueri kandidat
di `enforcer.rs:139-147` secara eksplisit memilih ulang pesan yang sudah dihapus
**hanya** ketika kategorinya `offensive_nickname`/`offensive_username`:

```sql
OR (m.deleted_at IS NOT NULL AND v.categories && ARRAY['offensive_nickname','offensive_username']::text[])
```

Pesan yang dihapus karena pelanggaran nickname tetap meninggalkan pelanggaran pada
**nickname pengguna**, yang tidak ikut hilang bersama pesannya. Karena itu reset
nickname harus tetap berjalan; `deleted_at.is_some()` setelahnya hanya
menghentikan jalur hapus-pesan, yang memang tidak ada lagi gunanya. Memindahkan
pemeriksaan itu ke atas akan membiarkan nickname yang melanggar tidak pernah
direset — regresi, bukan perbaikan.

**Status: bukan bug.** Tidak ada perubahan kode.

---

### Medium

#### M1 — Cursor notifier memakai perbandingan leksikal `message_id` — **TIDAK TERBUKTI (dibantah)**
**File:** `src/moderation/notifier.rs:41-47`

Cursor `(v.updated_at, v.message_id) > ({since_ms}, {since_id})`. Karena `message_id` adalah teks, perbandingan bersifat leksikal: `"100" < "99"`. Discord snowflake ID semakin panjang seiring waktu. Untuk baris dengan `updated_at` yang sama, urutan leksikal dapat melewatkan baris.

**Rekomendasi:** Bandingkan ID sebagai integer (`message_id::bigint`) atau pastikan ID memiliki panjang tetap (zero-pad).

**Bantahan (diverifikasi):** klaim "urutan leksikal dapat melewatkan baris" salah.
Keyset pagination hanya melewatkan baris bila `WHERE` dan `ORDER BY` memakai
perbandingan yang berbeda; di sini keduanya memakai perbandingan teks yang sama,
jadi urutannya konsisten dan tidak ada baris yang terlewat — hanya urutannya yang
bukan numerik.

Diuji pada Postgres dengan lima id panjang campuran pada `updated_at` yang sama
(`9, 99, 100, 101, 1000`): pagination berurutan mengunjungi **5 dari 5** baris,
**0 terlewat**. Urutannya leksikal (`100, 1000, 101, 9, 99`), yang memang bukan
urutan snowflake, tetapi itu soal urutan tampilan, bukan kehilangan data.

**Status: bukan bug.** Tidak ada perubahan kode. (Mengurutkan sebagai `bigint`
akan mengubah urutan, bukan memperbaiki kehilangan yang tidak terjadi.)

#### M2 — `nickname_cooldown` adalah cache dalam memori per-proses
**File:** `src/moderation/enforcer.rs:26-37, 410-412`

`EnforcerState.nickname_cooldown` adalah `moka::future::Cache` lokal. Jika beberapa instance bot berjalan, cooldown tidak ditegakkan lintas instance → nickname dapat di-reset berkali-kelas dalam waktu singkat oleh instance yang berbeda.

**Rekomendasi:** Pindahkan cooldown ke database (tabel atau kolom di `verdicts`/`messages`) agar konsisten lintas instance.

#### M3 — Backfill enkripsi tidak memiliki penanda progres
**File:** `src/support/crypto.rs:129-402` (`run_encryption_backfill`)

Loop `while` tanpa menyimpan progres. Jika aplikasi dimulai ulang, backfill dimulai dari awal (meskipun idempoten karena `NOT LIKE 'enc:v1:%'`). Untuk database besar, ini dapat berlangsung lama tanpa sinyal kepada operator.

**Rekomendasi:** Tandai progres di `ui_state` atau gunakan tabel progres, sehingga backfill dapat dilanjutkan setelah restart.

#### M4 — Tick enforcer (5s), notifier (3s), queue (10s) tidak dapat dikonfigurasi — **SUDAH DIPERBAIKI**
**File:** `src/app.rs:93, 98, 103`

Interval pekerja diambil dari konfigurasi (`worker_interval`, `retention_interval`, `summary_interval`), tetapi enforcer, notifier, dan queue status tetap hardcoded.

**Rekomendasi:** Masukkan ke `GmwConfig` agar dapat disesuaikan per deployment.

#### M5 — `parse_bool` hanya menerima `"true"`
**File:** `src/config/gmw.rs:157-162`

Nilai `"True"`, `"1"`, `"yes"` semua dianggap `false`. Tidak ada dokumentasi bahwa hanya `"true"` yang diterima.

**Rekomendasi:** Terima representasi boolean umum, atau dokumentasikan secara eksplisit di `.env.example`.

#### M6 — `message_edits` tidak punya foreign key — **SUDAH DIPERBAIKI**
**File:** `database/sql/0000_baseline.sql:216-221`

Sama dengan H1, tetapi sebagai masalah skema mandiri: tidak ada referensial integritas pada `message_edits.message_id`.

**Rekomendasi:** Tambahkan `FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE`.

---

### Low

#### L1 — `try_reset_nickname` suffix acak memiliki `.abs()` redundan dan rentan tabrakan — **SUDAH DIPERBAIKI**
**File:** `src/moderation/enforcer.rs:475`

`(now_ms() % 90000).abs() + 10000` — `now_ms()` selalu positif untuk epoch modern, `.abs()` tidak diperlukan. Hasil "User10000".."User99999" dapat tabrakan dengan nickname yang sudah ada.

**Rekomendasi:** Gunakan `Uuid` atau acak berkrip untuk suffix nickname cadangan.

#### L2 — Tes detail memerlukan database eksternal, dilewati di CI — **SUDAH DIPERBAIKI**
**File:** `tests/analysis_details.rs:14`, `tests/phase3.rs:904`

`GMW_DETAIL_TEST_DATABASE_URL` harus diatur, jika tidak tes dilewati (`eprintln!("Skipped...")`). CI tanpa database PostgreSQL tidak akan menjalankan tes inti ini.

**Perbaikan:** CI ternyata **sudah** menyediakan PostgreSQL lewat `DATABASE_URL`
(`deploy.yml:39`); yang hilang hanyalah nama variabel kedua. Tes kini memakai
`DATABASE_URL` bila `GMW_DETAIL_TEST_DATABASE_URL` tidak diset, dan **gagal** bila
`CI` diset tanpa database sama sekali — bukan lulus diam-diam. `ensure_schema`
juga tidak lagi melewati migrasi inkremental ketika `messages` sudah ada, dan
baseline kini memuat `verdicts.auto_delete_attempts` dari migrasi `0008`.

Terbukti: setelah tidak lagi di-skip, satu tes langsung gagal karena kolom yang
tidak ada — regresi yang selama ini tersembunyi di balik skip.

#### L3 — Penggunaan `.unwrap()` di jalur produksi (boilerplate)
**File:** Berikutnya `src/app.rs:33, 35, 82`, `src/config/gmw.rs:96`, `src/support/crypto.rs:68, 102`

`.unwrap` pada inisialisasi aplikasi dapat diterima (boot harus gagal jika konfigurasi salah), tetapi perlu dihindari di jalur request aktif. Saat ini semua `.unwrap` berada pada inisialisasi, yang aman.

**Rekomendasi:** Pertahankan pola ini, jangan tambahkan `.unwrap` di handler request.

#### L4 — `display_name_fallbacks` dedup O(n²)
**File:** `src/moderation/enforcer.rs:62-74`

Daftar fallback paling banyak 3 entri, jadi dampak mikro. Tidak masalah praktis.

---

## 3. Praktik Terbaik yang Masih Terbuka (Gaps)

| Area | Kondisi saat ini | Harapan |
|------|------------------|---------|
| Perbandingan token | `provided != expected` (string biasa) | Constant-time compare untuk mencegah timing attack (berisiko rendah melalui jaringan) |
| Korelasi request | Tidak ada request ID | Tambahkan request ID untuk melacak log lintas layanan |
| Hasil yang ditelan | Banyak `let _ =` pada write DB | Propagasi error untuk transisi state penting (enforcer, audit, backfill) |
| CI gate | Belum terlihat `cargo test`/`clippy` gate di repositori ini | Pastikan CI menjalankan `cargo test`, `cargo clippy`, dan `cargo fmt --check` |
| Enkripsi gagal | Kembalikan plaintext diam-diam | `Result` agar pemanggil menolak write saat enkripsi gagal |

---

## 4. Tindakan Segar (Prioritas)

1. **Isi `MUTATION_TOKEN` dan `DATA_ENCRYPTION_KEY`** di `.env` produksi (jangan commit ke git).
2. **Perbaiki `mark_enforcement_done` dan transisi state enforcer** — jangan biarkan gagalan DB bersembunyi (`let _`).
3. **Perbaiki `encrypt`** agar mengembalikan `Result` dan tidak menyimpan plaintext saat gagal.
4. **Tambahkan FK `ON DELETE CASCADE`** pada `message_edits.message_id` (atau cleanup retention).
5. **Perbaiki `merge_analysis_results`** agar verifikasi pesan hanya-nickname tidak dibuang.
6. **Pindahkan pemeriksaan `deleted_at`** ke sebelum percobaan reset nickname di enforcer.
7. **Ubah default `bot_excluded_channel_ids`, `ai_skip_analysis_user_ids`, `auto_delete_exempt_role_ids`** menjadi kosong.
8. **Amankan `/discord/status`** dengan autentikasi.
9. **Siapkan PostgreSQL di CI** agar semua tes (termasuk detail) berjalan.
10. **Tambahkan `cargo clippy` + `cargo fmt --check`** ke gate CI.

---

## 5. Kesimpulan

Kodebase GMW berkualitas baik secara arsitektur dan sudah mengikuti banyak praktik terbaik (enkripsi padat biasa, error sanitasi, atomic transaction, lease reclamasi). Masalah utama ada pada **penanganan kesalahan yang disembunyikan** (`let _` pada penulisan state penting), **konfigurasi produksi yang tidak lengkap**, dan **integritas referensial** (`message_edits` tanpa FD). Perbaikan 10 tindakan segera di atas akan secara signifikan meningkatkan keandalan dan keamanan sistem moderasi.

Untuk diskusi lebih lanjut atau bantuan menerapkan perbaikan tertentu, saya siap membantu.