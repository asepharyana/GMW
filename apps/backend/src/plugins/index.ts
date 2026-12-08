/** Explicit registry: adding an API feature requires one entry here. */
import { chatbotPlugin } from "./chatbot/index.js"
import { configPlugin } from "./config.js"
import { dashboardPlugin } from "./dashboard/index.js"
import { messagesPlugin } from "./messages.js"
import { moderationPlugin } from "./moderation.js"
import { uiStatePlugin } from "./ui-state.js"
import { userSummaryPlugin } from "./user-summary/index.js"

export const rpcPlugins = {
	dashboard: dashboardPlugin,
	messages: messagesPlugin,
	moderation: moderationPlugin,
	chatbot: chatbotPlugin,
	config: configPlugin,
	userSummary: userSummaryPlugin,
	uiState: uiStatePlugin,
}
