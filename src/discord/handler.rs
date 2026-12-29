use laravel::context::Context as LaravelContext;
use serenity::all::{
    ChannelId, Context, Event, EventHandler, GuildId, Member, Message, MessageId, MessageUpdateEvent, RawEventHandler,
    Reaction, Ready, ResumedEvent, ShardStageUpdateEvent, User,
};
use serenity::async_trait;
use serenity::gateway::ConnectionStage;

use crate::config::gmw::GmwConfig;
use crate::discord::DiscordState;
use crate::discord::capture::{
    handle_message_create, handle_message_delete, handle_message_delete_bulk, handle_message_update,
    handle_reaction_event,
};
use crate::discord::health::GatewayHealthTracker;
use crate::discord::welcome::{handle_member_join, handle_member_leave};
use crate::support::crypto::DataCipher;

pub struct GmwDiscordHandler {
    pub laravel_ctx: LaravelContext,
    pub config: GmwConfig,
    pub cipher: DataCipher,
    pub state: DiscordState,
}

#[async_trait]
impl EventHandler for GmwDiscordHandler {
    async fn ready(&self, ctx: Context, ready: Ready) {
        self.state.health.set_cache(ctx.cache.clone()).await;
        self.state.health.mark_ready().await;
        self.state.set_ready_info(ctx.cache.clone(), ready.user.id).await;
        tracing::info!(user = %ready.user.name, "Discord bot connected and ready");
    }

    async fn resume(&self, _ctx: Context, _: ResumedEvent) {
        self.state.health.mark_ready().await;
        tracing::info!("Discord gateway session resumed");
    }

    async fn shard_stage_update(&self, _ctx: Context, event: ShardStageUpdateEvent) {
        match event.new {
            ConnectionStage::Connected => self.state.health.mark_ready().await,
            ConnectionStage::Connecting | ConnectionStage::Resuming | ConnectionStage::Identifying => {
                self.state.health.mark_reconnecting().await;
            }
            ConnectionStage::Disconnected | ConnectionStage::Handshake => {
                self.state
                    .health
                    .mark_disconnected(0, format!("stage: {:?}", event.new))
                    .await;
            }
            _ => {}
        }
    }

    async fn message(&self, ctx: Context, msg: Message) {
        self.laravel_ctx
            .clone()
            .scope(async {
                handle_message_create(&ctx, &self.config, &self.cipher, &msg).await;
            })
            .await;
    }

    async fn message_update(
        &self,
        ctx: Context,
        _old_if_available: Option<Message>,
        new: Option<Message>,
        event: MessageUpdateEvent,
    ) {
        self.laravel_ctx
            .clone()
            .scope(async {
                handle_message_update(&ctx, &self.config, &self.cipher, &event, new.as_ref()).await;
            })
            .await;
    }

    async fn message_delete(
        &self,
        _ctx: Context,
        channel_id: ChannelId,
        deleted_message_id: MessageId,
        guild_id: Option<GuildId>,
    ) {
        self.laravel_ctx
            .clone()
            .scope(async {
                handle_message_delete(channel_id, deleted_message_id, guild_id).await;
            })
            .await;
    }

    async fn message_delete_bulk(
        &self,
        _ctx: Context,
        channel_id: ChannelId,
        multiple_deleted_messages_ids: Vec<MessageId>,
        guild_id: Option<GuildId>,
    ) {
        self.laravel_ctx
            .clone()
            .scope(async {
                handle_message_delete_bulk(channel_id, &multiple_deleted_messages_ids, guild_id).await;
            })
            .await;
    }

    async fn reaction_add(&self, _ctx: Context, add_reaction: Reaction) {
        self.laravel_ctx
            .clone()
            .scope(async {
                handle_reaction_event(&self.config, &add_reaction, "add").await;
            })
            .await;
    }

    async fn reaction_remove(&self, _ctx: Context, removed_reaction: Reaction) {
        self.laravel_ctx
            .clone()
            .scope(async {
                handle_reaction_event(&self.config, &removed_reaction, "remove").await;
            })
            .await;
    }

    async fn guild_member_addition(&self, ctx: Context, new_member: Member) {
        self.laravel_ctx
            .clone()
            .scope(async {
                handle_member_join(&ctx, &self.config, &new_member).await;
            })
            .await;
    }

    async fn guild_member_removal(
        &self,
        ctx: Context,
        guild_id: GuildId,
        user: User,
        member_data_if_available: Option<Member>,
    ) {
        self.laravel_ctx
            .clone()
            .scope(async {
                handle_member_leave(&ctx, &self.config, guild_id, &user, member_data_if_available.as_ref()).await;
            })
            .await;
    }
}

pub struct PacketTracker {
    pub health: GatewayHealthTracker,
}

#[async_trait]
impl RawEventHandler for PacketTracker {
    async fn raw_event(&self, _ctx: Context, _ev: Event) {
        self.health.mark_packet().await;
    }
}
