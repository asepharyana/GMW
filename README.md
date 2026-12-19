# GMW — Guild Moderation Watcher

![GMW — Guild Moderation Watcher](public/og-image.png)

Watcher moderasi untuk satu guild Discord yang di-host sendiri: menangkap setiap
pesan (beserta bukti di sekitarnya), menilai tiap pesan terhadap kebijakan
tertulis dengan LLM, menghapus yang melanggar, dan menampilkan semuanya di
dashboard.

**Live:** <https://gmw.asepharyana.my.id>

Satu proses Rust, satu database PostgreSQL, dan satu server realtime Reverb.
HTTP dashboard, capture Discord, dan worker moderasi berjalan di satu binary
(`src/main.rs` → `src/lib.rs`).

```
┌──────────────────────────── GMW (satu proses) ────────────────────────────┐
│                                                                          │
│  Discord ──► capture ──► messages (ai_status = 'pending')                 │
│              │                                                           │
│              │        worker: claim_messages() lease ──► prompt + policy  │
│              │                                        │                  │
│              │                                        ▼                  │
│              │                              LLM (OpenAI-compatible)      │
│              │                                        │                  │
│              │                                        ▼                  │
│              │                              verdicts (clean|deleted|error) │
│              │                                        │                  │
│              │              verdict notifier ──► Reverb ──► dashboard     │
│              │                                        │                  │
│              └──── auto-delete enforcer (poll verdicts) ──► Discord delete │
│                                            │                             │
│                                            └──► moderation_actions (audit)│
└──────────────────────────────────────────────────────────────────────────┘
```

Dua sifat yang menjadi dasar seluruh desain:

- **Capture tidak pernah menunggu model.** Pesan masuk antrean hanya dengan
  ditulis ke Postgres dengan `ai_status = 'pending'`. Worker mengambil baris
  dengan lease berbatas waktu (`claim_messages()`), sehingga model yang lambat
  atau mati tidak bisa menghentikan capture, dan worker yang terbunuh di tengah
  batch tidak kehilangan apa pun — worker lain atau boot berikutnya mengambil
  alih lease itu.
- **Dashboard tidak menyembunyikan outage.** Permukaan HTTP start lebih dulu dan
  kegagalan di capture Discord atau di worker dicatat, bukan fatal: proses yang
  keluar ikut mematikan dashboard, dan dashboard yang mati menyembunyikan fakta
  bahwa moderasi sedang mati. Query yang gagal mengembalikan error ke UI, bukan
  angka nol palsu.

---

## Yang dicatat

Wired di `src/discord/capture.rs`:

| Bagian | Mencatat |
|---|---|
| capture | message create / update / delete, edit, thread, lokasi channel (nama + topik), embed, link preview |
| broadcast | `message_created`, `message_updated`, `message_deleted`, `message_analyzed`, `moderation_action`, `analysis_queue_status` |

Enam event itu adalah seluruh permukaan realtime, karena itulah yang dirender
dashboard.

Capture difilter oleh konfigurasi, dalam tiga tingkat berbeda:

| Env | Efek |
|---|---|
| `EXCLUDED_CHANNEL_IDS` / `EXCLUDED_THREAD_IDS` | tidak pernah disimpan, tidak pernah tampil |
| `AI_SKIP_ANALYSIS_CHANNEL_IDS` / `_THREAD_IDS` / `_USER_IDS` | disimpan (audit), terminal `skipped` sejak INSERT — tidak pernah dinilai, tidak pernah di-claim ulang, tidak tampil di surface mana pun |
| `BOT_EXCLUDED_CHANNEL_IDS` | pesan bot diabaikan di channel itu; deteksi bot tetap aktif di tempat lain |

Thread menyimpan id **parent**-nya di `channel_id`, jadi mendaftarkan sebuah
channel di daftar skip juga mengecualikan setiap thread di bawahnya — tetapi
daftar skip channel tidak bisa menunjuk satu thread berdasarkan id-nya sendiri.
Gunakan `AI_SKIP_ANALYSIS_THREAD_IDS` untuk itu.

---

## Model moderasi

### Dua kolom, dua pertanyaan berbeda

