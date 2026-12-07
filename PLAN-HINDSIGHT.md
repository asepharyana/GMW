# Rencana: Hindsight bank `gmw` (zero-LLM)

Status: rencana, belum diimplementasi.

## 1. Kenapa bank terpisah, dan kenapa tanpa LLM

`hindsight.service` sudah jalan di orange pada `127.0.0.1:8890` — host yang SAMA
dengan `gmw-backend`. Tidak ada hop jaringan, tidak perlu auth, tidak perlu
expose port. Bank yang ada (`hermes-gemini`, `artex`) milik proses lain; GMW
butuh bank sendiri supaya config, tag, dan prune-nya tidak tercampur.

Zero-LLM berarti: **tidak ada** extraction, **tidak ada** consolidation,
**tidak ada** `reflect`. Yang tersisa hanya dua model non-generatif yang sudah
terpasang di host:

| tahap | provider | biaya |
|---|---|---|
| embedding dokumen | openai-compatible, EmbeddingGemma-2 @768d di imrnes:8100 | CPU imrnes |
| embedding query | idem | CPU imrnes |
| rerank | onnx cross-encoder lokal | CPU orange |

`usage` pada retain akan `{input_tokens:0, output_tokens:0}`. Ini bukan
optimasi kecil: modul moderasi GMW sudah membakar token LLM per pesan, dan
menambah panggilan model kedua per verdict akan menggandakan biaya.

Konsekuensi yang harus diterima: tidak ada entity extraction otomatis, tidak
ada observasi/mental model, tidak ada `reflect`. Semua teks harus sudah
ditulis sebagai kalimat oleh GMW sendiri, karena tidak ada model yang
menulis ulang.

## 2. Bentuk bank

Buat sekali, manual, dari orange:

```
curl -X PUT http://127.0.0.1:8890/v1/default/banks/gmw -H 'Content-Type: application/json' -d '{
  "retain_extraction_mode": "chunks",
  "enable_observations": false,
  "enable_auto_consolidation": false,
  "enable_graph_retrieval": false,
  "enable_temporal_retrieval": false,
  "enable_reranking": true,
  "enable_text_search": true,
  "retain_chunk_size": 2600,
  "memory_defense": {"enabled": true, "rules": [{"on": "sensitive_data", "action": "redact"}]}
}'
```

`chunks` adalah satu-satunya mode yang tidak memanggil chat model (`verbatim`
masih memanggil satu untuk metadata). `enable_observations:false` +
`enable_auto_consolidation:false` menutup jalur konsolidasi di source
(`maintenance.py` melewati bank kecuali keduanya on).

Yang **tidak boleh** pernah dipanggil GMW: `POST /memories`,
`POST /consolidate`, `POST /memories/recall` dengan `reflect`, `dry-run-extract`.

Catatan: `pending_consolidation` tidak akan pernah turun ke 0 dan itu kosmetik.
Gate kesehatan pakai `total_observations == 0 && last_consolidated_at == null`.

## 3. Apa yang diindeks — dan apa yang TIDAK

Sumber fakta sudah deterministik: tabel `verdicts` + `messages`. Tidak perlu
model untuk memutuskan apa faktanya.

**Semua verdict yang sudah diputuskan** — `deleted`, `flagged`, dan `clean`.
Bukan hanya pelanggaran.

Alasannya: preseden yang isinya cuma pelanggaran hanya bisa menjawab "pernah
dihukum belum?" dan tidak bisa menjawab pertanyaan yang sebenarnya diajukan
member: "pesan kayak gini boleh gak di sini?". Pembelaan terkuat untuk pesan
yang dihapus adalah pesan yang nyaris identik dan sengaja DIBIARKAN. Store
preseden yang hanya berisi pelanggaran cuma bisa mengonfirmasi kesalahan.

Biaya keputusan ini adalah dilusi: clean kira-kira 50:1 terhadap pelanggaran
(40.007 clean vs 799 deleted). Ditangani saat query lewat tag `status:`, bukan
dengan membuang buktinya — pertanyaan "kenapa ini dihapus" filter ke `deleted`,
pertanyaan "ini boleh gak" filter ke `clean`, dan pertanyaan umum melihat
keduanya.

`error` dikecualikan: itu kegagalan panggilan model, bukan keputusan moderasi,
dan tidak boleh muncul sebagai preseden.

Konten pesan di-truncate (~1200 char) dan di-redact kredensial di kode GMW
sendiri — `memory_defense` hanya jaring kedua; diukur lolos untuk AWS secret key.

