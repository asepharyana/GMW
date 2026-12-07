/**
 * The error hierarchy services throw.
 *
 * oRPC maps an `ORPCError` to a transport status; these classes are for the
 * callers that are not a procedure (boot, capture, the database layer), where a
 * typed name and a status code are what the caller branches on. `Unauthorized`
 * is deliberately absent: the only 401 in the system is raised by
 * `core/orpc/mutation-guard.ts` as an `ORPCError`, which is what the transport
 * understands.
 */

export class AppError extends Error {
	constructor(
		message: string,
		public code: string,
		public statusCode: number = 500,
		public details?: Record<string, unknown>,
	) {
		super(message)
		this.name = "AppError"
	}
}

export class ValidationError extends AppError {
	constructor(message: string, details?: Record<string, unknown>) {
		super(message, "VALIDATION_ERROR", 400, details)
		this.name = "ValidationError"
	}
}

export class NotFoundError extends AppError {
	constructor(resource: string, id?: string) {
		super(`${resource} not found${id ? `: ${id}` : ""}`, "NOT_FOUND", 404)
		this.name = "NotFoundError"
	}
}

export class DatabaseError extends AppError {
	constructor(message: string, details?: Record<string, unknown>) {
		super(message, "DATABASE_ERROR", 500, details)
		this.name = "DatabaseError"
	}
}

export class ConfigError extends AppError {
	constructor(message: string) {
		super(message, "CONFIG_ERROR", 500)
		this.name = "ConfigError"
	}
}

// ---------------------------------------------------------------------------
// Generic error helpers (shared by every module — avoids the repeated
// `err instanceof Error ? err.message : String(err)` pattern, 18+ sites)
// ---------------------------------------------------------------------------

/** Normalize an unknown thrown value to a readable message. */
export function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err)
}
