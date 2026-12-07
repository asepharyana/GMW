/**
 * Type-only barrel for the API surface.
 *
 * The frontend imports from HERE, and only as types — it never reaches into
 * `apps/backend/src` for runtime code. `AppRouter` describes the RPC surface and
 * `AppRouterClient` is the client type derived from it, which is what lets
 * `apps/frontend/src/libs/api/browser.ts` drop its hand-written mirror of the
 * router shape and get the real one instead.
 *
 * Named `api-types.ts`, not `index.ts`: this repo's `src/index.ts` is the process
 * entrypoint (`main()` plus the graceful-shutdown ladder), and a type barrel
 * cannot share that path.
 *
 * TYPE-ONLY ON PURPOSE. Every export below is erased at compile time. Importing
 * a VALUE from this module into the frontend would drag `drizzle`, `pg` and
 * `discord.js` into the browser bundle — which is exactly why the frontend
 * reaches the backend for types only, never for runtime.
 */
import type { InferClientOutputs } from "@orpc/client"
import type { RouterClient } from "@orpc/server"
import type { buildRouter } from "./app/orpc/router.js"
import type { PROCEDURE_GUARD } from "./core/orpc/mutation-guard.js"

export type { buildRouter, InferClientOutputs as InferClientOutput }
export type AppRouter = ReturnType<typeof buildRouter>

/**
 * What one namespace's procedures answer, keyed by procedure name.
 *
 * This is the shape the frontend's view models are declared against, so a
 * backend field rename is a `tsc` error in the component that renders it
 * instead of `undefined` on screen. Before it existed the frontend kept a
 * hand-written mirror in `libs/types/index.ts` and every route cast through
 * `as unknown as` — 21 of them — which is exactly how a renamed field survived
 * both gates.
 *
 * `InferClientOutputs` is the same mapping `RouterClient` uses internally, so
 * these cannot drift from the router: they ARE the router.
 *
 *   type Stats = ProcedureOutput<"dashboard">["stats"]
 */
type RouterClientOutputs = InferClientOutputs<RouterClient<AppRouter>>

export type ProcedureOutput<Namespace extends keyof RouterClientOutputs> =
	RouterClientOutputs[Namespace]

/**
 * What the SPA may call. Identical to `AppRouterClient` except that every
 * procedure behind `mutationProcedure` is `never`.
 *
 * The guard requires a shared secret the browser cannot hold (see
 * `core/orpc/mutation-guard.ts`), so a browser call to one of those procedures
 * can only ever fail. Typing it `never` turns "the UI called a write it cannot
 * authenticate" into a compile error rather than a 401 at runtime. The
 * procedures themselves stay mounted for an operator holding the token.
 *
 * Deriving the exclusion from the guard's own marker — rather than listing
 * procedure names — is what keeps this honest when a second guarded write is
 * added: nothing to remember, nothing to forget.
 */
type GuardedProcedure = { readonly [PROCEDURE_GUARD]: true }

type WithoutGuarded<T> = {
	[K in keyof T]: T[K] extends GuardedProcedure ? never : T[K]
}

export type BrowserRouterClient =
	RouterClient<AppRouter> extends infer Client ? WithoutGuarded<Client> : never

/**
 * The typed client the frontend gets from `createORPCClient`.
 *
 * `RouterClient` is oRPC's own router→client mapping, so this is the REAL shape
 * of the API rather than a hand-written mirror of it. A procedure added to the
 * backend appears here with no type to update — which is the drift that made
 * the old `lib/types/rpc.ts` possible in the first place, where a 170-line
 * mirror had to be kept in step with the router by hand and was cast through
 * `as unknown as` to boot.
 *
 * The client context is `Record<never, never>` because the dashboard has no
 * auth: `context: {}` is what both HTTP transports pass.
 */
export type AppRouterClient = RouterClient<AppRouter>
