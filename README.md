# GMW — Guild Moderation Watcher

A self-hosted watcher for a Discord guild: it captures every message (and the
evidence around it), judges each one against a written policy with an LLM,
deletes what violates it, and shows the whole thing on a dashboard.

It is one Node process, one PostgreSQL database, and one Redis. Everything —
the HTTP dashboard, the Discord capture, and the moderation worker — runs in
`apps/backend/src/index.ts`.

```
┌────────────────────────────── GMW (one process) ──────────────────────────────┐
│                                                                               │
│  Discord ──► capture ──► messages (ai_status = 'pending')                      │
│              │                                                                │
│              │        worker: claim_messages() lease ──► prompt + policy       │
│              │                                        │                       │
│              │                                        ▼                       │
│              │                              LLM (OpenAI-compatible)           │
│              │                                        │                       │
│              │                                        ▼                       │
│              │                              verdicts (clean|deleted|error)    │
│              │                                        │                       │
│              │              verdictNotifier ──► Redis ──► WS ──► dashboard     │
│              │                                        │                       │
│              └──── auto-delete enforcer (polls verdicts) ──► Discord delete    │
│                                            │                                  │
│                                            └──► moderation_actions (audit)    │
└───────────────────────────────────────────────────────────────────────────────┘
```

Two properties the whole design is built around:

- **Capture never waits on the model.** A message is queued by simply being
  written to Postgres with `ai_status = 'pending'`. The worker claims rows with
  a time-boxed lease (`claim_messages()`), so a slow or dead model can never
  stall capture, and a worker killed mid-batch loses nothing — a peer or the
  next boot reclaims the lease.
- **The dashboard never hides an outage.** The HTTP surface starts first and a
  failure in Discord capture or in the worker is logged, not fatal: a process
  that exits takes the dashboard down with it, and a dashboard that is down
  hides the fact that moderation is down.

---

## What gets captured

Wired in `apps/backend/src/app/gateway/lifecycle.ts`:

| Module | Captures |
|---|---|
| `message-capture` | message create / update / delete, edits, threads, channel location (name + topic), embeds, link previews |
| `event-broadcaster` | publishes to Redis: `message_created`, `message_updated`, `message_deleted`, `message_analyzed`, `moderation_action`, `analysis_queue_status` |

Those six events are the whole realtime surface, because they are the ones the
dashboard renders. Reaction, thread, presence, channel-topic and guild-member
capture used to run here as well, each publishing an event nothing subscribed
to; they were deleted rather than wired up.

Background schedulers started alongside: the auto-delete enforcer, verdict
notifier, queue-status publisher, retention sweep, and the weekly moderation
digest.

Capture is filtered by configuration, in three distinct tiers:

| Env | Effect |
|---|---|
| `EXCLUDED_CHANNEL_IDS` / `EXCLUDED_THREAD_IDS` | never stored, never on the dashboard |
| `AI_SKIP_ANALYSIS_CHANNEL_IDS` / `_THREAD_IDS` / `_USER_IDS` | stored and visible, but terminal `skipped` — never judged, never re-claimed |
| `BOT_EXCLUDED_CHANNEL_IDS` | bot messages ignored in those channels; bot detection stays on elsewhere |

A thread stores its **parent's** id in `channel_id`, so listing a channel in a
skip list also exempts every thread under it — but a skip list cannot address a
single thread by its own id through the channel list. Use
`AI_SKIP_ANALYSIS_THREAD_IDS` for that.

---

## The moderation model

See [Prompt, aturan, dan alur AI](PROMPTS.md) for the runtime prompt map,
rule precedence, moderation pipeline, and chatbot flow.

### Two columns, two different questions

| Column | Answers |
|---|---|
| `messages.ai_status` | *Where is this in the queue?* `pending → claimed → analyzed`, plus `retry_wait`, `dead`, `skipped`. Enforced by a CHECK constraint in the schema. |
| `verdicts.status` | *What did the judge decide?* `clean` \| `deleted` \| `error`. |

`ai_status` never carries the outcome. A consumer that needs "judged clean"
versus "not judged yet" must join `verdicts` — filtering on `ai_status` for a
judgement reads the wrong column and returns nothing.

