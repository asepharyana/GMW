use laravel::event::Event;

#[derive(Event)]
pub struct ExampleEvent {
    pub id: u64,
}

#[derive(Event, Clone, Debug)]
#[event(broadcast(name = "message_created", public = "gmw", immediately))]
pub struct MessageCreated {
    pub id: String,
    pub guild_id: String,
    pub channel_id: String,
    pub thread_id: Option<String>,
    pub user_id: String,
    pub username: String,
    pub created_at: i64,
}

#[derive(Event, Clone, Debug)]
#[event(broadcast(name = "message_updated", public = "gmw", immediately))]
pub struct MessageUpdated {
    pub id: String,
    pub edited_at: i64,
    pub ai_status: String,
}

#[derive(Event, Clone, Debug)]
#[event(broadcast(name = "message_deleted", public = "gmw", immediately))]
pub struct MessageDeleted {
    pub id: String,
    pub deleted_at: i64,
}

#[derive(Event, Clone, Debug)]
#[event(broadcast(name = "message_analyzed", public = "gmw", immediately))]
pub struct MessageAnalyzed {
    pub message_id: String,
    pub status: String,
    pub updated_at: i64,
}

#[derive(Event, Clone, Debug)]
#[event(broadcast(name = "moderation_action", public = "gmw", immediately))]
pub struct ModerationActionExecuted {
    pub id: String,
    pub message_id: Option<String>,
    pub action_type: String,
    pub status: String,
}

#[derive(Event, Clone, Debug)]
#[event(broadcast(name = "analysis_queue_status", public = "gmw", immediately))]
pub struct AnalysisQueueStatusUpdated {
    pub pending: i64,
    pub claimed: i64,
    pub retry_wait: i64,
    pub dead: i64,
    pub timestamp: i64,
}
