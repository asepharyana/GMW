/** Composition runs only after the database has been initialized. */
import { config } from "../core/config/index.js"
import { getDatabase } from "../core/database/drizzle.js"
import { createPluginServices, type PluginServices } from "../core/plugins.js"
import { healthPlugin } from "../plugins/health.js"
import { rpcPlugins } from "../plugins/index.js"
import { retentionPlugin } from "../plugins/retention.js"

const servicePlugins = { ...rpcPlugins, health: healthPlugin }
export type UseCases = Omit<PluginServices<typeof servicePlugins>, "config">

export function buildUseCases(): UseCases {
	return createPluginServices(servicePlugins, { db: getDatabase(), config })
}

export function buildRetentionDeps() {
	return retentionPlugin.createService({ db: getDatabase(), config })
}