There is no severity tier and no review tier. `verdicts.status` **is** the
decision, and `verdicts.reason` is required (non-empty) whenever the status is
`deleted`, so every deletion is auditable and appealable. `error` is not a
middle tier: it means the model could not read the message, and it never
authorises a deletion.

### Enforcement

The enforcer (`startAutoDeleteEnforcer` in `plugins/ai-moderation/scheduler.ts`)
polls `verdicts` every 5s (bounded batch of 10), never the worker and never
Redis, so the two halves stay decoupled: the gateway reads, the worker writes,
neither waits on the other. A row is considered exactly once, recorded in a
sentinel column on the verdict itself so the decision survives a restart and is
visible on the dashboard.

Auto-delete has no dry-run and no disable switch, but it does have gates:

- `AUTO_DELETE_MIN_CONFIDENCE` (default `0.5`)
- `AUTO_DELETE_ALLOWED_CATEGORIES`, `AUTO_DELETE_EXCLUDED_CHANNEL_IDS`,
  `AUTO_DELETE_EXCLUDED_USER_IDS`, `AUTO_DELETE_EXEMPT_ROLE_IDS`
- a verdict of `error` is never eligible
- a bare-link post with no resolved preview is not judgeable and is not deleted
- a message whose sender set `SUPPRESS_EMBEDS` carries no evidence at all and
  is never deleted, at any confidence
- nickname violations reset the nickname instead of deleting the message when
  the evidence supports it (`AUTO_NICKNAME_RESET_COOLDOWN_MS`); when the message
  body violates in its own right, BOTH are enforced — the message is deleted and
  the nickname is reset, and each is written as its own `moderation_actions` row

### Enforcement follows the violation CATEGORY, not the model's opinion

Which action a verdict gets is DERIVED (`actionForCategories` in
`plugins/ai-moderation/parser.ts`), and eligibility (`isEligibleForAutoDelete`)
is decided in `plugins/ai-moderation/eligibility.ts`. Neither reads the model's
`action` field:

- a category set made up entirely of NAME categories (`offensive_nickname`,
  `offensive_username`) is enforced on the NAME — nickname reset, message kept
- any other violating category is enforced on the MESSAGE — message deleted
- `error` is inert: "could not judge" is not evidence, so it never authorises
  enforcement

The model still names the CATEGORY, which is judgement and where it is
reliable; it no longer decides what happens. Production had 51 verdicts
correctly categorised `offensive_nickname` whose model-supplied action still
deleted the message and left the nickname untouched, and the claimed reset never
once ran. `verdicts.action` is now a record of the derived outcome, not an input.

`AUTO_DELETE_EXEMPT_ROLE_IDS` (defaults to the admin and bot roles) skips the
NICKNAME RESET only. Discord answers `50013 Missing Permissions` for
`setNickname` against a member whose top role outranks the account's, so the
PATCH is not attempted for those members — but the exemption says nothing about
deleting, which needs `MANAGE_MESSAGES` in the channel. Gating deletion on the
role would exempt the server's admins from moderation entirely, which is exactly
backwards: they are the members most able to abuse it.

Every attempt writes a `moderation_actions` row (`pending` / `executed` /
`failed`) — that table, not `messages.deleted_at`, is how you tell what the
bot did. `deleted_at` is written only from Discord's own delete event and fires
for moderator deletions too; `verdicts.auto_delete_state` is what identifies
the bot as the deleter.

### Evidence must reach the prompt

The commonest defect class in this codebase is not a bad model — it is
evidence that was captured, stored, and never interpolated into the prompt.
The rules, the few-shot examples, and the machine-checkable output contract all
live in `plugins/ai-moderation/policy.ts`. Nothing imports `OUTPUT_CONTRACT` at
runtime — it is prose for the model — so the guard is the prompt-wiring tests,
which assert the *captured prompt* actually carries the evidence:
`tests-gateway/linkEmbedEvidence.test.ts`,
`tests-gateway/channelContextWiring.test.ts`,
`tests-gateway/promptAuthorIdentity.test.ts`.