Satu detail data yang menentukan bentuk teks: untuk verdict `clean`, kolom
`reason` **null** — model hanya mengisinya saat memutuskan melawan pesan.
Alasan "kenapa ini dibiarkan" ada di `analysis`, dan itu kalimat paling berguna
di baris tersebut. Writer memakai `reason ?? analysis`.

## 4. Bentuk dokumen dan fakta

Satu dokumen per verdict, `document_id = gmw:verdict:<message_id>`. Bukan satu
dokumen per task yang di-append: `update_mode:"append"` meng-concat lalu
re-chunk + re-embed seluruh dokumen, dan waktunya naik monoton (0.37s → 8.9s
pada 8 append).

Tulis lewat `POST /v1/default/banks/gmw/transfer/import?mode=merge` dengan
multipart ZIP (`manifest.json` + `documents/*.json`), `document_conflict=replace`.

`POST /memories` TIDAK dipakai: ia meruntuhkan satu dokumen jadi SATU memory
unit, jadi temuan dan aksi tidak bisa dibedakan saat recall.

Teks fakta harus kalimat, bukan dump keyword — tanpa model tidak ada yang
menulis ulang, dan keyword dump terukur 0.000 untuk query yang wajar:

```
"Pesan dari budi_dev di #umum dihapus karena spam: pesan berisi tautan undangan
 Discord berulang dalam satu jam. severity=medium, policy=policy-v3, message=1123..."
```

- `fact_type`: `world` untuk klaim tentang pesannya, `experience` untuk apa yang
  enforcer lakukan.
- `metadata`: semua value **string** (`"severity":"3"`, bukan `3`).
- `tags`: `app:gmw`, `guild:<id>`, `channel:<id>`, `author:<id>`,
  `kind:verdict`, `status:deleted|flagged`.
- `observation_scopes`: `[["app:gmw"]]` — bukan `"shared"`.
- `original_text` byte-identik dengan isi chunk.

## 5. Yang dibangun di repo

Layout mengikuti `src/core/` + `src/plugins/`:

```
apps/backend/src/plugins/memory/
  client.ts      # HTTP klien Hindsight (fetch, tanpa SDK)
  bank.ts        # ensure-bank, health, prune
  writer.ts      # verdict -> ZIP dokumen + fakta, kirim import
  recall.ts      # query -> hasil, tri-state (entries, used)
  plugin.ts      # registrasi + wiring config
apps/backend/scripts/memory-backfill.ts
```

Perubahan lain:
- `core/config/index.ts`: `HINDSIGHT_URL` (default `http://127.0.0.1:8890`),
  `HINDSIGHT_BANK` (default `gmw`), `HINDSIGHT_WRITE`, `HINDSIGHT_RECALL`,
  `HINDSIGHT_TIMEOUT_MS` (default 2000).
- `drizzle/migrations/0005_memory_sync_state.sql` + entri `_journal.json`:
  `memory_sync_state(bank text pk, kind text, watermark bigint, updated_at bigint)`
  untuk backfill/watermark. DDL idempotent juga ditambahkan di `runMigrations()`.
- `plugins/index.ts`: satu entri registry.
- `plugins/retention.ts`: prune dokumen `gmw:verdict:*` yang lewat window.

Dependensi baru: `fflate` untuk ZIP (tanpa dependensi transitif). Alternatif
hand-roll ZIP stored-only ditolak: manifest + 30k entri harus benar.

## 6. Kontrak fail-open

Ini bagian yang paling mudah salah. `recall()` mengembalikan **tiga** keadaan,
bukan dua:

```
{ entries, used: true }   -> bank menjawab, mungkin kosong
{ entries: [], used: false } -> bank tidak bisa menjawab, caller pakai jalur lama
```

Kegagalan (timeout, 5xx, bank hilang) SELALU `used:false`. Kalau tidak, bank
kosong akan diam-diam mematikan jalur lama yang sebenarnya bekerja.

Semua panggilan memory: timeout 2s, circuit breaker, log `{ err }` (bukan
`error`). Hindsight mati tidak boleh menghentikan capture, moderasi, atau
dashboard.

## 7. Tempat recall dipakai

| # | tempat | manfaat | fase |
|---|---|---|---|
| A | tool chatbot `search_similar_verdicts` | semantik; sekarang hanya `ILIKE` | P3 |
| B | panel dashboard "kasus serupa" di detail pesan | member bisa lihat preseden | P3 |
| C | blok `<prior_verdicts>` di prompt moderasi | repeat-offender context | P4, opsional |

C **tidak** masuk P1. Menambah recall ke hot path moderasi menambah ~900ms per
batch dan berisiko feedback loop (model menghukum karena verdict lamanya
sendiri). Kalau dikerjakan: tag-scoped `author:<id>`, top 3,
`min_scores.reranker` 0.05, fail-open.