| Kolom | Menjawab |
|---|---|
| `messages.ai_status` | *Di mana ini dalam antrean?* `pending → claimed → analyzed`, plus `retry_wait`, `dead`, `skipped`. Dijaga CHECK constraint di skema. |
| `verdicts.status` | *Apa yang diputuskan hakim?* `clean` \| `deleted` \| `error`. |

`ai_status` tidak pernah membawa hasil. Konsumen yang butuh "dinilai bersih"
versus "belum dinilai" harus join `verdicts` — memfilter `ai_status` untuk
sebuah penilaian membaca kolom yang salah dan mengembalikan kosong.

Tidak ada tingkat severity dan tidak ada tingkat review. `verdicts.status`
**adalah** keputusannya, dan `verdicts.reason` wajib (tidak kosong) setiap kali
status `deleted`, sehingga setiap penghapusan dapat diaudit dan dibanding.
`error` bukan tingkat tengah: artinya model tidak bisa membaca pesan, dan itu
tidak pernah mengizinkan penghapusan.

### Penegakan

Enforcer (`src/moderation/enforcer.rs`) mem-poll `verdicts` setiap 5 detik
(batch terbatas 5 percobaan, `MAX_ATTEMPTS = 5`, `STALE_CLAIM_MS = 60_000`),
tidak pernah worker dan tidak pernah Reverb, sehingga kedua bagian tetap
terpisah: gateway membaca, worker menulis, tidak ada yang menunggu yang lain.

Auto-delete tidak punya dry-run dan tidak punya saklar mati, tetapi punya gerbang:

- `AUTO_DELETE_MIN_CONFIDENCE` (default `0.5`)
- `AUTO_DELETE_ALLOWED_CATEGORIES`, `AUTO_DELETE_EXCLUDED_CHANNEL_IDS`,
  `AUTO_DELETE_EXCLUDED_USER_IDS`, `AUTO_DELETE_EXEMPT_ROLE_IDS`
- verdict `error` tidak pernah layak
- pesan berisi tautan tanpa preview yang ter-resolve tidak dapat dinilai dan
  tidak dihapus
- pesan yang pengirimnya memasang `SUPPRESS_EMBEDS` tidak membawa bukti sama
  sekali dan tidak pernah dihapus, pada confidence apa pun
- pelanggaran nickname mereset nickname alih-alih menghapus pesan ketika bukti
  mendukungnya (`AUTO_NICKNAME_RESET_COOLDOWN_MS`, default 10 menit); ketika
  isi pesan melanggar dengan sendirinya, KEDUANYA ditegakkan — pesan dihapus dan
  nickname direset, masing-masing sebagai baris `moderation_actions` sendiri

### Penegakan mengikuti KATEGORI pelanggaran, bukan opini model

Tindakan yang diterima sebuah verdict DITURUNKAN (`VerdictAction` di
`src/moderation/parser.rs`), dan kelayakan (`is_eligible_for_auto_delete` di
`src/moderation/eligibility.rs`) diputuskan terpisah. Keduanya tidak membaca
field `action` dari model:

- kumpulan kategori yang seluruhnya kategori NAMA (`offensive_nickname`,
  `offensive_username`) ditegakkan pada NAMA — nickname direset, pesan disimpan
- kategori melanggar lainnya ditegakkan pada PESAN — pesan dihapus
- `error` inert: "tidak bisa menilai" bukan bukti, jadi tidak pernah
  mengizinkan penegakan

Model tetap menyebut KATEGORI, yang merupakan penilaian dan di situlah ia dapat
diandalkan; ia tidak lagi memutuskan apa yang terjadi. `verdicts.action` sekarang
adalah catatan hasil turunan, bukan input.

`AUTO_DELETE_EXEMPT_ROLE_IDS` (default role admin dan bot) melewati RESET
NICKNAME saja. Discord menjawab `50013 Missing Permissions` untuk `setNickname`
terhadap member yang top role-nya lebih tinggi dari akun bot, jadi PATCH tidak
dicoba untuk member tersebut — tetapi pengecualian itu tidak mengatakan apa pun
tentang penghapusan, yang membutuhkan `MANAGE_MESSAGES` di channel. Mengikat
penghapusan pada role akan mengecualikan admin server dari moderasi sepenuhnya,
yang justru terbalik: mereka adalah member yang paling mampu menyalahgunakannya.