When adding a new evidence source, follow the shape the link fix established:
capture into `metadata`, add a `format*ForPrompt` helper next to the other
capture→prompt helpers, **select the column in the claim query**, interpolate
it, and add a rule block to `apps/backend/src/plugins/ai-moderation/policy.ts`
— then assert on the *prompt*, because a unit test on the formatter alone passes while
the feature stays inert.

---

## Repository layout

```
apps/
  backend/
    src/
      index.ts                     process entry: HTTP → capture → worker, reverse on shutdown
      core/                        shared infrastructure and plugin contracts
        config/                    validated environment + guild scope helpers
        database/                  drizzle schema, pool, migration runner
        contracts/  errors/  utils/ shared types and pure helpers
        events/  redis/  metrics/  discord/  uploads/
        orpc/                      mutation guard + shared input builders
        plugins.ts                 typed service/router composition
      plugins/                     one file or one directory per feature
        index.ts                   explicit RPC plugin registry
        dashboard/                 routes, service, repository, insights
        messages.ts                routes, schemas, service, repository
        moderation.ts  config.ts  ui-state.ts
        chatbot/                   routes, service, tools, repository, schemas
        health.ts                  HTTP health/status/metrics routes
        ai-moderation/             policy, verdicts, enforcement and worker
        message-capture/           Discord capture and persistence
        user-summary/              daily per-member summaries (one LLM call/member/day)
        retention.ts  monitor.ts   cleanup, digest, pipeline metrics, queue status
        attachment-upload.ts       Telegram upload of captured media
      app/                         runtime composition and transport wiring
        composition.ts             constructs services after database startup
        http/  orpc/  ws/          shared HTTP and WebSocket surfaces
        gateway/                   Discord bootstrap and lifecycle
    drizzle/migrations/            0000_baseline.sql = the schema of record
    tests/  tests-gateway/         vitest suites (unit + Postgres-backed)
  frontend/
    src/routes/                    TanStack Router routes (the three dashboard pages)
    src/libs/navigation.ts         single source of truth for nav + command palette
infra/
  systemd/                         the two units the deploy installs
scripts/                           deploy, reset, migration helpers
.github/workflows/                 ci.yml (PRs) and deploy.yml (push to main)
```

Deployment has exactly three moving parts, and none of them is a container:

    browser -> Cloudflare -> Caddy :443 (TLS) -> :4001 backend | :4017 serve.mjs
                                  systemd units: gmw-backend, gmw-frontend

There is no Docker, no docker-compose, no nginx and no registry image in this
repo. `infra/` holds the systemd units only; the Caddy site block lives in the
`asepharyana/infra` repo (`infra/caddy/Caddyfile.prod`) because Caddy serves
every app on that host, not just this one.

Dependency rules: `app → plugins → core`. Core imports no plugin or application
module; plugins never import application composition. Cross-feature contracts
belong in `core/contracts/`. Feature services keep constructor injection, with
repositories, schemas, pure rules and procedures in the same file as the
service that owns them. No legacy layer directories or compatibility re-exports
remain.

A plugin is either one flat module (`plugins/<feature>.ts`) or one directory
with an `index.ts` public surface (`plugins/<feature>/`). Both are the same
thing: one feature owning its routes, service, repository, schemas and helpers.
The directory form exists for the four features whose single file crossed a
thousand lines, and its internal split follows one rule — a module may only
import a sibling inside its own feature, never reach into another feature's
internals. `plugins/ai-moderation/` is the reference:

    llm.ts  policy.ts  parser.ts  fingerprint.ts      no database, no Discord I/O
    eligibility.ts  audit.ts  logging.ts               pure rules
    vision-cache.ts  vision.ts                         media description
    worker-context.ts  worker-claim.ts  worker-analyze.ts
    worker-persist.ts  worker-failure.ts  worker-run.ts  worker-loop.ts
                                                       one step per module
    actions.ts  scheduler.ts  notifier.ts  startup.ts  background features
    index.ts                                           the public surface

`worker-context.ts` holds the worker's fields and its three thin entry points
(`start`, `stop`, `runOnce`); every step the loop takes is an exported function
over that context, so the loop can be read without scrolling a 1 300-line class.

