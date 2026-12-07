import { timingSafeEqual } from "node:crypto"
import { ORPCError, os } from "@orpc/server"
import { config } from "../config/index.js"

/**
 * Constant-time string comparison.
 *
 * `timingSafeEqual` throws when the two buffers differ in LENGTH, so the length
 * has to be compared first. Comparing lengths with `===` leaks only the length,
 * which is not a secret worth protecting here — the token's length is fixed by
 * the production check in loadConfig().
 */
function safeEqual(a: string, b: string): boolean {
	const bufA = Buffer.from(a, "utf8")
	const bufB = Buffer.from(b, "utf8")
	if (bufA.length !== bufB.length) return false
	return timingSafeEqual(bufA, bufB)
}

/**
 * The context shape the guard requires.
 *
 * `os.use` infers `TCurrentContext` from the builder it is called on, and a bare
 * `os` starts from an empty context — so `context.headers` fails to typecheck
 * until the requirement is stated. Declaring it here also documents the
 * contract: any handler mounting this router must supply these headers, and the
 * RPCHandler in http/app.ts does.
 */
export interface MutationContext {
	headers: Headers
}

/**
 * The gate for privileged write procedures (currently `uiState.update`).
 *
 * WHY A SHARED SECRET AND NOT A USER MODEL: the dashboard has no users and no
 * session. Adding one is a product decision, not a security patch. Read
 * procedures and the anonymous chatbot transcript stay public by design; the
 * chatbot scopes its transcript operations to an opaque per-browser actor id.
 * This guard protects privileged shared-state writes from unauthenticated
 * callers.
 *
 * WHY A HEADER AND NOT A QUERY PARAMETER: a token in a query string lands in
 * access logs, browser history, and Referer headers. A header does not.
 *
 * FAIL-CLOSED: when MUTATION_TOKEN is unset, every guarded write is rejected.
 * Treating "unset" as "no auth required" is the exact bug this replaces, so it
 * is not an option. In production loadConfig() refuses to boot without a token,
 * so the unset case only arises in development.
 *
 * The browser client cannot satisfy this gate: it would have to hold the token
 * in the bundle, where anyone can read it. So `uiState.update` is a WRITE WITH
 * NO CALLER IN THE UI — it exists for an operator holding the secret (a script,
 * a curl), not for the SPA. Its procedures are therefore exposed as READ-ONLY
 * in the typed client (`api-types.ts` maps this guard's marker to `never`), so
 * the dashboard cannot be written against a procedure that can only fail.
 * If a UI ever needs a privileged write, the right shape is a real user model
 * behind a session, not a token shipped to the browser.
 */

const guard = async ({
	next,
	context,
}: {
	next: () => unknown
	context: unknown
}) => {
	// `os` is typed with an empty context, so the headers are read through the
	// declared shape. Both transports populate it (http/app.ts from the fetch
	// Request, orpc/ws.ts from the upgrade IncomingMessage), and the optional
	// chaining keeps a future transport that forgets from crashing here — it
	// fails closed below instead.
	const { headers } = context as MutationContext

	const expected = config.MUTATION_TOKEN
	const provided =
		headers?.get("x-mutation-token") ??
		(() => {
			const auth = headers?.get("authorization")
			return auth?.startsWith("Bearer ") ? auth.slice(7) : undefined
		})()

	if (!expected || !provided || !safeEqual(provided, expected)) {
		throw new ORPCError("UNAUTHORIZED", {
			message: expected
				? "This procedure writes to the database and requires a valid x-mutation-token header."
				: "Writes are disabled: MUTATION_TOKEN is not configured on the server.",
		})
	}

	return next() as never
}

/**
 * Marker the type layer reads to decide whether a procedure belongs in the
 * browser's typed client. See `api-types.ts`, which maps a marked procedure to
 * `never`.
 *
 * WHY THE MARKER LIVES ON THE MIDDLEWARE FUNCTION, AND WHY IT IS PLAIN: a
 * procedure's `~orpc.middlewares` holds the function that was passed to
 * `os.use(...)`. `os.use` stores it as-is when no `mapInput` is given, so a
 * property set here is readable on the procedure at runtime — which is what
 * `tests/pluginRoutes.test.ts` asserts. Wrapping it in `os.use(...)` first, or
 * passing a `mapInput`, would replace it with `decorateMiddleware(guard)`'s
 * wrapper and drop the property.
 */
export const PROCEDURE_GUARD = "mutation" as const

export const mutationMiddleware = Object.assign(guard, {
	[PROCEDURE_GUARD]: true as const,
})

export const mutationProcedure = os.use(mutationMiddleware)
