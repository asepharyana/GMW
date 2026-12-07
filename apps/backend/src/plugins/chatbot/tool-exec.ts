/** chatbot tool dispatcher: one switch from a tool name to its query. */

import {
	readCountArg,
	readIdArg,
	readSearchTermsArg,
	toolExecError,
} from "./tool-args.js"
import {
	activityHeatmap,
	analysisHealth,
	channelCulture,
	deletedMessages,
	flaggedByCategory,
	messageContext,
	messageDetail,
	messageEdits,
	messageReactions,
	messageReviews,
	moderationActions,
	moderationTimeline,
	recentActivity,
	searchAttachments,
	searchMessages,
	searchSimilarVerdicts,
	searchUsers,
	serverStats,
	threadMessages,
	topChannels,
	topFlagged,
	topReacted,
	userMessages,
	userProfile,
	userReputation,
	userViolations,
} from "./tool-queries.js"

export async function executeTool(
	name: string,
	args: Record<string, unknown>,
): Promise<string> {
	const guildId = readIdArg(args.guildId)
	const channelId = readIdArg(args.channelId)
	const userId = readIdArg(args.userId ?? args.user_id ?? args.memberId)
	const limitRaw =
		typeof args.limit === "number" ? args.limit : Number(args.limit) || 5
	const limit = Math.min(Math.max(1, Math.round(limitRaw)), 20)
	try {
		switch (name) {
			case "get_server_stats":
				return await serverStats(guildId, channelId)
			case "get_top_channels":
				return await topChannels(guildId, limit)
			case "get_recent_activity":
				return await recentActivity(guildId, channelId, limit)
			case "get_top_flagged":
				return await topFlagged(guildId, channelId, limit)
			case "search_users":
				return await searchUsers(readSearchTermsArg(args), guildId, limit)
			case "search_messages":
				return await searchMessages(
					readSearchTermsArg(args),
					guildId,
					channelId,
					limit,
				)
			case "search_similar_verdicts": {
				// Raw query, NOT `readSearchTermsArg`: that splits on commas, and
				// this tool is documented to take a sentence. Splitting it would
				// shred the phrasing the embedding depends on.
				const raw =
					typeof args.query === "string"
						? args.query
						: readSearchTermsArg(args).join(" ")
				return await searchSimilarVerdicts([raw], guildId, channelId, limit)
			}
			case "get_user_messages":
				return await userMessages(userId, guildId, channelId, limit)
			case "get_user_profile":
				return await userProfile(userId, guildId)
			case "get_user_reputation":
				return await userReputation(userId, guildId)
			case "get_channel_culture":
				return await channelCulture(
					typeof args.channelId === "string" ? args.channelId : undefined,
					guildId,
				)
			case "get_message_detail":
				return await messageDetail(
					readIdArg(args.messageId ?? args.message_id),
					guildId,
					channelId,
				)
			case "get_message_reviews":
				return await messageReviews(
					guildId,
					typeof args.status === "string" ? args.status : undefined,
					limit,
				)
			case "get_moderation_timeline":
				return await moderationTimeline(
					guildId,
					channelId,
					typeof args.days === "number"
						? Math.min(Math.max(1, args.days), 60)
						: 14,
				)
			case "search_attachments":
				return await searchAttachments(
					readSearchTermsArg(args),
					guildId,
					channelId,
					limit,
				)
			case "get_message_context":
				return await messageContext(
					readIdArg(args.messageId ?? args.message_id),
					readCountArg(args.before, 5, 15, 0),
					readCountArg(args.after, 5, 15, 0),
					guildId,
					channelId,
				)
			case "get_deleted_messages":
				return await deletedMessages(
					guildId,
					channelId,
					readCountArg(args.days, 7, 60),
					limit,
				)
			case "get_user_violations":
				return await userViolations(userId, guildId)
			case "get_flagged_by_category":
				return await flaggedByCategory(
					guildId,
					channelId,
					readCountArg(args.days, 30, 90),
				)
			case "get_moderation_actions":
				return await moderationActions(
					guildId,
					typeof args.status === "string" ? args.status : undefined,
					typeof args.actionType === "string" ? args.actionType : undefined,
					limit,
				)
			case "get_message_edits":
				return await messageEdits(
					readIdArg(args.messageId ?? args.message_id),
					guildId,
					channelId,
				)
			case "get_message_reactions":
				return await messageReactions(
					readIdArg(args.messageId ?? args.message_id),
					guildId,
					channelId,
				)
			case "get_top_reacted":
				return await topReacted(
					guildId,
					channelId,
					readCountArg(args.days, 30, 90),
					limit,
				)
			case "get_activity_heatmap":
				return await activityHeatmap(
					guildId,
					channelId,
					readCountArg(args.days, 14, 60),
				)
			case "get_thread_messages":
				return await threadMessages(
					readIdArg(args.threadId ?? args.thread_id),
					limit,
					guildId,
					channelId,
				)
			case "get_analysis_health":
				return await analysisHealth(readCountArg(args.days, 7, 30))
			default:
				return `Unknown tool: ${name}`
		}
	} catch (error) {
		// Best-effort: if a tool fails, return readable error instead of crashing
		return toolExecError(error, name)
	}
}

// ── Query helpers ──────────────────────────────────────────
/**
 * The guild/channel scope shared by most message tools.
 *
 * Was a Prisma `where` object literal; now a list of Drizzle conditions that
 * the caller folds into `and(...)`. An absent scope yields an empty list, and
 * `and()` of nothing is `undefined` — which Drizzle treats as "no filter", the
 * same as Prisma's `{}`.
 */