RPC plugins export a plugin object with `createService(context)` and
`createRouter(service)`. Add it
once to `plugins/index.ts`; the typed registry constructs its service after
database initialization and exposes its procedures over both
HTTP and WebSocket `/trpc`. Importing a plugin opens no database connection and
starts no listener. Health supplies HTTP routes; capture and background features
are wired by the gateway lifecycle or process entrypoint.

Keep API namespaces and response shapes stable when moving implementations.
`tests/pluginRoutes.test.ts` checks the public surface, pagination, defaults,
mutation guards and HTTP dispatch; `tests/pluginArchitecture.test.ts` enforces
the dependency direction.

---

## The dashboard

Three destinations. `navItems` in `apps/frontend/src/libs/navigation.ts` is
the only source of truth — the rail, the mobile dock and the command palette
all read it.

| Route | What it shows |
|---|---|
| `/dashboard` | guild-wide moderation health, activity, top channels |
| `/messages` | live message stream with verdict and queue state |
| `/moderation` | verdicts, enforcement actions, trends, coverage |

Backend routers: `dashboard`, `messages`, `moderation`, `chatbot`, `config`,
`uiState`. Reads are public. `chatbot.clearHistory` is scoped by an opaque
per-browser actor id; `uiState.update` requires the `x-mutation-token` header
(`core/orpc/mutation-guard.ts`) and is therefore **not callable from the
browser** — the typed client maps it to `never`, and the procedure exists for an
operator holding the token.

Realtime: capture publishes to Redis, `app/ws/server.ts` republishes to
the browser, `verdictNotifier` polls `verdicts` so badges update live, and
`startQueueStatusPublisher` (`plugins/monitor.ts`) pushes the queue snapshot the
ribbon and the top-bar pulse render. Both ends of that wire are declared once
each and asserted to match by `apps/frontend/src/libs/ws/events.test.ts`.

---

## Getting started

Requirements: Node ≥ 22.12, pnpm 10, PostgreSQL, Redis.

```bash
pnpm install
cp .env.example .env               # fill in the required values
set -a; source .env; set +a        # the server reads process.env directly —
                                   # only the migration CLI (migrate.ts) does
                                   # `import "dotenv/config"`. Without this,
                                   # `pnpm run dev` boots with no config.
pnpm run dev                       # backend (tsx watch) + frontend (vite), both
                                   # projects
```

`.env` is gitignored. Everything it should contain is documented in
`.env.example`; production values live in secrets, not in the file.

Minimum configuration to boot:

| Var | Why |
|---|---|
| `DISCORD_TOKEN` | required — the capture client cannot start without it |
| `MONITOR_GUILD_ID` | the guild being watched |
| `DATABASE_URL` (or `POSTGRES_*`) | required |
| `REDIS_URL` | event bus and command channel |
| `AI_LLM_API_KEY` | **required** — the gateway refuses to start without LLM credentials. There is no on/off switch for moderation: a half-applied env must not leave the queue silently unmoderated, which is indistinguishable from "nothing was violating" |

Migrations run automatically at gateway bootstrap (`runMigrations()`), so a
fresh database needs no manual step.

Ports — note the mismatch before you debug a blank dashboard:

| Where | Port |
|---|---|
| backend HTTP/WS (`WEBSERVER_PORT`) | **4001** — the zod default, the Caddy upstream, the systemd unit's health check and the Vite dev proxy all agree on it, so a local run needs no override |
| Vite dev server | `5173`, proxying `/trpc` and `/ws` to `GMW_DEV_BACKEND_PORT` (default `4001`) |
| frontend preview | `4017` |
| Caddy | `443` is the public entry: `/api/*`, `/ws`, `/trpc/*` go to the backend on 4001, everything else to the frontend on 4017. The site block is in the `asepharyana/infra` repo, not here |
| metrics | no port of its own — `/api/metrics` on `4001`, the one scrape endpoint |

---

## Verification

Five gates, all must exit 0:

```bash
pnpm run typecheck
pnpm run lint
pnpm run test
pnpm run build
pnpm run lint:design
```

