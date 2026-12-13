use laravel::db::Transaction;

/// Menghitung percobaan yang ditinggalkan worker sebagai percobaan biasa.
///
/// `claim_messages` menaikkan `attempts` saat menyerahkan pesan ke worker, tetapi
/// `reclaim_expired_claims` mengembalikan lease yang kedaluwarsa ke 'pending'
/// tanpa menyentuh `attempts`. Pesan yang selalu mematikan worker (OOM, panic,
/// timeout keras) tidak pernah mencapai `AI_ANALYSIS_MAX_ATTEMPTS` dan dicoba
/// ulang selamanya.
pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    tx.query(include_str!("../sql/0011_reclaim_counts_attempts.sql"))
        .unprepared()
        .await?;
    Ok(())
}
