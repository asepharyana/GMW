use laravel::db::Transaction;

/// Menyimpan rantai alasan (`reasoning_chain`) yang menghubungkan pesan saat ini
/// dengan pesan-pesan sebelumnya di channel/thread yang sama hingga menghasilkan keputusan.
pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    tx.query(include_str!("../sql/0012_verdict_reasoning_chain.sql"))
        .unprepared()
        .await?;
    Ok(())
}
