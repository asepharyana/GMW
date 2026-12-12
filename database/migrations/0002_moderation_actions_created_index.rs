use laravel::db::Transaction;

/// Index untuk panel moderation-actions, sebagai migrasi tersendiri.
///
/// `0001_gmw_baseline` berhenti lebih awal ketika `public.messages` sudah ada,
/// sehingga apa pun yang ditambahkan ke `MIGRATIONS_SQL` di sana hanya jalan di
/// database baru. Migrasi terpisah ini tercatat di tabel `migrations`, jadi
/// `migrate --force` pada deploy berikutnya menerapkannya ke database lama
/// tanpa menyentuh data.
pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    tx.query(include_str!("../sql/0009_moderation_actions_created_index.sql"))
        .unprepared()
        .await?;
    Ok(())
}
