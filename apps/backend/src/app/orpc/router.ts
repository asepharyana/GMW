import { config } from "../../core/config/index.js"
import { createPluginRouters } from "../../core/plugins.js"
import { rpcPlugins } from "../../plugins/index.js"
import type { UseCases } from "../composition.js"

/** HTTP and WebSocket expose the same feature-owned procedures and service graph. */
export function buildRouter(useCases: UseCases) {
	return createPluginRouters(rpcPlugins, { ...useCases, config })
}

export type AppRouter = ReturnType<typeof buildRouter>
