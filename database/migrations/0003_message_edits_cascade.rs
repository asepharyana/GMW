use laravel::db::Transaction;

/// Memberi `message_edits` foreign key CASCADE, sebagai migrasi tersendiri.
///
/// `0001_gmw_baseline` berhenti lebih awal ketika `public.messages` sudah ada,
/// jadi perubahan skema untuk database lama harus jadi migrasi yang tercatat di
/// tabel `migrations`. Langkahnya idempoten: hapus baris yatim dulu, lalu
/// tambahkan constraint hanya bila belum ada.
pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    tx.query(include_str!("../sql/0010_message_edits_cascade.sql"))
        .unprepared()
        .await?;
    Ok(())
}