Or as the CI runs them, from the repo root: `pnpm run typecheck; pnpm run lint;
pnpm run test; pnpm run build; pnpm run lint:design`.

Every gate goes through `pnpm run`, never a bare `moon` — `moon` is not on PATH
in the runner's shell, so a raw `moon run :typecheck` dies with exit 127 before
any check runs.

One extra task, `pnpm exec moon run backend:db-check`, exits 2 **by design**:
the repo has no drizzle baseline snapshot, so it cannot evaluate migration
drift. CI marks it `continue-on-error`. That is not a failure.

### Tests

`apps/backend` runs vitest (`tests/**` and `tests-gateway/**`).
`tests/setup-env.ts` sets synthetic env *before* any module imports the config
singleton — that ordering is load-bearing, since `loadConfig()` validates at
import time — and points `DATABASE_URL` at a dead port on purpose so a unit test
that accidentally opens a pool fails loudly.

Postgres-backed files take their own throwaway schema via
`tests-gateway/isolated-pool.ts`. To run them you need a real test database and
`TEST_DATABASE_URL` set (see `.env.test.example`); in CI,
`GMW_REQUIRE_TEST_DB=1` makes a file that cannot build its schema **fail**
rather than skip, because a missing database used to read as 21 silently
skipped files against a green run.

---

## Deployment

CI is the deploy path. `.github/workflows/deploy.yml` runs on every push to
`main`: test → build → ship to the VPS, restarting the services and failing the
step if the backend is not active afterwards. `.github/workflows/ci.yml` runs
the same checks on pull requests and on pushes to any other branch — it is the
gate in front of the deploy.

Service definitions live in `infra/systemd/`:

| Unit | Role |
|---|---|
| `gmw-backend` | HTTP/oRPC/WS + Discord capture + moderation worker; env from Bitwarden via `bws-exec gmw` |
| `gmw-frontend` | the built SPA |

There is no proxy unit. Caddy on the host terminates TLS and routes
`/api/*`, `/ws`, `/trpc/*` to `127.0.0.1:4001` and everything else to
`127.0.0.1:4017`. Its site block is tracked in the `asepharyana/infra` repo at
`infra/caddy/Caddyfile.prod` and deployed by that repo's own workflow — editing
it here would change nothing.

Runtime secrets are not on disk: `bws-exec gmw` fetches the app's env from
Bitwarden Secrets Manager at every start. Do not hand-edit env on the server —
rotating a value means editing the secret and restarting the unit.

A deploy **never touches runtime data**. It builds, switches the release symlink,
restarts the units, and leaves every row in place; migrations run on boot and skip
what the ledger already records.

Wiping is a separate, manual operation — destructive, no undo:

```bash
scripts/reset-data.sh --dry-run   # list the tables and their row counts
scripts/reset-data.sh             # drop the schema, restart the backend
```

An empty database is still a state every view must render — a fresh host starts
empty, and `guilds = []` with `monitorGuildId` coming from env is normal — but it
is no longer something a deploy produces.

---

## Observability

- **Logs** — pino, child loggers per subsystem (`capture`, `ai-moderation`,
  `auto-delete-enforcer`, `command-handler`). `LOG_LEVEL` sets the level,
  `VERBOSE=true` emits every `discord.js` debug line instead of only
  errors/streams.
- **Metrics** — `/api/metrics` on the backend port: prom-client's registry plus
  this process's own `bete_*` pipeline gauges, concatenated into one Prometheus
  document. There is no separate metrics port any more.
- **Trace** — each judged batch carries a `traceId()`, the last 12 characters of
  a snowflake. A `WHERE id IN (...)` lookup on it returns nothing; query
  `right(id, 12)` instead.

### Quick diagnosis

