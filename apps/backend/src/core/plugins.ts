import type { config } from "./config/index.js"
import type { DatabaseHandle } from "./database/handle.js"

/** Infrastructure supplied at startup; importing a plugin opens no connections. */
export interface PluginContext {
	db: DatabaseHandle
	config: typeof config
}

/** A vertical feature owns its construction and its transport procedures. */
export interface FeaturePlugin<Service, Router> {
	createService(context: PluginContext): Service
	createRouter(service: Service): Router
}

export function definePlugin<Service, Router>(
	plugin: FeaturePlugin<Service, Router>,
): FeaturePlugin<Service, Router> {
	return plugin
}

type ServiceFactories = Record<
	string,
	{ createService(context: PluginContext): unknown }
>
export type PluginServices<Plugins extends ServiceFactories> = {
	[Key in keyof Plugins]: ReturnType<Plugins[Key]["createService"]>
}

/** The assertion restores the keys Object.entries/fromEntries erase. */
export function createPluginServices<Plugins extends ServiceFactories>(
	plugins: Plugins,
	context: PluginContext,
): PluginServices<Plugins> {
	return Object.fromEntries(
		Object.entries(plugins).map(([name, plugin]) => [
			name,
			plugin.createService(context),
		]),
	) as PluginServices<Plugins>
}

type RouterFactories = Record<string, { createRouter(service: never): unknown }>

/** The registry key keeps each router paired with its own service. */
export function createPluginRouters<Plugins extends RouterFactories>(
	plugins: Plugins,
	services: {
		[Key in keyof Plugins]: Parameters<Plugins[Key]["createRouter"]>[0]
	},
): { [Key in keyof Plugins]: ReturnType<Plugins[Key]["createRouter"]> } {
	return Object.fromEntries(
		Object.entries(plugins).map(([name, plugin]) => [
			name,
			plugin.createRouter(services[name] as never),
		]),
	) as { [Key in keyof Plugins]: ReturnType<Plugins[Key]["createRouter"]> }
}
