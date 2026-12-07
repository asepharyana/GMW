/** chatbot: public surface of the feature. */

export { type ToolDef, tools } from "./definitions.js"
export { chatbotPlugin, createChatbotRouter } from "./plugin.js"
export { ChatbotRepository } from "./repository.js"
export { chatRequestSchema, contextSchema } from "./schemas.js"
export { type AiLlmSettings, ChatbotService } from "./service.js"
export {
	candidateHandles,
	extractUserLookupQuery,
	parseJsonArray,
	parseUserSearchRows,
	readCountArg,
	readIdArg,
	readQueryArg,
	readSearchTermsArg,
	searchPatterns,
	toolErrors,
	toolExecError,
	uniqueSearchTerms,
} from "./tool-args.js"
export { toolCatalog } from "./tool-catalog.js"
export { executeTool } from "./tool-exec.js"