| Symptom | Look here |
|---|---|
| Results "disappeared" from the dashboard | almost never data loss. Query the join the dashboard reads (`messages ⨝ verdicts` where `ai_status = 'analyzed'`), then the worker log for a repeating `claimed-batch` with the same ids and a growing `avgWaitMs` — that is queue starvation, not loss |
| Empty analysis queue | `claim_messages()` only picks up rows with `deleted_at IS NULL`, so a message deleted in Discord while still pending is correctly skipped, not stalled. Retention (`RETENTION_MESSAGES_DAYS`, default `0` = off) hard-deletes expired rows outright rather than marking them |
| A verdict reads as nonsense | evidence that never reached the prompt. In order: is the column in the claim SELECT, does the formatter have a caller, is it interpolated into the prompt body |
| Everything comes back `clean` | the writer, not the prompt — check what `verdicts.status` was bound to, not what the model said |
| The bot deleted nothing | count the audit rows: `SELECT count(*) FROM moderation_actions`. A feature that has never produced a row is not working |
| Config throws at import | `loadConfig()` refuses to boot when `NODE_ENV=production` and `MUTATION_TOKEN` is missing or under 16 chars; a missing secret crash-loops the unit |

---

## Design invariants

Do not undo these without an argument that addresses why they were introduced:

1. **One decision column.** `verdicts.status` is the whole judgement. Do not
   re-add `severity`, `recommended_action`, or any second field encoding the
   same decision — two fields for one decision is what forced an arbitration
   function to exist the first time. `reason` is different in kind: it is
   evidence about a deletion, not a competing verdict.
2. **The queue is the database.** No in-process `Map`, scheduler, or cooldown
   may become load-bearing. Correctness is enforced by `claim_messages()` and
   the deferred trigger, not by control flow in `worker.ts`.
3. **A message we cannot read is never auto-deleted**, at any confidence —
   including `SUPPRESS_EMBEDS` and a link whose preview Discord never resolved.
   The model handed a blank still emits a confident verdict.
4. **The name and the history are references, never verdict drivers.** The
   prompt says so explicitly: past verdicts carried in the conversation-history
   block cannot change status, action, score, confidence or flags, and the
   `author` attribute is not message content. Keep the anti-invention half
   intact when reworking it.
5. **Two dispositions only.** A message that should be judged again is
   rescheduled with a cap and a backoff; a message that will never be judged is
   `skipped`. There is deliberately no uncapped release — adding one back is how
   six rows reached 3000+ attempts and starved the queue.
6. **Evidence is rendered as attributes of `<message>`, never as a sibling
   element**, and it degrades to `""` per attribute rather than to an empty
   value that asserts "this channel has no purpose".
7. **The system prompt is built last** — after vision descriptions and history
   lookups resolve — because every one of those flags is part of the prompt
   cache key.
8. **A deploy never touches runtime data.** Wiping is `scripts/reset-data.sh`,
   run by hand, and it restarts the backend itself.

## Releases

Every push to `main` is analysed by [semantic-release](https://semantic-release.gitbook.io/).
The commit prefix decides the version bump — nobody types a version number:

| Commit | Result |
|---|---|
| `feat(scope): …` | minor bump |
| `fix(scope): …` | patch bump |
| `BREAKING CHANGE:` in the footer | major bump |
| `chore`, `ci`, `docs`, `refactor`, `test`, `build` | patch bump, or no release at all |

A release publishes a git tag, a GitHub Release and the changelog, and that is
all it does. **No container images are built.** Deployment runs from the git
checkout on the VPS (`scripts/deploy-direct.sh` clones the commit, installs,
builds, switches `/opt/gmw/current` and restarts the units), so an image would be
a second artifact that nothing deploys from.

### If a release fails

Check the run, then fix forward with a normal commit — do not re-tag by hand:

```bash
gh run list --workflow=release.yml --limit 5
gh run view <run-id> --log-failed
```

A run that published no tag is normal for a `chore` push: there was nothing to
release, so no version was derived.

### Autonomous recovery

Moderation runs without a human review gate. Transport failures, omitted results,
and per-message analysis errors retry with exponential backoff capped at 15 minutes.
`AI_ANALYSIS_MAX_ATTEMPTS` switches failed work into a 15-minute cooldown (`dead`),
then workers automatically reclaim it. Attempts and error evidence are preserved.
Existing `dead` rows and older error verdicts are recovered automatically; errors
never authorize deletion or become clean verdicts. The dashboard reports this as
**Auto-recovery**. Provider outages remain visible while recovery continues. Failed enforcement also
becomes eligible for another attempt after a 15-minute cooldown.