Setiap percobaan menulis baris `moderation_actions` (`pending` / `executed` /
`failed`) — tabel itu, bukan `messages.deleted_at`, adalah cara mengetahui apa
yang dilakukan bot. `deleted_at` hanya ditulis dari event delete Discord sendiri
dan juga menyala untuk penghapusan moderator; `verdicts.auto_delete_state`
adalah yang menandai bot sebagai penghapus.

### Bukti harus sampai ke prompt

Kelas cacat paling umum di kode ini bukan model buruk — melainkan bukti yang
sudah dicatat, disimpan, dan tidak pernah diinterpolasi ke prompt. Aturan,
contoh, dan kontrak output mesin-terbaca semuanya ada di
`src/moderation/policy.rs` (`MODERATION_SYSTEM_PROMPT`, `VISION_SYSTEM_PROMPT`,
`USERNAME_SYSTEM_PROMPT`, `POLICY_VERSION = "v2.0-rust"`).

Saat menambah sumber bukti baru, ikuti bentuk yang sudah ada: catat ke
`metadata`, tambahkan helper `format*ForPrompt` di sebelah helper capture→prompt
lainnya, **pilih kolomnya di query claim**, interpolasi, lalu tambahkan blok
aturan di `policy.rs` — kemudian uji pada *prompt*-nya, karena unit test pada
formatter saja bisa lolos sementara fiturnya tetap inert.

---

## Struktur repositori

```
src/
  main.rs                        entry process (mimalloc allocator)
  lib.rs                         daftar modul
  app.rs                         komposisi runtime, routing, tick terjadwal
  config/                        GmwConfig + section, semuanya dari env
  discord/                       gateway handler, capture, metadata, health, welcome
  moderation/                    worker, parser, policy, eligibility, enforcer, notifier, vision
  ai/                            client LLM, chatbot, ringkasan user
  http/                          handler API + Inertia, middleware
  jobs/                          monitor, retention, upload attachment
  routes/                        web, api, channels
  support/                       crypto (AES-256-GCM), cursor, public error, metrics, local time
database/migrations/             0001_baseline … 0003_message_edits_cascade
resources/
  js/app.tsx                     entry Inertia
  js/layouts/Shell.tsx           kerangka rail + topbar + asisten
  js/pages/                      Dashboard, Messages, Moderation, Error
  js/lib/navigation.ts           satu-satunya sumber kebenaran nav
  css/app.css                    seluruh stylesheet
  views/app.html                 template Inertia
infra/systemd/                   dua unit yang dipasang deploy
scripts/                         deploy-direct, reset-data, release-notes-writer
tests/                           suite Rust (phase1_2, phase3, phase4_api, analysis_details)
```

Deployment punya tepat tiga bagian, dan tidak ada yang berupa container:

```
browser -> Cloudflare -> Caddy :443 (TLS) -> :4001 gmw | :8080 gmw-reverb (/app/*)
                              unit systemd: gmw, gmw-reverb
```

Tidak ada Docker, docker-compose, nginx, maupun image registry di repo ini.
`infra/` hanya berisi unit systemd; blok situs Caddy tinggal di repo
`asepharyana/infra` (`infra/caddy/Caddyfile.prod`) karena Caddy melayani setiap
aplikasi di host itu, bukan hanya yang ini.

Aturan dependensi: `app → handlers → support`. `support` tidak mengimpor handler
atau komposisi aplikasi. Kontrak lintas fitur tinggal di `support/`.

---

## Dashboard

Tiga tujuan. `navItems` di `resources/js/lib/navigation.ts` adalah satu-satunya
sumber kebenaran — rail dan dock mobile sama-sama membacanya.

| Route | Isi |
|---|---|
| `/dashboard` | kesehatan moderasi guild, aktivitas, channel teratas |
| `/messages` | arsip pesan dengan status verdict dan antrean |
| `/moderation` | verdict, tindakan penegakan, tren, coverage |

Router backend: `dashboard`, `messages`, `moderation`, `chatbot`, `config`,
`uiState`. Pembacaan bersifat publik. `chatbot.clearHistory` dibatasi oleh actor
id opaque per-browser; `uiState.update` membutuhkan header `x-mutation-token`
(`src/http/middleware/mutation_guard.rs`) dan karena itu **tidak dapat dipanggil
dari browser** — endpoint itu ada untuk operator yang memegang token.

