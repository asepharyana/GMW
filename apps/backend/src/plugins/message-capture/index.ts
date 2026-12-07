/** message-capture: public surface of the feature. */

export type {
	AIStatus,
	AnalysisQueueStatus,
	AnalysisResult,
	AttachmentRecord,
	BroadcasterClient,
	DashboardMessage,
	MessageQuery,
	MessageRecord,
	MessageReview,
	ModerationAction,
	ModerationActionType,
	ModerationBroadcaster,
	PageResult,
	RetentionPolicy,
	ReviewStatus,
	RoleMetadata,
	UserMetadata,
} from "../../core/contracts/moderation-types.js"
export { type AIAnalysisUpdate, MessagesAnalysis } from "./analysis.js"
export { AttachmentsDb } from "./attachments.js"
export {
	captureMessage,
	registerMessageCapture,
	setEventBroadcaster,
	shouldCaptureMessageLocation,
} from "./capture.js"
export { MessagesCleanup } from "./cleanup.js"
export { MessageStore, MessagesDb, messageStore } from "./db.js"
export { channelOrThreadCondition, withErrorLog } from "./errors.js"
export type * from "./events.js"
export * from "./metadata.js"
export {
	ModerationActionsDb,
	setModerationEventBroadcaster,
} from "./moderation-actions.js"
export {
	buildListMessageConditions,
	MessagesPagination,
} from "./pagination.js"
export * from "./prompt.js"
export { RetentionDb } from "./retention.js"
export { ReviewsDb } from "./reviews.js"
export { MessagesSearch } from "./search.js"
export { MessagesCrud } from "./writes.js"