## 8. Backfill & prune

Backfill: `tsx apps/backend/scripts/memory-backfill.ts`, dijalankan di orange
via `bws-exec gmw`. Batch 100 dokumen, watermark dari
`memory_sync_state.watermark` (max `verdicts.updated_at` yang sudah dikirim).
Idempotent (`document_conflict=replace`) tapi tidak murah: 200 dokumen ≈ 27s,
jadi ~30k dokumen ≈ 70 menit. Semua status masuk (deleted, flagged, clean);
`error` tidak.

Prune: ikut `startRetentionCleanup`. Aturan umur (`RETENTION_MESSAGES_DAYS`)
plus aturan jumlah (mis. 50k dokumen, terlama dulu). Hapus **per dokumen**,
sekuensial (paralel bikin deadlock operasi bank), dan hanya setelah operasi
import sebelumnya `completed` — delete yang menabrak write async menjawab
`Document not found` lalu dokumennya muncul beberapa detik kemudian.

## 9. Verifikasi (gate sebelum produksi)

Selalu di bank disposable `gmw-probe-<rand>`, buat → uji → `DELETE`. Jangan
pernah probe `gmw`.

| cek | harapan |
|---|---|
| audit trail bank | hanya scope `embedding_*` + `rerank` |
| `documents/<id>` | `memory_unit_count` == jumlah fakta yang dikirim |
| `original_text` | byte-identik dengan yang dikirim |
| recall pertanyaan spesifik | fakta yang cocok saja, bukan seluruh record |
| recall dengan tag task lain, `all_strict` | 0 hasil |
| query ngawur + floor reranker 0.05 | 0 hasil |
| `stats` | `total_observations == 0`, `last_consolidated_at == null` |

Threshold reranker: **0.05, hasil pengukuran** (12 probe pada bank probe, top-1):
junk 0.000-0.010, parafrase 0.021-0.628, near-exact 0.847-0.996. Nilai 0.45 yang
disarankan kalibrasi findings-only membunuh seluruh band parafrase — "nawarin jasa
bantuan gratis boleh gak" cuma 0.302 terhadap preseden yang menjawab persis.
0.05 = 5x di atas ceiling junk. Ekor 0.021 ("bagi link bacaan teknis") tetap
meleset dan itu diterima; floor yang cukup rendah untuk menangkapnya hanya 2x di
atas junk, yaitu dalam noise kalibrasi 12 sampel. Ranking benar di semua skor,
jadi floor ini gerbang abstain, bukan ambang ranking.

Tes: unit test untuk bentuk ZIP, stabilitas `document_id`, budget panjang
ter-escape (~2600, ukur `JSON.stringify(text).length - 2`, jangan potong
surrogate pair), dan koersi metadata ke string. Satu tes live di balik
`HINDSIGHT_LIVE=1` yang menolak bank `gmw`.

Gates: `pnpm run typecheck && pnpm run lint && pnpm run test && pnpm run build && pnpm run lint:design`.

## 10. Urutan kerja

- **P0** — buat bank probe, jalankan A/B phrasing pada verdict asli, sapu
  threshold. Output: angka, bukan asumsi.
- **P1** — `MemoryClient` + config + env BWS + fail-open. Tanpa perubahan
  perilaku; flag `HINDSIGHT_*` default off.
- **P2** — writer + migration 0005 + backfill + prune. Setelah ini bank terisi
  dan terpelihara, tapi belum ada yang membaca.
- **P3** — recall: tool chatbot + panel dashboard. Ini titik di mana pengguna
  merasakan manfaatnya.
- **P4** — opsional, konteks moderasi. Hanya kalau P0–P3 terbukti berguna.

## 11. Risiko

- **Disk orange 88%** (15G sisa). Vector 768d ≈ 3KB/fakta; 30k fakta ≈ 90MB
  plus teks. Aman, tapi prune harus ikut rilis, bukan menyusul.
- **Reembed guard**: kolom pgvector terikat model 768d. Jangan pernah membuat
  bank `gmw` dari server yang tidak di-tag model itu.
- **PII**: verdict memuat isi pesan Discord. Redact di kode, `memory_defense`
  sebagai jaring kedua, dan ingat bank ini ada di host yang sama dengan bank
  milik proyek lain.
- **Latency**: recall 600–1500ms. Tidak boleh masuk jalur capture.
- **False green**: unit test dengan backend palsu membuktikan payload yang
  dibentuk, bukan bahwa bank menerimanya. Satu tes live wajib ada.