Realtime: capture menyiarkan ke Reverb, browser berlangganan channel `gmw`,
notifier mem-poll `verdicts` sehingga badge diperbarui langsung, dan tick
queue-status mendorong snapshot antrean yang dirender ribbon dan pulse topbar.

---

## Memulai

Kebutuhan: Rust 1.99+, Node 22, PostgreSQL.

```bash
cp .env.example .env               # isi nilai yang dibutuhkan
cargo run -- migrate               # jalankan migrasi
npm install
npm run dev                        # server (nodemon) + reverb + vite
```

`.env` di-gitignore. Semua yang seharusnya ada didokumentasikan di
`.env.example`; nilai produksi tinggal di secret, bukan di file.

Konfigurasi minimum untuk boot:

| Var | Alasan |
|---|---|
| `DISCORD_TOKEN` | wajib — capture client tidak bisa start tanpa itu |
| `MONITOR_GUILD_ID` | guild yang dipantau |
| `DATABASE_URL` | wajib |
| `AI_LLM_API_KEY` | **wajib** — gateway menolak start tanpa kredensial LLM. Tidak ada saklar on/off untuk moderasi: env yang setengah terpasang tidak boleh meninggalkan antrean diam-diam tanpa moderasi, yang tidak bisa dibedakan dari "tidak ada yang melanggar" |
| `MUTATION_TOKEN` | **wajib di produksi** (≥16 karakter) — secret operator untuk `x-mutation-token` |
| `DATA_ENCRYPTION_KEY` | **wajib di produksi** — 64-char hex atau base64(32 byte). Tanpa itu, `DataCipher` menyimpan isi pesan, alasan verdict, dan ringkasan sebagai plaintext, jadi produksi menolak boot alih-alih menyimpan data tanpa enkripsi |

Migrasi dijalankan lewat perintah `migrate` (`cargo run -- migrate`), bukan
otomatis saat boot.

Port — perhatikan ini sebelum men-debug dashboard kosong:

| Di mana | Port |
|---|---|
| HTTP/WS backend (`WEBSERVER_PORT`) | **4001** |
| Reverb (`REVERB_PORT`) | `8080`, diproksi Caddy di `/app/*` |
| Vite dev server | `5173` |
| Caddy | `443` adalah pintu publik: `/api/*` dan `/app/*` ke backend/reverb, sisanya ke aset |

---

## Verifikasi

