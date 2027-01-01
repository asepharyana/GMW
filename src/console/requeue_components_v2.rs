use laravel::console::{Console, command};
use laravel::db;

/// Re-queue historical suppressed-embed messages whose Components V2 content
/// was captured as empty so the worker can enrich and analyse them again.
#[command("gmw:requeue-components-v2")]
pub async fn requeue_components_v2(console: &mut Console) -> laravel::Result<()> {
    let updated = db::query!(
        "UPDATE messages
         SET ai_status = 'pending',
             ready_for_work_at = (extract(epoch from now()) * 1000)::bigint,
             worker_id = NULL,
             lease_until = NULL,
             attempts = 0,
             ai_error = NULL,
             last_error = NULL
         WHERE deleted_at IS NULL
           AND ai_status <> 'skipped'
           AND COALESCE(content, '') = ''
           AND COALESCE(edited_content, '') = ''
           AND COALESCE((metadata::jsonb ->> 'suppressedEmbeds')::boolean, false) = true
           AND (
               jsonb_typeof(metadata::jsonb -> 'components') IS DISTINCT FROM 'array'
               OR jsonb_array_length(metadata::jsonb -> 'components') = 0
           )"
    )
    .update()
    .await?;

    console.success(format!("Re-queued {updated} Components V2 messages for analysis."));
    Ok(())
}
