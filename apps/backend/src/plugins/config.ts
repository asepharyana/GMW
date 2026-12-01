/** config: feature implementation and public API in one module. */

import { os } from "@orpc/server"
import type { PluginContext } from "../core/plugins.js"
import { definePlugin } from "../core/plugins.js"

// RPC procedures

export function createConfigRouter(config: PluginContext["config"]) {
	return {
		get: os.handler(() => ({
			// Derived from the EFFECTIVE list, not `MONITOR_GUILD_ID` directly.
			// The singular is deprecated: a multi-guild deployment sets
			// `MONITOR_GUILD_IDS` and leaves it unset, so reading it raw returned
			// null and every server-rendered page lost its guild scoping —
			// capture honoured all guilds while the UI silently fell back to
			// `guilds[0]`.
			monitorGuildId: config.EFFECTIVE_MONITOR_GUILD_IDS[0] ?? null,
			monitorGuildIds: config.EFFECTIVE_MONITOR_GUILD_IDS,
			webserverPort: config.WEBSERVER_PORT,
			nodeEnv: config.NODE_ENV,
			backlogSyncHours: config.BACKLOG_SYNC_HOURS,
			backlogSyncBatchSize: config.BACKLOG_SYNC_BATCH_SIZE,
			retentionMessagesDays: config.RETENTION_MESSAGES_DAYS,
			retentionAttachmentsDays: config.RETENTION_ATTACHMENTS_DAYS,
			logLevel: config.LOG_LEVEL,
		})),
	}
}

// Plugin registration

export const configPlugin = definePlugin({
	createService: ({ config }) => config,
	createRouter: createConfigRouter,
})