Gate yang harus exit 0:

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
npm run check            # format + lint + type
npm run types:check
npm run build
```

`npm run check` dan `npm run types:check` juga dijalankan di CI, dan `npm run
check` kini menjadi bagian dari `deploy.yml` — gate yang tidak dijalankan deploy
bukan gate.

### Tes

Suite Rust ada di `tests/`. Tes yang membaca database memakai `DATABASE_URL` dan
**membangun skemanya sendiri**: `app::testing::ensure_schema` menerapkan
`database/sql/0000_baseline.sql` bila tabel belum ada, dijaga advisory lock
Postgres supaya beberapa binary tes yang berjalan paralel tidak saling balap.
Artinya database kosong sudah cukup, dan CI (yang hanya menyediakan
`postgres:18` tanpa langkah migrasi) menjalankan suite yang sama dengan lokal:

```bash
DATABASE_URL=postgres://postgres:verify@127.0.0.1:55432/gmw_verify cargo test
```

`tests/phase4_api.rs` memuat regresi untuk endpoint aktivitas dan tren moderasi:
jumlah bucket harus tepat sama dengan `days` yang diminta, setiap bucket
berurutan satu hari, dan tren menghasilkan satu baris per hari per status.

---

## Deployment

CI adalah jalur deploy. `.github/workflows/deploy.yml` berjalan pada setiap push
ke `main`: test → build → kirim ke VPS, restart service, dan gagalkan langkah
jika backend tidak aktif sesudahnya. `.github/workflows/ci.yml` menjalankan
pemeriksaan yang sama pada pull request dan push ke branch lain — ia adalah gate
di depan deploy.

Definisi service ada di `infra/systemd/`:

| Unit | Peran |
|---|---|
| `gmw` | HTTP/API + capture Discord + worker moderasi; env dari Bitwarden via `bws-exec gmw` |
| `gmw-reverb` | server realtime Reverb |

Tidak ada unit proxy. Caddy di host menutup TLS dan merutekan `/api/*` dan
`/app/*` ke backend/reverb, sisanya ke aset. Blok situsnya dilacak di repo
`asepharyana/infra` pada `infra/caddy/Caddyfile.prod` dan dipasang oleh workflow
repo itu sendiri — mengeditnya di sini tidak mengubah apa pun.

Secret runtime tidak ada di disk: `bws-exec gmw` mengambil env aplikasi dari
Bitwarden Secrets Manager pada setiap start. Jangan mengedit env di server
secara manual — merotasi nilai berarti mengubah secret dan me-restart unit.

Deploy **tidak pernah menyentuh data runtime**. Ia build, mengganti symlink
release, me-restart unit, dan membiarkan setiap baris tetap di tempatnya;
migrasi dijalankan terpisah dan melewati apa yang sudah tercatat di ledger.

Menghapus data adalah operasi manual terpisah — destruktif, tanpa undo:

```bash
scripts/reset-data.sh --dry-run   # daftar tabel dan jumlah barisnya
scripts/reset-data.sh             # migrate:fresh --force, lalu restart unit
```

Database kosong tetap merupakan keadaan yang harus dirender setiap view — host
baru mulai kosong, dan `guilds = []` dengan `monitorGuildId` dari env adalah
normal — tetapi itu bukan lagi sesuatu yang dihasilkan deploy.

---

## Observabilitas

- **Log** — `tracing` dengan level dari `LOG_LEVEL`.
- **Metrics** — `/api/metrics` pada port backend: registry prometheus plus gauge
  pipeline milik proses ini, digabung menjadi satu dokumen Prometheus.
- **Health** — `/api/health` memeriksa `SELECT 1`; error driver dicatat ke log dan
  diringkas menjadi `database_unreachable` di body, tidak di-echo mentah.

### Diagnosis cepat

| Gejala | Lihat di sini |
|---|---|
| Hasil "hilang" dari dashboard | hampir tidak pernah kehilangan data. Query join yang dibaca dashboard (`messages ⨝ verdicts` dengan `ai_status = 'analyzed'`), lalu log worker untuk `claimed-batch` berulang dengan id sama dan `avgWaitMs` naik — itu kelaparan antrean, bukan kehilangan |
| Antrean analisis kosong | `claim_messages()` hanya mengambil baris dengan `deleted_at IS NULL`, jadi pesan yang dihapus di Discord saat masih pending memang dilewati, bukan macet. Retensi (`RETENTION_MESSAGES_DAYS`, default `0` = mati) menghapus baris kedaluwarsa langsung, bukan menandainya |
| Verdict terbaca ngawur | bukti yang tidak pernah sampai ke prompt. Urutannya: apakah kolomnya ada di SELECT claim, apakah formatter punya pemanggil, apakah diinterpolasi ke body prompt |
| Semua kembali `clean` | penulisnya, bukan prompt — periksa apa yang diikat ke `verdicts.status`, bukan apa yang dikatakan model |
| Bot tidak menghapus apa pun | hitung baris audit: `SELECT count(*) FROM moderation_actions`. Fitur yang belum pernah menghasilkan baris berarti belum bekerja |
| Config panic saat start | `GmwConfig::from_env` menolak boot bila `NODE_ENV=production` dan `MUTATION_TOKEN` hilang atau kurang dari 16 karakter; secret yang hilang membuat unit crash-loop |

---

## Invarian desain

Jangan dibatalkan tanpa argumen yang menjawab mengapa ini diperkenalkan:

1. **Satu kolom keputusan.** `verdicts.status` adalah seluruh penilaian. Jangan
   menambahkan kembali `severity`, `recommended_action`, atau field kedua yang
   mengodekan keputusan sama — dua field untuk satu keputusan itulah yang
   memaksa sebuah fungsi arbitrase ada pertama kali. `reason` berbeda jenis: ia
   adalah bukti tentang sebuah penghapusan, bukan verdict pesaing.
2. **Antrean adalah database.** Tidak ada `Map` in-process, scheduler, atau
   cooldown yang boleh menjadi load-bearing. Kebenaran ditegakkan oleh
   `claim_messages()` dan trigger deferred, bukan oleh alur kontrol di
   `worker.rs`.
3. **Pesan yang tidak bisa dibaca tidak pernah dihapus otomatis**, pada
   confidence apa pun — termasuk `SUPPRESS_EMBEDS` dan tautan yang preview-nya
   tidak pernah ter-resolve Discord. Model yang diberi input kosong tetap
   mengeluarkan verdict dengan yakin.
4. **Nama dan riwayat adalah referensi, bukan penggerak verdict.** Prompt
   mengatakannya eksplisit: verdict lampau di blok riwayat percakapan tidak bisa
   mengubah status, action, score, confidence, atau flags, dan atribut `author`
   bukan isi pesan. Jaga bagian anti-invensi itu tetap utuh saat merombaknya.
5. **Hanya dua disposisi.** Pesan yang harus dinilai ulang dijadwalkan kembali
   dengan batas dan backoff; pesan yang tidak akan pernah dinilai menjadi
   `skipped`. Sengaja tidak ada pelepasan tanpa batas — menambahkannya kembali
   adalah bagaimana enam baris mencapai 3000+ percobaan dan membuat antrean
   kelaparan.
6. **Bukti dirender sebagai atribut `<message>`, bukan elemen saudara**, dan
   degradasi ke `""` per atribut alih-alih ke nilai kosong yang menyatakan
   "channel ini tidak punya tujuan".
7. **System prompt dibangun terakhir** — setelah deskripsi vision dan lookup
   riwayat selesai — karena setiap flag itu adalah bagian dari cache key prompt.
8. **Deploy tidak pernah menyentuh data runtime.** Menghapus data adalah
   `scripts/reset-data.sh` (memanggil `migrate:fresh --force`), dijalankan
   manual, dan ia me-restart unit sendiri.

## Rilis

Setiap push ke `main` dianalisis oleh
[semantic-release](https://semantic-release.gitbook.io/). Prefiks commit
menentukan bump versi — tidak ada yang mengetik nomor versi:

| Commit | Hasil |
|---|---|
| `feat(scope): …` | minor bump |
| `fix(scope): …` | patch bump |
| `BREAKING CHANGE:` di footer | major bump |
| `chore`, `ci`, `docs`, `refactor`, `test`, `build` | patch bump, atau tidak ada rilis sama sekali |

Sebuah rilis menerbitkan git tag, GitHub Release, dan changelog, dan hanya itu.
**Tidak ada image container yang dibangun.** Deployment berjalan dari checkout
git di VPS (`scripts/deploy-direct.sh` membongkar artifact commit, memasang,
build, mengganti `/opt/gmw/current` dan me-restart unit), jadi image akan menjadi
artifact kedua yang tidak dipakai deploy mana pun.

### Jika rilis gagal

Periksa run-nya, lalu perbaiki maju dengan commit biasa — jangan menandai ulang
secara manual:

```bash
gh run list --workflow=release.yml --limit 5
gh run view <run-id> --log-failed
```

Run yang tidak menerbitkan tag adalah normal untuk push `chore`: tidak ada yang
perlu dirilis, jadi tidak ada versi yang diturunkan.

### Pemulihan otomatis

Moderasi berjalan tanpa gate review manusia. Kegagalan transport, hasil yang
terlewat, dan error analisis per-pesan di-retry dengan backoff eksponensial yang
dibatasi 15 menit. `AI_ANALYSIS_MAX_ATTEMPTS` mengubah pekerjaan gagal menjadi
cooldown 15 menit (`dead`), lalu worker mengambilnya kembali secara otomatis.
Percobaan dan bukti error dipertahankan. Baris `dead` yang ada dan verdict error
lama dipulihkan otomatis; error tidak pernah mengizinkan penghapusan atau
menjadi verdict clean. Dashboard melaporkan ini sebagai **Auto-recovery**.
Outage provider tetap terlihat selama pemulihan berlangsung. Penegakan yang
gagal juga menjadi layak untuk percobaan lain setelah cooldown 15 menit.
