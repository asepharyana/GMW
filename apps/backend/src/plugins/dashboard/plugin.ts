/** dashboard plugin: service, procedures and the registry entry. */

import { os } from "@orpc/server"
import { z } from "zod"
import { createChildLogger } from "../../core/logger/index.js"
import { limitInput } from "../../core/orpc/inputs.js"
import { definePlugin } from "../../core/plugins.js"
import { DashboardRepository } from "./repository.js"

const logger = createChildLogger("dashboard.service")

export class DashboardService {
	constructor(private readonly repository: DashboardRepository) {}
	async getStats() {
		logger.debug("Fetching dashboard stats")
		return this.repository.getStats()
	}
	async getActivity(days: number) {
		logger.debug({ days }, "Fetching dashboard activity")
		return this.repository.getActivity(days)
	}
	async getLeaderboards(limit: number) {
		logger.debug({ limit }, "Fetching dashboard leaderboards")
		return this.repository.getLeaderboards(limit)
	}
	async getTopReactions(limit: number) {
		logger.debug({ limit }, "Fetching top reactions")
		return this.repository.getTopReactions(limit)
	}
	async getTopReactors(limit: number) {
		logger.debug({ limit }, "Fetching top reactors")
		return this.repository.getTopReactors(limit)
	}
	async getInsights(limit: number) {
		logger.debug({ limit }, "Fetching dashboard insights")
		return this.repository.getInsights(limit)
	}
}

// RPC procedures

export function createDashboardRouter(dashboardService: DashboardService) {
	return {
		stats: os.handler(() => dashboardService.getStats()),
		activity: os
			.input(
				z.object({ days: z.coerce.number().int().min(1).max(90).default(14) }),
			)
			.handler(({ input }) => dashboardService.getActivity(input.days)),
		leaderboards: os
			.input(limitInput(8))
			.handler(({ input }) => dashboardService.getLeaderboards(input.limit)),
		reactions: os
			.input(limitInput(20))
			.handler(({ input }) => dashboardService.getTopReactions(input.limit)),
		reactors: os
			.input(limitInput(20))
			.handler(({ input }) => dashboardService.getTopReactors(input.limit)),
		// Everything the panels above cannot express: what the model acts on,
		// how sure it is, whether enforcement followed through, plus edits,
		// media and pipeline freshness.
		insights: os
			.input(limitInput(8))
			.handler(({ input }) => dashboardService.getInsights(input.limit)),
	}
}

// Plugin registration

export const dashboardPlugin = definePlugin({
	createService: ({ db }) => new DashboardService(new DashboardRepository(db)),
	createRouter: createDashboardRouter,
})
