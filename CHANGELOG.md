# [1.33.0](https://github.com/MythEclipse/GMW/compare/v1.32.2...v1.33.0) (2027-01-02)


### Features

* **frontend:** improve loading feedback across the interface ([2ead5f5](https://github.com/MythEclipse/GMW/commit/2ead5f5c640594cdf9146ccbfbed029687d3ba14))

## [1.32.2](https://github.com/MythEclipse/GMW/compare/v1.32.1...v1.32.2) (2027-01-01)


### Bug Fixes

* **moderation:** make suppressed-embed media analysis explicit in verdicts ([#61](https://github.com/MythEclipse/GMW/issues/61)) ([d69fea9](https://github.com/MythEclipse/GMW/commit/d69fea92f5127d9714551195e4a7c0ee3a33702d))

## [1.32.1](https://github.com/MythEclipse/GMW/compare/v1.32.0...v1.32.1) (2027-01-01)


### Bug Fixes

* **discord:** throttle and retry Components V2 REST fetches ([1408fd8](https://github.com/MythEclipse/GMW/commit/1408fd814535bc7aa4c58a3b6044fa12ff7f1f84))

# [1.32.0](https://github.com/MythEclipse/GMW/compare/v1.31.3...v1.32.0) (2027-01-01)


### Features

* **discord:** capture and moderate Components V2 messages ([#58](https://github.com/MythEclipse/GMW/issues/58)) ([7505ddd](https://github.com/MythEclipse/GMW/commit/7505dddbe90c3763351b797718fe489114d2c366))

## [1.31.3](https://github.com/MythEclipse/GMW/compare/v1.31.2...v1.31.3) (2027-01-01)


### Bug Fixes

* **moderation:** close embed detection gaps in AI moderation pipeline ([65eca6e](https://github.com/MythEclipse/GMW/commit/65eca6e4bec07d00a52e9822bd7e8479ed41960c))

## [Unreleased]

### Bug Fixes

* **ci:** run `cargo test -- --test-threads=1` so the shared-schema database tests do not race each other

### Features

* **ci:** unify CI/CD around static musl builds and a multi-arch container image:
  * `ci.yml` splits into parallel `rust` (fmt, clippy, tests against PostgreSQL) and `frontend` (typecheck, lint, build) gates
  * `release.yml` is tag-driven: it validates `vX.Y.Z` against `Cargo.toml`/`Cargo.lock`, builds the frontend once, builds `x86_64`/`aarch64` musl binaries once each, attaches `gmw-linux-<arch>.tar.gz` to the GitHub Release, and publishes `ghcr.io/mytheclipse/gmw:<version>`/`:latest` from those prebuilt binaries
  * `deploy.yml` builds the musl amd64 payload as an artifact and lets the VPS pull it from GitHub instead of receiving an `scp` upload
* **docker:** add a single-stage `alpine:3.21` `Dockerfile` that packages the prebuilt musl binary with assets, a non-root user, and a `/up` healthcheck

### Build System

* **deps:** switch Serenity to `rustls_backend` so static musl builds no longer require an OpenSSL toolchain

### Bug Fixes

* **ci:** use the Postgres service password in `DATABASE_URL` so `cargo test` acquires the schema advisory lock

### Bug Fixes

* **frontend:** add accessible loading feedback for boot, navigation, refreshes, filters, pagination, analysis, assistant, locale changes, and message media; preserve readable data during refresh and cover loading flows with Chromium browser tests

* **moderation:** close embed detection gaps in the AI moderation pipeline:
  * reply-preview embeds (`details.reply.embeds`) now reach the prompt and their media is queued for vision analysis
  * history embed cues now include `fields`, `footer`, and `author` (fields truncated; cap stays at 3 embeds)
  * `details.embeds` now exposes `imageUrl`/`thumbnailUrl`/`videoUrl` so the model knows media existed even when vision failed
  * embed media is prioritized ahead of metadata attachments under the 6-media cap so embeddings are no longer starved
  * `details.suppressedEmbeds` now reaches the model when a message hides its embeds
  * policy prompt documents the new embed media URL fields and `suppressedEmbeds` flag

### Features

* **discord:** capture, display, and moderate Discord Components V2 (`IS_COMPONENTS_V2`) messages whose content is hidden from the gateway by fetching the authoritative REST payload:
  * flatten Container/Section/TextDisplay/Thumbnail/MediaGallery/File/Button trees into normalized `text`, `media`, `file`, and `button` metadata items with `componentText`, `rawFlags`, and deduped links
  * fall back to component text for encrypted storage, dashboard cards, and AI prompt content, and include components in the evidence signature so edits trigger re-analysis
  * enqueue component media for vision analysis and expose Components V2 text/media/files in the dashboard
  * backfill claimed historical rows lazily and add `gmw:requeue-components-v2` to re-queue suppressed-embed empty-content messages
* **discord:** throttle and retry Components V2 REST fetches so batch backfill stays under Discord's 5 req/s per-bucket limit instead of silently dropping messages on 429
* **moderation:** clarify that `suppressedEmbeds` only hides link previews (Components V2/media descriptions remain the message's actual content) and require `analysis` to describe concrete visual details from `media_descriptions` (`v2.13-rust`)
* **frontend:** render Components V2 video media with a video player and hide the "embed hidden" note when component content was recovered

## [1.31.2](https://github.com/MythEclipse/GMW/compare/v1.31.1...v1.31.2) (2026-12-31)


### Bug Fixes

* **deps:** bump ws to 8.23.4 for GHSA-25qv-j4h4-x525, GHSA-w7p6-25gg-jppr ([7d91846](https://github.com/MythEclipse/GMW/commit/7d9184608ba549659dfcfa85c823cc9c8b2b503a))


### Reverts

* restore tree to 4ef05cdf (v1.29.2) ([9d5bb29](https://github.com/MythEclipse/GMW/commit/9d5bb29a0fd4cc673a3d12dcf2df5155cf7372c5))

## [1.29.2](https://github.com/MythEclipse/GMW/compare/v1.29.1...v1.29.2) (2026-12-30)


### Bug Fixes

* **moderation:** pass channel name and topic to AI moderation prompt ([0b32cc3](https://github.com/MythEclipse/GMW/commit/0b32cc3222c5606bcaef0de6799f6444e60e1c63))

## [1.29.1](https://github.com/MythEclipse/GMW/compare/v1.29.0...v1.29.1) (2026-12-29)

# [1.29.0](https://github.com/MythEclipse/GMW/compare/v1.28.2...v1.29.0) (2026-12-29)


### Features

* **welcome:** add secondary channel mention and grayscale goodbye card ([3702087](https://github.com/MythEclipse/GMW/commit/370208732b321508f70100d4fa5186d20332e169))

## [1.28.2](https://github.com/MythEclipse/GMW/compare/v1.28.1...v1.28.2) (2026-12-29)


### Bug Fixes

* auto-fix code quality ([4081af6](https://github.com/MythEclipse/GMW/commit/4081af6df484d7dafca9e0d93b607c9fd1fdd83f))
* auto-fix code quality ([66af981](https://github.com/MythEclipse/GMW/commit/66af981b94342ebff9d95f68207c6af5280b3be9))

## [1.28.1](https://github.com/MythEclipse/GMW/compare/v1.28.0...v1.28.1) (2026-12-27)


### Bug Fixes

* clear rustls advisories, require AI_LLM_API_KEY in production, CSPRNG visitor id ([a5c6d41](https://github.com/MythEclipse/GMW/commit/a5c6d419c19a8030d8a00a2e1f4cb3067e3e5c46))

# [1.28.0](https://github.com/MythEclipse/GMW/compare/v1.27.1...v1.28.0) (2026-12-26)


### Bug Fixes

* **ai:** make SDK agent test independent of AI_LLM_API_KEY ([057599f](https://github.com/MythEclipse/GMW/commit/057599fd54f92ee9bfe5ccf43578d62800e335e3))


### Features

* **ai:** upgrade to laravel-rust 0.5 and migrate agent to AI SDK ([19d500c](https://github.com/MythEclipse/GMW/commit/19d500c49fa229bae52979bf851ef1e36ee1ef75))

## [1.27.1](https://github.com/MythEclipse/GMW/compare/v1.27.0...v1.27.1) (2026-12-22)


### Bug Fixes

* **deps:** align vite-plus 1.11.1 with vite-plus-core 8.4.4001 ([069d994](https://github.com/MythEclipse/GMW/commit/069d994a5641bf3b504fe3cf1f5667679d2462ec))

# [1.27.0](https://github.com/MythEclipse/GMW/compare/v1.26.9...v1.27.0) (2026-12-21)


### Features

* complete laravel-rust starter files and upgrade to 0.4 ([#39](https://github.com/MythEclipse/GMW/issues/39)) ([0e8a6a6](https://github.com/MythEclipse/GMW/commit/0e8a6a6eda32236377fe81c20142621565d6f968))

## [1.26.9](https://github.com/MythEclipse/GMW/compare/v1.26.8...v1.26.9) (2026-12-21)


### Bug Fixes

* auto-fix code quality ([d951d65](https://github.com/MythEclipse/GMW/commit/d951d65981bdccafe0f5623a7744d23f83c27f88))

## [1.26.8](https://github.com/MythEclipse/GMW/compare/v1.26.7...v1.26.8) (2026-12-21)

## [1.26.7](https://github.com/MythEclipse/GMW/compare/v1.26.6...v1.26.7) (2026-12-20)


### Bug Fixes

* auto-fix code quality ([35cdd78](https://github.com/MythEclipse/GMW/commit/35cdd7810c3ce978ac07a0b52dcce767563121e4))
* auto-fix code quality ([9b461e9](https://github.com/MythEclipse/GMW/commit/9b461e93804bd3a95f814b5af7a399b6f91f9c61))

## [1.26.6](https://github.com/MythEclipse/GMW/compare/v1.26.5...v1.26.6) (2026-12-20)


### Bug Fixes

* **frontend:** update realtime message cards incrementally ([#35](https://github.com/MythEclipse/GMW/issues/35)) ([9725750](https://github.com/MythEclipse/GMW/commit/9725750a54ab589732893c9016463ce966046c05))

## [1.26.5](https://github.com/MythEclipse/GMW/compare/v1.26.4...v1.26.5) (2026-12-20)


### Bug Fixes

* **moderation:** harden analysis, enforcement, and capture pipeline ([#34](https://github.com/MythEclipse/GMW/issues/34)) ([c25bcb9](https://github.com/MythEclipse/GMW/commit/c25bcb95244af57c981ad81ef0ab967a8dbac066))

## Unreleased


### Features

* **ai:** upgrade to laravel-rust 0.5 and migrate agent, moderation, vision, and summary clients to the Laravel AI SDK

### Bug Fixes

* **moderation:** harden analysis, enforcement, and capture pipeline
* **frontend:** update realtime message cards incrementally instead of reloading whole pages

## [1.26.4](https://github.com/MythEclipse/GMW/compare/v1.26.3...v1.26.4) (2026-12-20)


### Bug Fixes

* **moderation:** allow light casual exclamations while keeping zero tolerance for sexual content ([fc3bce0](https://github.com/MythEclipse/GMW/commit/fc3bce04a3a7eeb86cd23e90f7665a45c610d511))

## [1.26.3](https://github.com/MythEclipse/GMW/compare/v1.26.2...v1.26.3) (2026-12-20)


### Bug Fixes

* **moderation:** remove hardcoded insult matching, tighten split-bypass, and normalize categories ([d06c673](https://github.com/MythEclipse/GMW/commit/d06c673668597c2f63998315dd68c180881a535a))

## [1.26.2](https://github.com/MythEclipse/GMW/compare/v1.26.1...v1.26.2) (2026-12-19)

## [1.26.1](https://github.com/MythEclipse/GMW/compare/v1.26.0...v1.26.1) (2026-12-19)


### Bug Fixes

* **moderation:** require concrete link or scam evidence before flagging phishing ([37aceec](https://github.com/MythEclipse/GMW/commit/37aceecacab15d9a4a008a3c533d250f73cf3d99))

# [1.26.0](https://github.com/MythEclipse/GMW/compare/v1.25.3...v1.26.0) (2026-12-19)


### Features

* **branding:** overhaul pixelated branding, logo assets, and SSR SEO metadata ([560a793](https://github.com/MythEclipse/GMW/commit/560a7931353b022293f2ec106ab955917377dc0d))

## [1.25.3](https://github.com/MythEclipse/GMW/compare/v1.25.2...v1.25.3) (2026-12-18)

## [1.25.2](https://github.com/MythEclipse/GMW/compare/v1.25.1...v1.25.2) (2026-12-18)


### Bug Fixes

* **moderation:** decode gifv mp4 via video extractor and curb media hallucinations ([db88244](https://github.com/MythEclipse/GMW/commit/db882441841ca558640cecf36ce5f75a9d7bec69))

## [1.25.1](https://github.com/MythEclipse/GMW/compare/v1.25.0...v1.25.1) (2026-12-18)


### Bug Fixes

* **moderation:** enforce strict server rules and drop clean prior_verdict precedent ([fa3abff](https://github.com/MythEclipse/GMW/commit/fa3abff32f1a5ad871766d9c0ae33dce0acd8b05))

# [1.25.0](https://github.com/MythEclipse/GMW/compare/v1.24.0...v1.25.0) (2026-12-17)


### Features

* **moderation:** record and display chained reasoning_chain per verdict ([6740017](https://github.com/MythEclipse/GMW/commit/67400177e2f14d2d7374b6ef2bf3bc9846f30b0c))

# [1.24.0](https://github.com/MythEclipse/GMW/compare/v1.23.3...v1.24.0) (2026-12-17)


### Features

* **moderation:** overhaul analysis flow to per-channel chaining with 10k token context ([0cf940e](https://github.com/MythEclipse/GMW/commit/0cf940ecccf10115a4e9fa358708bda07c6bdb2d))

## [1.23.3](https://github.com/MythEclipse/GMW/compare/v1.23.2...v1.23.3) (2026-12-15)


### Bug Fixes

* **policy:** update POLICY_VERSION to v2.2 and refine moderation prompts ([51c6f36](https://github.com/MythEclipse/GMW/commit/51c6f362bf809676544fd13f8825b19367d1afee))

## [1.23.2](https://github.com/MythEclipse/GMW/compare/v1.23.1...v1.23.2) (2026-12-15)


### Bug Fixes

* **ops:** do not restart writers twice at the end of reset-data.sh ([001528d](https://github.com/MythEclipse/GMW/commit/001528d8f4b1854d2e1fca838d3c339beb05b6bd))

## [1.23.1](https://github.com/MythEclipse/GMW/compare/v1.23.0...v1.23.1) (2026-12-15)


### Bug Fixes

* **moderation:** decide skipped at capture time so it never flashes on the dashboard ([b19a3cf](https://github.com/MythEclipse/GMW/commit/b19a3cf762fa6f3a9e863f7333b527116e01f495))
* **ops:** rewrite reset-data.sh for the laravel-rust units and migrate:fresh ([3008faa](https://github.com/MythEclipse/GMW/commit/3008faacc1f8d116b21df7184791c9d1cf724974))

# [1.23.0](https://github.com/MythEclipse/GMW/compare/v1.22.1...v1.23.0) (2026-12-15)


### Features

* **moderation:** inspect links and describe GIF/video media before judging ([8d17680](https://github.com/MythEclipse/GMW/commit/8d1768077e74b9ca44480fd0a0ffbe1c67dd1c64))

## [1.22.1](https://github.com/MythEclipse/GMW/compare/v1.22.0...v1.22.1) (2026-12-15)


### Bug Fixes

* **ui:** make the light theme a real light theme ([8f39ecc](https://github.com/MythEclipse/GMW/commit/8f39ecc037c432446f161e49f98f00bde7d00e77)), closes [#0a6a52](https://github.com/MythEclipse/GMW/issues/0a6a52) [#56677b](https://github.com/MythEclipse/GMW/issues/56677b) [#5c6b7c](https://github.com/MythEclipse/GMW/issues/5c6b7c) [#7b8c9e](https://github.com/MythEclipse/GMW/issues/7b8c9e)

# [1.22.0](https://github.com/MythEclipse/GMW/compare/v1.21.1...v1.22.0) (2026-12-15)


### Features

* **ui:** rewrite the dashboard style as the Nocturne console ([adf9198](https://github.com/MythEclipse/GMW/commit/adf9198056f880859752495d6d36ae4d0fc1579d))

## [1.21.1](https://github.com/MythEclipse/GMW/compare/v1.21.0...v1.21.1) (2026-12-15)


### Bug Fixes

* **ui:** hide skipped messages from the dashboard and restore realtime updates ([fe274ec](https://github.com/MythEclipse/GMW/commit/fe274ec9a9f89d821a4afb6ba545f2b95cc1d4a6))

# [1.21.0](https://github.com/MythEclipse/GMW/compare/v1.20.8...v1.21.0) (2026-12-15)


### Features

* **capture:** capture rich message parts and render them in the dashboard ([c42f09c](https://github.com/MythEclipse/GMW/commit/c42f09c9525123431c3dc6b4d32c733e964d5130))

## [1.20.8](https://github.com/MythEclipse/GMW/compare/v1.20.7...v1.20.8) (2026-12-15)


### Bug Fixes

* **moderation:** skip AI analysis in private channels hidden from [@everyone](https://github.com/everyone) ([492f028](https://github.com/MythEclipse/GMW/commit/492f02816ad88ba76aa71e89b5a94138211a7b47))

## [1.20.7](https://github.com/MythEclipse/GMW/compare/v1.20.6...v1.20.7) (2026-12-15)


### Bug Fixes

* **ui:** decrypt verdict reason and hide ciphertext in moderation views ([159e56e](https://github.com/MythEclipse/GMW/commit/159e56e425162adfb857fb025e088491c460766e))

## [1.20.6](https://github.com/MythEclipse/GMW/compare/v1.20.5...v1.20.6) (2026-12-13)


### Bug Fixes

* auto-fix code quality ([b6dd1ea](https://github.com/MythEclipse/GMW/commit/b6dd1eaac95bf2423e230f10b2b0ecf4924547ec))

## [1.20.5](https://github.com/MythEclipse/GMW/compare/v1.20.4...v1.20.5) (2026-12-13)

## [1.20.4](https://github.com/MythEclipse/GMW/compare/v1.20.3...v1.20.4) (2026-12-13)

## [1.20.3](https://github.com/MythEclipse/GMW/compare/v1.20.2...v1.20.3) (2026-12-13)


### Bug Fixes

* auto-fix code quality ([dacd13a](https://github.com/MythEclipse/GMW/commit/dacd13a7da0f9118279708a8d85be95cd6e82800))
* auto-fix code quality ([b5249ae](https://github.com/MythEclipse/GMW/commit/b5249ae99cdb5ba41993760e500f6e86e22ebb61))
* auto-fix code quality ([71e561c](https://github.com/MythEclipse/GMW/commit/71e561c8773c751b9093a67a07baa5eb31510792))
* auto-fix code quality ([6b16c21](https://github.com/MythEclipse/GMW/commit/6b16c21b9b53f67664b3af6079b922f62d4511c9))
* auto-fix code quality ([d495ad1](https://github.com/MythEclipse/GMW/commit/d495ad19c8923b68c8f1dd43bfef63f4ad52cc00))
* auto-fix code quality ([7f2f86c](https://github.com/MythEclipse/GMW/commit/7f2f86cb27191d44fb38655fcef2022b72981be5))
* **deps:** bump minimatch to 11.0.8 for GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 ([8216ee9](https://github.com/MythEclipse/GMW/commit/8216ee9c73dd6f02c7f555914cefe9e9d769269c))

## [1.20.2](https://github.com/MythEclipse/GMW/compare/v1.20.1...v1.20.2) (2026-12-13)


### Performance Improvements

* **channels:** read the channel name from one row, not every message ([5750397](https://github.com/MythEclipse/GMW/commit/57503970941919fa2e09f165d758a4ac2ebfbef0))

## [1.20.1](https://github.com/MythEclipse/GMW/compare/v1.20.0...v1.20.1) (2026-12-13)


### Bug Fixes

* **i18n:** mount the shell inside the Inertia tree ([e9ebfe9](https://github.com/MythEclipse/GMW/commit/e9ebfe9c52ec737cacafdd5eda7d2d6d00fa20f6))

# [1.20.0](https://github.com/MythEclipse/GMW/compare/v1.19.17...v1.20.0) (2026-12-13)


### Features

* **i18n:** translate the interface into Indonesian and English ([cc7048b](https://github.com/MythEclipse/GMW/commit/cc7048b2806e5bd6c51fb015b6c341474c48a22e))

## [1.19.17](https://github.com/MythEclipse/GMW/compare/v1.19.16...v1.19.17) (2026-12-13)


### Bug Fixes

* **config:** refuse to boot in production without DATA_ENCRYPTION_KEY ([8e3c580](https://github.com/MythEclipse/GMW/commit/8e3c580229124192877b1e2fec413bce32235c28))
* **jobs:** send the weekly digest on a fresh install ([d437222](https://github.com/MythEclipse/GMW/commit/d43722256c8420029e0c716c7d6f7d8ad9c93747))
* **notifier:** retry a verdict broadcast instead of dropping it ([43d026f](https://github.com/MythEclipse/GMW/commit/43d026f66d68470b940fc2c4d179d817c1d6c7a8))
* **security:** compare the mutation token in constant time ([829c41b](https://github.com/MythEclipse/GMW/commit/829c41be85c05cafe35cb39b6c1a5a829622ba57))

## [1.19.16](https://github.com/MythEclipse/GMW/compare/v1.19.15...v1.19.16) (2026-12-13)


### Bug Fixes

* **release:** commit the lockfile the version bump already writes ([3523e94](https://github.com/MythEclipse/GMW/commit/3523e94efc7beff73aa9ff03c496c3ae97bfb80a))

## [1.19.15](https://github.com/MythEclipse/GMW/compare/v1.19.14...v1.19.15) (2026-12-13)

## [1.19.14](https://github.com/MythEclipse/GMW/compare/v1.19.13...v1.19.14) (2026-12-13)

## [1.19.13](https://github.com/MythEclipse/GMW/compare/v1.19.12...v1.19.13) (2026-12-13)

## [1.19.12](https://github.com/MythEclipse/GMW/compare/v1.19.11...v1.19.12) (2026-12-13)


### Bug Fixes

* **enforcer:** give the fallback nickname a unique suffix ([6094908](https://github.com/MythEclipse/GMW/commit/6094908753740034d21b8cd132bc7439f3e2de85))

## [1.19.11](https://github.com/MythEclipse/GMW/compare/v1.19.10...v1.19.11) (2026-12-13)

## [1.19.10](https://github.com/MythEclipse/GMW/compare/v1.19.9...v1.19.10) (2026-12-13)


### Bug Fixes

* **config:** read the usual spellings of a boolean instead of only "true" ([adaee15](https://github.com/MythEclipse/GMW/commit/adaee15b1a7bbdfbf75181f806ea3c88185d5034))

## [1.19.9](https://github.com/MythEclipse/GMW/compare/v1.19.8...v1.19.9) (2026-12-13)


### Bug Fixes

* **api:** keep gateway internals off the unauthenticated status endpoint ([596a36a](https://github.com/MythEclipse/GMW/commit/596a36a36d71a191779aed55bc55ba83fc2438f4))

## [1.19.8](https://github.com/MythEclipse/GMW/compare/v1.19.7...v1.19.8) (2026-12-13)


### Bug Fixes

* **retention:** rely on the message_edits cascade, and test it ([d3948e7](https://github.com/MythEclipse/GMW/commit/d3948e786eac584ef39cf401839f94ce13019c5d))
* **worker:** count abandoned leases so a worker-killing message can die ([6b8a166](https://github.com/MythEclipse/GMW/commit/6b8a1668066694832d0ff7bc3cc23161e280054b))

## [1.19.7](https://github.com/MythEclipse/GMW/compare/v1.19.6...v1.19.7) (2026-12-13)


### Bug Fixes

* **crypto:** never store plaintext when encryption fails ([03f8194](https://github.com/MythEclipse/GMW/commit/03f81943be20fafeccb14e9f6ac56e89ab8d2eee))
* **messages:** report truncated encrypted search and finish the Indonesian copy ([c7c2c72](https://github.com/MythEclipse/GMW/commit/c7c2c72ceb30ba262650a64eaf1d1248f8fdce11))
* **parser:** keep nickname-only verdicts that arrive on the message lane ([7ab7c63](https://github.com/MythEclipse/GMW/commit/7ab7c63ccfcbd46c0fb6fedf3395f6e75a605e63))

## [1.19.6](https://github.com/MythEclipse/GMW/compare/v1.19.5...v1.19.6) (2026-12-13)


### Bug Fixes

* **enforcer:** stop discarding state transitions and audit writes ([2020c1f](https://github.com/MythEclipse/GMW/commit/2020c1f899aa00c10963e18caf01d318b1cb53cf))
* **retention:** sweep message_edits and stop swallowing the messages delete ([6cd44a8](https://github.com/MythEclipse/GMW/commit/6cd44a8e818d97eade768e11f2f47de42a86bb1f))

## [1.19.5](https://github.com/MythEclipse/GMW/compare/v1.19.4...v1.19.5) (2026-12-13)

## [1.19.4](https://github.com/MythEclipse/GMW/compare/v1.19.3...v1.19.4) (2026-12-13)


### Bug Fixes

* **ci:** format the synced ops-template workflows so the gate passes ([73f9106](https://github.com/MythEclipse/GMW/commit/73f91068cc381fd2b63297d26d7c8a452fc80df7))
* **i18n:** use "Gagal" for the failed-analysis legend like the rest of the UI ([e99ed92](https://github.com/MythEclipse/GMW/commit/e99ed926d281f135881cd7808bdae1b86ab696bb))

## [1.19.3](https://github.com/MythEclipse/GMW/compare/v1.19.2...v1.19.3) (2026-12-12)


### Bug Fixes

* auto-fix code quality ([2769267](https://github.com/MythEclipse/GMW/commit/27692670284bc414dee817018c8bfb595e1e4a50))

## [1.19.2](https://github.com/MythEclipse/GMW/compare/v1.19.1...v1.19.2) (2026-12-12)

## [1.19.1](https://github.com/MythEclipse/GMW/compare/v1.19.0...v1.19.1) (2026-12-12)


### Bug Fixes

* **worker:** log when moderation runs without context or images ([660ff7e](https://github.com/MythEclipse/GMW/commit/660ff7eb2d2c1bd08cd610620f2516542493bc89))

# [1.19.0](https://github.com/MythEclipse/GMW/compare/v1.18.0...v1.19.0) (2026-12-12)


### Bug Fixes

* **chart:** place y-axis labels on their gridlines ([2494e31](https://github.com/MythEclipse/GMW/commit/2494e31e609cfe92d9b13e36eba1e06de614a827))
* correct activity chart, propagate dashboard errors, wire config, rebrand to GMW ([dd82bad](https://github.com/MythEclipse/GMW/commit/dd82bad2897627e5672a5cd2b9d44cc000910c52))
* **i18n:** finish Indonesian copy in error paths and filter hints ([ad74151](https://github.com/MythEclipse/GMW/commit/ad74151eb834d289eead23709f158f8e3bcdf258))
* **messages:** propagate archive query errors instead of returning empty ([ecc791e](https://github.com/MythEclipse/GMW/commit/ecc791e972c6e3013be78710001a296245768d0b))
* **moderation:** propagate query errors and correct trend/coverage windows ([0c99199](https://github.com/MythEclipse/GMW/commit/0c99199994b5feda8ab47fbdcaf12b418ff4137e))
* stop discarding write failures across handlers and background jobs ([c42c971](https://github.com/MythEclipse/GMW/commit/c42c97158e282380885472c2c2cc75d7c36003c7))


### Features

* **chat:** implement user-specific chat history and encryption for messages ([bf7edb5](https://github.com/MythEclipse/GMW/commit/bf7edb52aa3c4a6ed594d1c949128e3b0c3e22e6))
* **encryption:** implement DataCipher integration for sensitive data handling across multiple modules ([3b093f8](https://github.com/MythEclipse/GMW/commit/3b093f8d600b01a3b9ea03edff545ac4f27e32e7))

# [1.18.0](https://github.com/MythEclipse/GMW/compare/v1.17.0...v1.18.0) (2026-12-12)


### Features

* **security:** add AES-256-GCM encryption at rest for stored message data ([4b5de45](https://github.com/MythEclipse/GMW/commit/4b5de45d290d252854e8d946b239d9b8e22d9a6d))

# [1.17.0](https://github.com/MythEclipse/GMW/compare/v1.16.0...v1.17.0) (2026-12-12)


### Features

* **welcome:** add Koya-style member welcome message and PNG card ([332b789](https://github.com/MythEclipse/GMW/commit/332b78985fde01a0556c976a6ce9a94f287cfb37))

# [1.16.0](https://github.com/MythEclipse/GMW/compare/v1.15.7...v1.16.0) (2026-12-12)


### Features

* add local time utilities for formatting dates and hours ([1be158c](https://github.com/MythEclipse/GMW/commit/1be158c244d953adf89c54b0b7e17d1bb8819bd3))
* Enhance moderation features and improve message handling ([2c057b3](https://github.com/MythEclipse/GMW/commit/2c057b38857a72e2461616e51a2dd77f06f6a9ba))
* migrate GMW to Laravel for Rust + Serenity + Inertia ([45f061d](https://github.com/MythEclipse/GMW/commit/45f061df61f4fd331c9d3888a5c3f114c898d23f))

## [1.15.7](https://github.com/MythEclipse/GMW/compare/v1.15.6...v1.15.7) (2026-12-10)


### Bug Fixes

* **ai-moderation:** stop retrying a channel that no longer exists ([113d3bc](https://github.com/MythEclipse/GMW/commit/113d3bcb5b45a8a7e8b32862698abcf2e6c04082))

## [1.15.6](https://github.com/MythEclipse/GMW/compare/v1.15.5...v1.15.6) (2026-12-10)


### Performance Improvements

* **ai-moderation:** index the four hottest queries and split recovery into indexed arms ([44f8f4e](https://github.com/MythEclipse/GMW/commit/44f8f4e3b06ac6954333c479f67dbc156963d1c6))

## [1.15.5](https://github.com/MythEclipse/GMW/compare/v1.15.4...v1.15.5) (2026-12-08)


### Performance Improvements

* **ai-moderation:** read conversation history with LATERAL LIMIT ([e7ea1aa](https://github.com/MythEclipse/GMW/commit/e7ea1aa991b030b416c3f44997c5efc04726d206))

## [1.15.4](https://github.com/MythEclipse/GMW/compare/v1.15.3...v1.15.4) (2026-12-08)


### Bug Fixes

* **moderation:** recover failed work autonomously after cooldown ([e5b4c97](https://github.com/MythEclipse/GMW/commit/e5b4c97315d2cfa470b8a4bd9fa2e5fd84d68f9c))

## [1.15.3](https://github.com/MythEclipse/GMW/compare/v1.15.2...v1.15.3) (2026-12-07)

## [1.15.2](https://github.com/MythEclipse/GMW/compare/v1.15.1...v1.15.2) (2026-12-07)


### Bug Fixes

* **memory:** raise the recall deadline above the measured latency ([ad8f3d2](https://github.com/MythEclipse/GMW/commit/ad8f3d2e15435b5f7ee5f2845c8d0a6bd6c33ee7))

## [1.15.1](https://github.com/MythEclipse/GMW/compare/v1.15.0...v1.15.1) (2026-12-07)


### Bug Fixes

* **memory:** initialize the pool in the backfill, guard its disk use ([c479659](https://github.com/MythEclipse/GMW/commit/c479659b692e7bdec6a70a7d5e2e70b3887a95ad))

# [1.15.0](https://github.com/MythEclipse/GMW/compare/v1.14.7...v1.15.0) (2026-12-07)


### Features

* **memory:** zero-LLM Hindsight bank for moderation precedents ([a834aad](https://github.com/MythEclipse/GMW/commit/a834aaddc7789eae597756048e76c945eb2ec86b))

## [1.14.7](https://github.com/MythEclipse/GMW/compare/v1.14.6...v1.14.7) (2026-12-07)

## [1.14.6](https://github.com/MythEclipse/GMW/compare/v1.14.5...v1.14.6) (2026-12-07)

## [1.14.5](https://github.com/MythEclipse/GMW/compare/v1.14.4...v1.14.5) (2026-12-07)

## [1.14.4](https://github.com/MythEclipse/GMW/compare/v1.14.3...v1.14.4) (2026-12-07)


### Bug Fixes

* update schema version and linter rule preset in biome configuration ([afe3bb7](https://github.com/MythEclipse/GMW/commit/afe3bb764a2884c90e398d482962a19bc8a319e3))

## [1.14.3](https://github.com/MythEclipse/GMW/compare/v1.14.2...v1.14.3) (2026-12-07)


### Bug Fixes

* **moderation:** reset the name Discord actually shows, not just the username ([58aa23e](https://github.com/MythEclipse/GMW/commit/58aa23e9bcdb8e6fc5fb1c25c76c04ae6074ab3e))

## [1.14.2](https://github.com/MythEclipse/GMW/compare/v1.14.1...v1.14.2) (2026-12-07)

## [1.14.1](https://github.com/MythEclipse/GMW/compare/v1.14.0...v1.14.1) (2026-12-07)


### Bug Fixes

* **moderation:** separate nickname display and sort enforced messages newest first ([5900d7d](https://github.com/MythEclipse/GMW/commit/5900d7daa4a28950022680c4558114eeb7184c0b))

# [1.14.0](https://github.com/MythEclipse/GMW/compare/v1.13.4...v1.14.0) (2026-12-07)


### Features

* **moderation:** cache nickname analysis and skip administrators ([69bd97b](https://github.com/MythEclipse/GMW/commit/69bd97b4942ffdb11f8f51d0fa97fa251f9645e7))

## [1.13.4](https://github.com/MythEclipse/GMW/compare/v1.13.3...v1.13.4) (2026-12-07)


### Bug Fixes

* **moderation:** a filename is not evidence, and a neutral description is not nsfw ([6e60308](https://github.com/MythEclipse/GMW/commit/6e603089f8f823efa4c5672095179df8d127d9c7))

## [1.13.3](https://github.com/MythEclipse/GMW/compare/v1.13.2...v1.13.3) (2026-12-07)


### Bug Fixes

* auto-fix code quality ([19217ea](https://github.com/MythEclipse/GMW/commit/19217ea960ba36b024a89cd7dbc2933784fdb3bb))

## [1.13.2](https://github.com/MythEclipse/GMW/compare/v1.13.1...v1.13.2) (2026-12-06)

## [1.13.1](https://github.com/MythEclipse/GMW/compare/v1.13.0...v1.13.1) (2026-12-06)

# [1.13.0](https://github.com/MythEclipse/GMW/compare/v1.12.0...v1.13.0) (2026-12-06)


### Features

* **moderation:** enhance moderation rules and output handling for clarity and consistency ([f73b16c](https://github.com/MythEclipse/GMW/commit/f73b16cf6c4130dd1f723022334603a8c77f8594))

# [1.12.0](https://github.com/MythEclipse/GMW/compare/v1.11.0...v1.12.0) (2026-12-06)


### Features

* **chatbot:** enhance message handling with guild and channel context ([008d430](https://github.com/MythEclipse/GMW/commit/008d4306b71c580243942c5b310cd019b143330a))

# [1.11.0](https://github.com/MythEclipse/GMW/compare/v1.10.2...v1.11.0) (2026-12-06)


### Features

* **chatbot:** update response guidelines and structure for better clarity and usability ([384e76e](https://github.com/MythEclipse/GMW/commit/384e76e6c54e5d0bc034f8d28cf5e76c79da523e))

## [1.10.2](https://github.com/MythEclipse/GMW/compare/v1.10.1...v1.10.2) (2026-12-06)


### Bug Fixes

* **moderation:** retry a failed vision download instead of losing the image ([ea8b7e2](https://github.com/MythEclipse/GMW/commit/ea8b7e205abba6d92fd726f9a5ae28e8b96a756d))

## [1.10.1](https://github.com/MythEclipse/GMW/compare/v1.10.0...v1.10.1) (2026-12-06)


### Bug Fixes

* **moderation:** an unreadable image is not a clean image ([90b9880](https://github.com/MythEclipse/GMW/commit/90b98807e29e883834bc86645beeeb308ac7dd74))

# [1.10.0](https://github.com/MythEclipse/GMW/compare/v1.9.1...v1.10.0) (2026-12-06)


### Features

* **moderation:** delete hard swear words even without a target ([e5a81a8](https://github.com/MythEclipse/GMW/commit/e5a81a87c3e7ec59c9e404bb84f57448e7620b05))

## [1.9.1](https://github.com/MythEclipse/GMW/compare/v1.9.0...v1.9.1) (2026-12-04)


### Bug Fixes

* **moderation:** prevent image cache collisions and missing shared descriptions ([0e369f4](https://github.com/MythEclipse/GMW/commit/0e369f4b89bf5f657b7bec4c4085287cf420d095))

# [1.9.0](https://github.com/MythEclipse/GMW/compare/v1.8.4...v1.9.0) (2026-12-03)


### Features

* **chatbot:** give the assistant a Live2D character ([fe588ee](https://github.com/MythEclipse/GMW/commit/fe588eeced76a87e0c787cadb6b5e523651ad228))

## [1.8.4](https://github.com/MythEclipse/GMW/compare/v1.8.3...v1.8.4) (2026-12-03)


### Bug Fixes

* **chatbot:** scope the transcript to its own actor, and stop the model choosing the scope ([df376a2](https://github.com/MythEclipse/GMW/commit/df376a203731feec1e5f4e01cb1f75086be6b84a))

## [1.8.3](https://github.com/MythEclipse/GMW/compare/v1.8.2...v1.8.3) (2026-12-03)


### Bug Fixes

* **dashboard:** aggregate leaderboards in SQL — the flat scan OOM'd the backend ([bf5e6ad](https://github.com/MythEclipse/GMW/commit/bf5e6ad0699175e01e30d9a61c94c6e4a9dc0a0d))

## [1.8.2](https://github.com/MythEclipse/GMW/compare/v1.8.1...v1.8.2) (2026-12-03)

## [1.8.1](https://github.com/MythEclipse/GMW/compare/v1.8.0...v1.8.1) (2026-12-01)


### Bug Fixes

* **chatbot:** stop the person-lookup shortcut from ending the loop ([8234a7a](https://github.com/MythEclipse/GMW/commit/8234a7ada6c5d37ba94672694b6bcd7621940e35))

# [1.8.0](https://github.com/MythEclipse/GMW/compare/v1.7.13...v1.8.0) (2026-12-01)


### Features

* **chatbot:** give the assistant the tables it was never allowed to see ([91026f7](https://github.com/MythEclipse/GMW/commit/91026f7e07a913f44aecf17bc685f73138dbfecb))

## [1.7.13](https://github.com/MythEclipse/GMW/compare/v1.7.12...v1.7.13) (2026-12-01)

## [1.7.12](https://github.com/MythEclipse/GMW/compare/v1.7.11...v1.7.12) (2026-12-01)


### Bug Fixes

* **chatbot:** send a valid tool-call sequence and search alternatives ([91618fa](https://github.com/MythEclipse/GMW/commit/91618fab2bf0f614df89c55b29b78e8d2619f1f2))

## [1.7.11](https://github.com/MythEclipse/GMW/compare/v1.7.10...v1.7.11) (2026-12-01)

## [1.7.10](https://github.com/MythEclipse/GMW/compare/v1.7.9...v1.7.10) (2026-12-01)


### Bug Fixes

* **lifecycle:** drain timers and bound sockets on shutdown ([eeb111d](https://github.com/MythEclipse/GMW/commit/eeb111db381c9a84e1fc514805e22e444c01706c))

## [1.7.9](https://github.com/MythEclipse/GMW/compare/v1.7.8...v1.7.9) (2026-11-30)

## [1.7.8](https://github.com/MythEclipse/GMW/compare/v1.7.7...v1.7.8) (2026-11-27)


### Bug Fixes

* **queue:** a deleted message can never be re-queued ([64374f1](https://github.com/MythEclipse/GMW/commit/64374f1659476ad293cfc9ce447756765d782ce6))

## [1.7.7](https://github.com/MythEclipse/GMW/compare/v1.7.6...v1.7.7) (2026-11-25)


### Bug Fixes

* **chatbot:** answer from a reply that is only nearly well-formed ([a023fcd](https://github.com/MythEclipse/GMW/commit/a023fcdd7a1d8be24a4332aaa643af92fcafdc63))
* **moderation:** read near-miss model output instead of rejecting the batch ([1c49c57](https://github.com/MythEclipse/GMW/commit/1c49c57989124ca2e6581cc67bc09dbad01bbfa3))

## [1.7.6](https://github.com/MythEclipse/GMW/compare/v1.7.5...v1.7.6) (2026-11-24)

## [1.7.5](https://github.com/MythEclipse/GMW/compare/v1.7.4...v1.7.5) (2026-11-19)

## [1.7.4](https://github.com/MythEclipse/GMW/compare/v1.7.3...v1.7.4) (2026-11-19)


### Bug Fixes

* **backend:** stop the heap OOM crash loop that flapped GMW 12x in 10 min ([#11](https://github.com/MythEclipse/GMW/issues/11)) ([7249d63](https://github.com/MythEclipse/GMW/commit/7249d63e9b4461ef4e530a1aa4e151f4f1b95164))

## [1.7.3](https://github.com/MythEclipse/GMW/compare/v1.7.2...v1.7.3) (2026-11-17)


### Bug Fixes

* auto-fix code quality ([79f054d](https://github.com/MythEclipse/GMW/commit/79f054da53dbaef9f3c8d20ff2d59dd08a5a8c6c))
* **deps:** bump undici to 7.30.1 for GHSA-4w7w-5xrc-9h26, GHSA-2m5v-pch6-74hx, GHSA-qrxm-fqhp-jwvm, GHSA-9fm3-97px-rjf6, GHSA-55wc-3pg8-jfw6, GHSA-xjj6-f33q-929c, GHSA-4qv8-2p9j-2685, GHSA-f72v-6w45-q472 ([4df6434](https://github.com/MythEclipse/GMW/commit/4df6434a1597cca97e0f448aef668d4392499474))

## [1.7.2](https://github.com/MythEclipse/GMW/compare/v1.7.1...v1.7.2) (2026-11-17)


### Bug Fixes

* **deps:** bump esbuild to 0.25.0 for GHSA-67mh-4wv8-2f99 ([7cba47e](https://github.com/MythEclipse/GMW/commit/7cba47e32d8d0a0669fef417cd52d914f67d2e66))

## [1.7.1](https://github.com/MythEclipse/GMW/compare/v1.7.0...v1.7.1) (2026-11-16)

# [1.7.0](https://github.com/MythEclipse/GMW/compare/v1.6.0...v1.7.0) (2026-11-15)


### Features

* **design:** replace Instrument with Signal Desk ([d767d7a](https://github.com/MythEclipse/GMW/commit/d767d7a6f29d3656ee07d9dc924304495c032093))

# [1.6.0](https://github.com/MythEclipse/GMW/compare/v1.5.1...v1.6.0) (2026-11-15)


### Bug Fixes

* auto-fix code quality ([3a5c169](https://github.com/MythEclipse/GMW/commit/3a5c16972dea2b5fadc01f19ad645ee36da23517))


### Features

* **diagram:** add analysis flow diagram for message processing ([faac7b2](https://github.com/MythEclipse/GMW/commit/faac7b268143be1b928e5ab1f5c12ed58447e442))

## [1.5.1](https://github.com/MythEclipse/GMW/compare/v1.5.0...v1.5.1) (2026-11-15)


### Bug Fixes

* **queue:** take deleted messages out of the moderation queue ([#6](https://github.com/MythEclipse/GMW/issues/6)) ([173cf42](https://github.com/MythEclipse/GMW/commit/173cf42beca98f3db739e2515b6db01322020c1f))

# [1.5.0](https://github.com/MythEclipse/GMW/compare/v1.4.3...v1.5.0) (2026-11-15)


### Features

* **dashboard:** add insights endpoint and lay the overview out in eight rows ([531123e](https://github.com/MythEclipse/GMW/commit/531123ec480fb35c09081e96297b8145680f3054))

## [1.4.3](https://github.com/MythEclipse/GMW/compare/v1.4.2...v1.4.3) (2026-11-14)


### Bug Fixes

* **watchdog:** observe the gateway from inside instead of probing Discord with the token ([#3](https://github.com/MythEclipse/GMW/issues/3)) ([3b27c87](https://github.com/MythEclipse/GMW/commit/3b27c87e2c6505195bbf11afe1ec83af6824116b))

## [1.4.2](https://github.com/MythEclipse/GMW/compare/v1.4.1...v1.4.2) (2026-11-12)

## [1.4.1](https://github.com/MythEclipse/GMW/compare/v1.4.0...v1.4.1) (2026-11-12)


### Bug Fixes

* **ai-moderation:** squash migration into baseline and scope batch dedupe to media ([d0ebe7b](https://github.com/MythEclipse/GMW/commit/d0ebe7beecd623dcc3bc1409ff24e9e65be78d3c))

# [1.4.0](https://github.com/MythEclipse/GMW/compare/v1.3.13...v1.4.0) (2026-11-12)


### Features

* **ai-moderation:** deduplicate media vision analysis and short-circuit spam images ([0b7e7f5](https://github.com/MythEclipse/GMW/commit/0b7e7f5abf893a32c560f991c3abdea83e9895bc))

## [1.3.13](https://github.com/MythEclipse/GMW/compare/v1.3.12...v1.3.13) (2026-11-05)


### Bug Fixes

* **deps:** stop the auto-merge gate reading its own check run ([308e04c](https://github.com/MythEclipse/GMW/commit/308e04c138479157ab18bef1d6331ab8d91fa618))

## [1.3.12](https://github.com/MythEclipse/GMW/compare/v1.3.11...v1.3.12) (2026-11-01)


### Bug Fixes

* **deploy:** fetch the deploy ref from MythEclipse ([4d4ecf8](https://github.com/MythEclipse/GMW/commit/4d4ecf80363556bba0023f577ac712d32eaf378f))

## [1.3.11](https://github.com/MythEclipse/GMW/compare/v1.3.10...v1.3.11) (2026-11-01)

## [1.3.10](https://github.com/asepharyana/GMW/compare/v1.3.9...v1.3.10) (2026-10-30)


### Bug Fixes

* auto-fix code quality ([437fa48](https://github.com/asepharyana/GMW/commit/437fa48f99d5ebef8c41336b206d4c3e97dc2c1d))

## [1.3.9](https://github.com/asepharyana/GMW/compare/v1.3.8...v1.3.9) (2026-10-30)


### Bug Fixes

* auto-fix code quality ([7ebfb4b](https://github.com/asepharyana/GMW/commit/7ebfb4b5800fad800c70747c63df311390c0bd92))

## [1.3.8](https://github.com/asepharyana/GMW/compare/v1.3.7...v1.3.8) (2026-10-29)

## [1.3.7](https://github.com/asepharyana/GMW/compare/v1.3.6...v1.3.7) (2026-10-29)


### Bug Fixes

* **hooks:** add timeout handling to useRouteSeed for fetch requests ([da17c75](https://github.com/asepharyana/GMW/commit/da17c75dfa289219a2ca7fc7a89eb144227d6e35))

## [1.3.6](https://github.com/asepharyana/GMW/compare/v1.3.5...v1.3.6) (2026-10-28)


### Bug Fixes

* auto-fix code quality ([2698015](https://github.com/asepharyana/GMW/commit/269801596e45d796c57a1ee1caf8232b6f34e8f5))

## [1.3.5](https://github.com/asepharyana/GMW/compare/v1.3.4...v1.3.5) (2026-10-27)


### Bug Fixes

* auto-fix code quality ([063e227](https://github.com/asepharyana/GMW/commit/063e227a0bd8204c018a8565997f83580bd206c5))

## [1.3.4](https://github.com/asepharyana/GMW/compare/v1.3.3...v1.3.4) (2026-10-27)

## [1.3.3](https://github.com/asepharyana/GMW/compare/v1.3.2...v1.3.3) (2026-10-27)


### Bug Fixes

* **deploy:** stop wiping the database on every deploy ([0aca10b](https://github.com/asepharyana/GMW/commit/0aca10b6ebce8d64e324ac22a2f2a31732a086a3))

## [1.3.2](https://github.com/asepharyana/GMW/compare/v1.3.1...v1.3.2) (2026-10-27)


### Bug Fixes

* **frontend:** stop a missing metric from carrying a dash tooltip ([1b5cce1](https://github.com/asepharyana/GMW/commit/1b5cce16219d069a66ae89d30784719a702f3169))

## [1.3.1](https://github.com/asepharyana/GMW/compare/v1.3.0...v1.3.1) (2026-10-27)


### Bug Fixes

* **frontend:** make ranked bars visible on a dark panel ([979002a](https://github.com/asepharyana/GMW/commit/979002a5e2aa15e2aa80ac45d5f3d01bf5935d44))

# [1.3.0](https://github.com/asepharyana/GMW/compare/v1.2.1...v1.3.0) (2026-10-27)


### Features

* **frontend:** rebuild the interface around verdicts and live data ([89859aa](https://github.com/asepharyana/GMW/commit/89859aa765a68cee03ce3bc5ac5dd7c00ae4f874))

## [1.2.1](https://github.com/asepharyana/GMW/compare/v1.2.0...v1.2.1) (2026-10-27)


### Bug Fixes

* **dashboard:** divide average/day by the window, not by active days ([9b6ca47](https://github.com/asepharyana/GMW/commit/9b6ca4706873a952bf0fa0b8cc2158c14d2a9297))

# [1.2.0](https://github.com/asepharyana/GMW/compare/v1.1.0...v1.2.0) (2026-10-27)


### Features

* **dashboard:** add offender and activity leaderboards plus judgement stats ([d8737c9](https://github.com/asepharyana/GMW/commit/d8737c91fae0f370181ade631d7eeaef47c249c5))

# [1.1.0](https://github.com/asepharyana/GMW/compare/v1.0.32...v1.1.0) (2026-10-27)


### Features

* **dashboard:** remove the channels, users, analysis and glossary pages ([f1a363a](https://github.com/asepharyana/GMW/commit/f1a363a506605d182548584657704a2fdcf717a0))

## [1.0.32](https://github.com/asepharyana/GMW/compare/v1.0.31...v1.0.32) (2026-10-27)


### Bug Fixes

* **ai-moderation:** judge a GIF preview by its own title, and stop losing its picture ([aba149c](https://github.com/asepharyana/GMW/commit/aba149cba48babc70c9d99196ff1b9961a2e5549)), closes [#general](https://github.com/asepharyana/GMW/issues/general)

## [1.0.31](https://github.com/asepharyana/GMW/compare/v1.0.30...v1.0.31) (2026-10-26)


### Bug Fixes

* tighten moderation policy against joke-labelled abuse ([a949757](https://github.com/asepharyana/GMW/commit/a9497572211db5ede947c048dc705e2254d828e0))

## [1.0.30](https://github.com/asepharyana/GMW/compare/v1.0.29...v1.0.30) (2026-10-26)


### Bug Fixes

* auto-fix code quality ([f00e1a7](https://github.com/asepharyana/GMW/commit/f00e1a7528d68e379d504d21b0a45cebdcabe6c0))

## [1.0.29](https://github.com/asepharyana/GMW/compare/v1.0.28...v1.0.29) (2026-10-26)


### Bug Fixes

* auto-fix code quality ([0323d09](https://github.com/asepharyana/GMW/commit/0323d09db73c9cf057af8b3257cd596d10beeba8))

## [1.0.28](https://github.com/asepharyana/GMW/compare/v1.0.27...v1.0.28) (2026-10-23)

## [1.0.27](https://github.com/asepharyana/GMW/compare/v1.0.26...v1.0.27) (2026-10-23)

## [1.0.26](https://github.com/asepharyana/GMW/compare/v1.0.25...v1.0.26) (2026-10-22)


### Bug Fixes

* auto-fix code quality ([cedad7b](https://github.com/asepharyana/GMW/commit/cedad7b67fa9a30b96d2374dbf5e596136e24124))

## [1.0.25](https://github.com/asepharyana/GMW/compare/v1.0.24...v1.0.25) (2026-10-22)


### Bug Fixes

* auto-fix code quality ([68dd3ca](https://github.com/asepharyana/GMW/commit/68dd3ca1b81d67b3f14c38ecb7c950f4ade4b1d9))

## [1.0.24](https://github.com/asepharyana/GMW/compare/v1.0.23...v1.0.24) (2026-10-21)


### Bug Fixes

* auto-fix code quality ([fdbbc1b](https://github.com/asepharyana/GMW/commit/fdbbc1bbaf4117c898595ee0d14d2e119f31c85d))

## [1.0.23](https://github.com/asepharyana/GMW/compare/v1.0.22...v1.0.23) (2026-10-20)


### Bug Fixes

* auto-fix code quality [skip ci] ([1e96980](https://github.com/asepharyana/GMW/commit/1e9698073941d6bc056ecda1a7f99bc82601fd41))

## [1.0.22](https://github.com/asepharyana/GMW/compare/v1.0.21...v1.0.22) (2026-10-20)


### Bug Fixes

* auto-fix code quality [skip ci] ([f89f70d](https://github.com/asepharyana/GMW/commit/f89f70db94cb7af85d2cb912b24232e4d7db12f9))

## [1.0.21](https://github.com/asepharyana/GMW/compare/v1.0.20...v1.0.21) (2026-10-19)


### Bug Fixes

* auto-fix code quality [skip ci] ([abb5d93](https://github.com/asepharyana/GMW/commit/abb5d9399c41efc62d7bd519fef25e698db28441))

## [1.0.20](https://github.com/asepharyana/GMW/compare/v1.0.19...v1.0.20) (2026-10-19)


### Bug Fixes

* auto-fix code quality [skip ci] ([fed7de1](https://github.com/asepharyana/GMW/commit/fed7de1fa7d3aebe07db0a5741b56ccfca520431))

## [1.0.19](https://github.com/asepharyana/GMW/compare/v1.0.18...v1.0.19) (2026-10-17)


### Bug Fixes

* **frontend:** repair the corrupted copy, the collapsed tabs, and the dead guild guard ([dfe2b0c](https://github.com/asepharyana/GMW/commit/dfe2b0cf5911ec34110168864826f40a47649b10))

## [1.0.18](https://github.com/asepharyana/GMW/compare/v1.0.17...v1.0.18) (2026-10-17)

## [1.0.17](https://github.com/asepharyana/GMW/compare/v1.0.16...v1.0.17) (2026-10-17)


### Bug Fixes

* **moderation:** repair the two digest queries that could never run ([9febf15](https://github.com/asepharyana/GMW/commit/9febf15988f4d1159a0b00d064ea0d2e764a2deb))

## [1.0.16](https://github.com/asepharyana/GMW/compare/v1.0.15...v1.0.16) (2026-10-17)


### Bug Fixes

* **ci:** make the migration drift gate enforce the rule it documents ([1ec3eec](https://github.com/asepharyana/GMW/commit/1ec3eec1990fc2c7d551b7e60436941f6a7dba62))
* **moderation:** read coverage from analysis_attempts, not a table with no writer ([28184b3](https://github.com/asepharyana/GMW/commit/28184b33f87057a86f186343ac397b31f561274b))

## [1.0.15](https://github.com/asepharyana/GMW/compare/v1.0.14...v1.0.15) (2026-10-17)

## [1.0.14](https://github.com/asepharyana/GMW/compare/v1.0.13...v1.0.14) (2026-10-17)


### Bug Fixes

* **boot:** migrate before the HTTP surface accepts a connection ([d88bba5](https://github.com/asepharyana/GMW/commit/d88bba5a7e542763fb2f3466bc06aa9a69c36186))
* **logging:** log errors under the key pino actually serializes ([a49d976](https://github.com/asepharyana/GMW/commit/a49d97656bc3d078966017f63c6c94195f201232))

## [1.0.13](https://github.com/asepharyana/GMW/compare/v1.0.12...v1.0.13) (2026-10-17)


### Bug Fixes

* **gateway:** stop dropping every reaction removal ([13b409b](https://github.com/asepharyana/GMW/commit/13b409b9abb240ed41b0bea0690d3bb9b7ecf6d5))
* **moderation:** carry the model's citations and policy version into the audit record ([35d7809](https://github.com/asepharyana/GMW/commit/35d780984b0f9fdf4555887f276f97f46750980f))
* **multi-guild:** scope every read from the effective guild list ([c0d80cb](https://github.com/asepharyana/GMW/commit/c0d80cb5a7e4d96c8affe2b0e4e82629f55c458e))

## [1.0.12](https://github.com/asepharyana/GMW/compare/v1.0.11...v1.0.12) (2026-10-17)

## [1.0.11](https://github.com/asepharyana/GMW/compare/v1.0.10...v1.0.11) (2026-10-17)


### Bug Fixes

* **moderation:** drive enforcement from the violation category, not the model ([33cf9c2](https://github.com/asepharyana/GMW/commit/33cf9c2475d99e7565b9c2afe48bdae2ac17dc11))

## [1.0.10](https://github.com/asepharyana/GMW/compare/v1.0.9...v1.0.10) (2026-10-17)


### Bug Fixes

* **ai-moderation:** nickname violations must reset the name, never delete the message ([996e9f8](https://github.com/asepharyana/GMW/commit/996e9f89f212d0ca12659a31313c4236fd50f3c4))

## [1.0.9](https://github.com/asepharyana/GMW/compare/v1.0.8...v1.0.9) (2026-10-17)


### Bug Fixes

* **ci:** gate deploy on github.ref, not event_name — a dispatch can target a branch ([1a7f3ad](https://github.com/asepharyana/GMW/commit/1a7f3adedad40ae27ce155d01c76a4ba7c88cc21))

## [1.0.8](https://github.com/asepharyana/GMW/compare/v1.0.7...v1.0.8) (2026-10-16)


### Bug Fixes

* auto-fix code quality [skip ci] ([0067ce2](https://github.com/asepharyana/GMW/commit/0067ce25e2e9160da71f231f377f62507ffd1f92))
* auto-fix code quality [skip ci] ([bca8898](https://github.com/asepharyana/GMW/commit/bca88987ca19b22e5be2af138bbea84b9d8be014))
* auto-fix code quality [skip ci] ([f70c89e](https://github.com/asepharyana/GMW/commit/f70c89e509e1a8cd034605bf1c0523777ebb524e))
* auto-fix code quality [skip ci] ([dfe6a51](https://github.com/asepharyana/GMW/commit/dfe6a51d248a2470561337372c00212c75ad6948))

## [1.0.7](https://github.com/asepharyana/GMW/compare/v1.0.6...v1.0.7) (2026-10-16)


### Bug Fixes

* auto-fix code quality [skip ci] ([6571711](https://github.com/asepharyana/GMW/commit/6571711ceaa921d6841f3d6a620d8809b67cd646))

## [1.0.6](https://github.com/asepharyana/GMW/compare/v1.0.5...v1.0.6) (2026-10-15)


### Bug Fixes

* auto-fix code quality [skip ci] ([be8e6a7](https://github.com/asepharyana/GMW/commit/be8e6a7ec7d5868f92be9f7f305747b97e582183))
* auto-fix code quality [skip ci] ([337e185](https://github.com/asepharyana/GMW/commit/337e1857512d58741ada8783d91a9505b5bba223))
* auto-fix code quality [skip ci] ([b914bb9](https://github.com/asepharyana/GMW/commit/b914bb936dc4734bbf96e3314056daddadd7ded5))
* auto-fix code quality [skip ci] ([50fc35e](https://github.com/asepharyana/GMW/commit/50fc35ec2855967b57ae07db84642319152a2982))

## [1.0.5](https://github.com/asepharyana/GMW/compare/v1.0.4...v1.0.5) (2026-10-15)

## [1.0.4](https://github.com/asepharyana/GMW/compare/v1.0.3...v1.0.4) (2026-10-14)

## [1.0.3](https://github.com/asepharyana/GMW/compare/v1.0.2...v1.0.3) (2026-10-14)

## [1.0.2](https://github.com/asepharyana/GMW/compare/v1.0.1...v1.0.2) (2026-10-14)


### Bug Fixes

* **docker:** make both images build from the lockfile ([a9e1d38](https://github.com/asepharyana/GMW/commit/a9e1d38bb9e4f82e581db187deaf7ec58379340b))

## [1.0.1](https://github.com/asepharyana/GMW/compare/v1.0.0...v1.0.1) (2026-10-14)


### Bug Fixes

* **ci:** cap the release body, which GitHub limits to 125,000 chars ([1de708e](https://github.com/asepharyana/GMW/commit/1de708e0797abebfbaee98bba25a19d2e561c78d))

# 1.0.0 (2026-10-14)


### Bug Fixes

* adapt code to modernized libraries ([29fcde6](https://github.com/asepharyana/GMW/commit/29fcde69e45e5f4fc0bd9db5a361f3432755db35))
* adapt retry logging to p-retry v8 ([ed10f45](https://github.com/asepharyana/GMW/commit/ed10f45e8c5c37c3bef1cca7413a8505a6038749))
* add __dirname polyfill for ES modules ([7093157](https://github.com/asepharyana/GMW/commit/70931576dc4f780995b236a26da50273b4748b1f))
* add --legacy flag to pnpm deploy for pnpm v11 compatibility ([8d0f505](https://github.com/asepharyana/GMW/commit/8d0f505784b9949f74db0d6cd3daa4f7cdf0d7ff))
* add .npmrc shamefully-hoist for native module compilation ([c78a961](https://github.com/asepharyana/GMW/commit/c78a9618f8ce2827cce53ebf9d235dc1446348b5))
* add disk cleanup to CI and reduce Docker layers ([7bebb23](https://github.com/asepharyana/GMW/commit/7bebb23c1d814765ee72e257a263fee16e74419b))
* add docker compose down before up to avoid container name conflict ([995a704](https://github.com/asepharyana/GMW/commit/995a704c528d7727485f4e5252734eda3e6e1330))
* add error handling to analytics getTopics query and fix mascot tooltip positioning ([4e12394](https://github.com/asepharyana/GMW/commit/4e123941682ace8b6235df1585ed978cc4965d71))
* add error logging for various API calls across components ([1021301](https://github.com/asepharyana/GMW/commit/10213016568201e3771249b00373cb2fa9601679))
* add explicit .ts extensions for worker thread relative imports to satisfy ESM resolution ([299ec76](https://github.com/asepharyana/GMW/commit/299ec76433761ddbab857c3adbcab4c6259d7867))
* add findings and progress documentation to .gitignore ([a59f313](https://github.com/asepharyana/GMW/commit/a59f3132eed6037acd8ce1c9cdc67e14acb4e988))
* add missing discord-video-stream package.json to Docker build context ([31e8de3](https://github.com/asepharyana/GMW/commit/31e8de31855f3081cae8e6a5d20cbca293e2dab1))
* add missing draining state variable in VoiceTransmitter class ([39a3bc6](https://github.com/asepharyana/GMW/commit/39a3bc6269d0fb9ac5447eb24f8d2ccd83f19ede))
* add retry logic for docker compose pull transient errors ([c371317](https://github.com/asepharyana/GMW/commit/c371317755d08d043ee78291c82629ecf446a1db))
* add server_name to moderation_actions for full context retention ([0de3936](https://github.com/asepharyana/GMW/commit/0de393625f00dcce9cd7ffa9601f8b4d9729440e))
* add tooltip functionality to NavItem with portal rendering ([7375e2e](https://github.com/asepharyana/GMW/commit/7375e2ed524ccbfa8f880759f117f2fb4189eeec))
* address LLM square bracket mapping format and resolve Biome import formatting ([1085d79](https://github.com/asepharyana/GMW/commit/1085d7909c41aaa8458fe3b16e57a30819237ba5))
* **ai-moderation:** add defensive logging to silent failure paths in media analysis ([d568cab](https://github.com/asepharyana/GMW/commit/d568cab88f1eb98b03f819bc2bfc0d913370a001))
* **ai-moderation:** add Furina/Genshin character name exception to prevent false positive furry flags ([817f1ce](https://github.com/asepharyana/GMW/commit/817f1ce3df5df423e5469c6d7c0ccb6f1242b073))
* **ai-moderation:** add religious expression safe list to stop Astaghfirullah false positives ([edb55fb](https://github.com/asepharyana/GMW/commit/edb55fb5bf1316094a1a0e82aa843fe2c023cff6))
* **ai-moderation:** add rule to prevent false positive on QWERTY typos like 'ngodonf' ([a3ef3bf](https://github.com/asepharyana/GMW/commit/a3ef3bf7f16d6fb882c7da4fdc3545d57afaa4ca))
* **ai-moderation:** apply the auto-delete grace period ([a2c466b](https://github.com/asepharyana/GMW/commit/a2c466b33c59ef9b8e51e83e5e0a32827a0b58c6))
* **ai-moderation:** attachment-upload race dropped images before vision ([4f4c435](https://github.com/asepharyana/GMW/commit/4f4c43555f8dddb682461cbca3c3906608b5faac))
* **ai-moderation:** audit prompts to reduce false positives ([0ac056d](https://github.com/asepharyana/GMW/commit/0ac056dc8ab7cd48bbaa7a45bd1fa92f03035003))
* **ai-moderation:** bedah delay attachment ~330s -> target <20s ([842610b](https://github.com/asepharyana/GMW/commit/842610b1af073d0da8cf5a1d4d3fc51c22cf148c))
* **ai-moderation:** carry vision descriptions into the memory bank ([45ee8ad](https://github.com/asepharyana/GMW/commit/45ee8ad7e42565d66c6d094d81187f758edda1c9))
* **ai-moderation:** don't cache text-only results for messages with media ([6effb51](https://github.com/asepharyana/GMW/commit/6effb51b5deef5029926185c985b4a3f5cf79fa5))
* **ai-moderation:** downgrade operational logs to debug and add missing debug logs to silent early-return paths ([e55ee34](https://github.com/asepharyana/GMW/commit/e55ee342b1d988307af47239820b6a94f3bd2363))
* **ai-moderation:** eliminate double-queue on failure and spam-retry ([5c0a837](https://github.com/asepharyana/GMW/commit/5c0a837cf000ae976baa59fb37fa0bb909e26ce3))
* **ai-moderation:** enforce concurrency cap, prune stale counters, and prevent retry collisions ([0a71e76](https://github.com/asepharyana/GMW/commit/0a71e76e629bfa1e144fc2bfcd7e83feb859c2eb))
* **ai-moderation:** fallback to discord_url when uploaded_url is null for attachment images ([aaebe16](https://github.com/asepharyana/GMW/commit/aaebe168cf25fe61a206d83192ff6a3ec8dcf0e4))
* **ai-moderation:** guard against stale empty imageUrl rows from base64→URL migration ([9287cb7](https://github.com/asepharyana/GMW/commit/9287cb731964e57cc4757b24ee3edc3bfdcf3011))
* **ai-moderation:** harden ambiguity handling for slang/singkatan ([507b843](https://github.com/asepharyana/GMW/commit/507b843075f5246d6effff37603ebc688ddfa18b))
* **ai-moderation:** honour AI_LLM_MAX_COMPLETION_TOKENS ([d72bb07](https://github.com/asepharyana/GMW/commit/d72bb076869ea6ec2524dd264d2c18fc9278c1c5))
* **ai-moderation:** implement exponential backoff for LLM and vision API retries ([c304d4c](https://github.com/asepharyana/GMW/commit/c304d4ca7c7333041cdef2359cf9bf22ad2a271b))
* **ai-moderation:** implement prompt analysis recommendations ([12f9b55](https://github.com/asepharyana/GMW/commit/12f9b55000dd426117598a72956a06408144c574))
* **ai-moderation:** judge a link together with the embed it resolves to ([5bdb9a0](https://github.com/asepharyana/GMW/commit/5bdb9a0ec8a616f0087e3690fd6e521d827994ba))
* **ai-moderation:** matikan hot requeue loop saat upload attachment in-flight ([ecbf261](https://github.com/asepharyana/GMW/commit/ecbf2617e4028651e044a38c6244ad320db718ce))
* **ai-moderation:** memory and KBBI are references, not verdict drivers ([968925c](https://github.com/asepharyana/GMW/commit/968925c76087b712c91e8f27bdad7060e0313001))
* **ai-moderation:** never cache vision outputs that claim 'no image seen' ([c18431b](https://github.com/asepharyana/GMW/commit/c18431bdbf6eba818afa730b0daf9f20a2d45844))
* **ai-moderation:** patch structural bypass vulnerabilities in NLP pipeline ([71a8a9e](https://github.com/asepharyana/GMW/commit/71a8a9e6e196d92d90123211a605a962e135f5e1))
* **ai-moderation:** prevent false positive SARA flag for IMPHNEN project name ([b508a39](https://github.com/asepharyana/GMW/commit/b508a39ff78aadc1bf2f84235fd88330eb4fc413))
* **ai-moderation:** prevent LLM from hallucinating furry slang on common names and unknown words ([cfe7230](https://github.com/asepharyana/GMW/commit/cfe7230a55e4d81e33c7f7a6e6481e9febd77d8c))
* **ai-moderation:** raise retry backoffs and cooldowns, make 429 retryable, reduce prompt false positives ([25c86dc](https://github.com/asepharyana/GMW/commit/25c86dcc30934604cc2733bb7540a24d991ea04c))
* **ai-moderation:** read delta.reasoning_content in stream aggregation — image vision never returned text ([50371bd](https://github.com/asepharyana/GMW/commit/50371bd2d1d4b875b51a80f919f3c4b66d9eb72f))
* **ai-moderation:** remove indonesianTextNormalizer to stop hallucinated slang flags ([e6e44b3](https://github.com/asepharyana/GMW/commit/e6e44b30c7926d8ec20b67bf43375d5218de7e51))
* **ai-moderation:** remove user history from prompt to eliminate confirmation bias loop ([da88533](https://github.com/asepharyana/GMW/commit/da885339f9aa3b7f152ee0deedc4f13b913f4299))
* **ai-moderation:** resolve race conditions and implement processing state ([09f6e80](https://github.com/asepharyana/GMW/commit/09f6e80ddd4c26ba6605de28865fa9ab65d9fad9))
* **ai-moderation:** restrict vision cache pre-download check to stickers and custom emojis only ([269a13d](https://github.com/asepharyana/GMW/commit/269a13d96a8e3f4c6f69a4393b9c4c376f253ddc))
* **ai-moderation:** restructure hindsight/memory usage to prevent false positives ([0c3e29b](https://github.com/asepharyana/GMW/commit/0c3e29b57b1df2b7db720206e6452c21191e87ca))
* **ai-moderation:** skip caching error results to prevent false positives from transient failures ([946343e](https://github.com/asepharyana/GMW/commit/946343ec8cc3b274e808e97c22dce2c3e98f722a))
* **ai-moderation:** strip fallback text from LLM analysis content ([aad62bc](https://github.com/asepharyana/GMW/commit/aad62bc66befb5eb7a334c54b8651d8af4e7ac55))
* **ai-moderation:** treat insults toward bot as harassment (auto-delete) ([4cc3798](https://github.com/asepharyana/GMW/commit/4cc379863eaabff8b8c46462427cab88c169e7d6))
* **ai-moderation:** use cached status instead of hardcoding "clean" for cache hit results ([b3d4211](https://github.com/asepharyana/GMW/commit/b3d42118bd176d76ce83252d6f162cac580f9e4b))
* **ai-moderation:** use generic sender name and force descriptive media analysis to prevent bad global cache poisoning ([08c624f](https://github.com/asepharyana/GMW/commit/08c624fcf4f20803f2fdd464d8e34dc1cb966d4b))
* **ai:** pertahankan status warn di cache moderasi + bersihkan prompt stale ([1397380](https://github.com/asepharyana/GMW/commit/1397380fe941114f720f0a2686bf4922d98cbe2b))
* align dashboard message api shape ([fbf0f11](https://github.com/asepharyana/GMW/commit/fbf0f11db17bebd2a0da4402a2c3a2a7d1797c91))
* align ytdlp and playTranscode tests with actual implementations ([cc2c247](https://github.com/asepharyana/GMW/commit/cc2c2473116e5d955ac339e4c776292380e2c377))
* allow pnpm install to proceed without frozen lockfile in Dockerfile ([2821b4c](https://github.com/asepharyana/GMW/commit/2821b4cfae88ad9e19fb9bbe1ab8d5b30957e45e))
* analysis output wajib deskriptif — bukan generic placeholder ([62d7d19](https://github.com/asepharyana/GMW/commit/62d7d19b538fce32f8ef2f428703fc9350b5b988))
* **analytics:** align flag counts and violation score math ([bda8304](https://github.com/asepharyana/GMW/commit/bda8304bb936d6b6d5ad0dd1ab7bfa8ce034f46e))
* **analytics:** filter out common file extensions from topic words ([67daea2](https://github.com/asepharyana/GMW/commit/67daea2f52f1536b4ca5e3a838e607c451639d36))
* **analytics:** improve topic word filtering with Indonesian stop words and stricter noise reduction ([8918dd0](https://github.com/asepharyana/GMW/commit/8918dd09e29d3a8f24fd8b897652ae8ed4f5db81))
* **analytics:** replace regexp_split_to_table with UNNEST+STRING_TO_ARRAY and fix regex escapes ([cbee35c](https://github.com/asepharyana/GMW/commit/cbee35c3486ef9e3d75942ca21f133b956ea86db))
* **analytics:** simplify GROUP BY and ORDER BY clauses in getDailyTrend function ([ce945c8](https://github.com/asepharyana/GMW/commit/ce945c8af0e528887296c795ced5b14c881c5d73))
* **auth:** force activeTab to messages if not authenticated — prevent localStorage carryover ([77812f9](https://github.com/asepharyana/GMW/commit/77812f9452bb0b5938f2b7f22ace553f6e0d5351))
* **auth:** only guard Live tab, messages & dashboard are public ([0ae1ef1](https://github.com/asepharyana/GMW/commit/0ae1ef1987fcb6dfc95b8f9d7c61391241bf5c91))
* **auth:** only reset activeTab on mount, don't block tab switching ([0926f23](https://github.com/asepharyana/GMW/commit/0926f235cb18e3492ed9e516df4df46bffed57ee))
* **auto-delete, worker, metadata, policy:** enforce recommended_action, skip NSFW to terminal state, expose channel context, add channelContextWiring test ([da05182](https://github.com/asepharyana/GMW/commit/da05182607b8faa07b0dc8c83541c285fcffcd67))
* **auto-delete:** accept 'warn' recommendedAction + delete flagged+medium ([46d8892](https://github.com/asepharyana/GMW/commit/46d889271e94e3ee73c0ff1894c3d60632e423ce))
* **auto-delete:** derive severity/action from legacy fields, log at info level ([3cc6b7a](https://github.com/asepharyana/GMW/commit/3cc6b7a9246c47a981410bdbdfa1fecbf3557ee8))
* **auto-delete:** guard nickname reset on role hierarchy + surface LLM parse errors ([b38616e](https://github.com/asepharyana/GMW/commit/b38616e0519412940bd61ea8a0258d4cc7810846))
* **auto-delete:** prevent double-processing + improve error classification ([54e7220](https://github.com/asepharyana/GMW/commit/54e7220d06f7c59d653d0a666b3a3c4ae0712aba))
* **auto-delete:** read the nickname from the text metadata column, not an object ([71f2341](https://github.com/asepharyana/GMW/commit/71f2341c76b19384e2d5a53720f1575b45134998))
* **auto-delete:** reset the nickname, not the message, when the name is the violation ([f00bb5a](https://github.com/asepharyana/GMW/commit/f00bb5a361ffc117286b5ff8976c050cacd11caf))
* **auto-delete:** stop recording already-deleted messages as failures ([28dd625](https://github.com/asepharyana/GMW/commit/28dd625301315913d7e226ee779b8bef3c86b477))
* auto-fix code quality [skip ci] ([42c0e4f](https://github.com/asepharyana/GMW/commit/42c0e4f5149ed1d3df073ac5b35dea8d3768d9d4))
* auto-fix code quality [skip ci] ([92d4063](https://github.com/asepharyana/GMW/commit/92d406342f36100b9b7ef9dce78679b67c8aeb76))
* auto-fix code quality [skip ci] ([2d50b61](https://github.com/asepharyana/GMW/commit/2d50b61e6932f5176af4ee58035101f4d06597ea))
* auto-fix code quality [skip ci] ([b6ed373](https://github.com/asepharyana/GMW/commit/b6ed3737ef9cbc961aca404679d2a50a625576e4))
* auto-fix code quality [skip ci] ([02cb9b1](https://github.com/asepharyana/GMW/commit/02cb9b1a522f140597f8152a802607a7ca8f048d))
* auto-fix code quality [skip ci] ([f963f26](https://github.com/asepharyana/GMW/commit/f963f267488f2af85a58414093f43b8730eb4575))
* auto-fix code quality [skip ci] ([747b3eb](https://github.com/asepharyana/GMW/commit/747b3eb2b5bfdfb17c3134ea5991513649f791a9))
* auto-fix code quality [skip ci] ([1b7ddd2](https://github.com/asepharyana/GMW/commit/1b7ddd23635c9e2b70ddc9dd2b4b746035e7e803))
* auto-fix code quality [skip ci] ([863794f](https://github.com/asepharyana/GMW/commit/863794f2dbf9756293ef67df8cda5fb35a7292d2))
* auto-fix code quality [skip ci] ([94a729f](https://github.com/asepharyana/GMW/commit/94a729f4d299878952ff22f188a80cc98882fab4))
* auto-fix code quality [skip ci] ([53cb7a8](https://github.com/asepharyana/GMW/commit/53cb7a87b4f6e9b195070bf520a3fa568747f4c1))
* auto-fix code quality [skip ci] ([9dfb0fc](https://github.com/asepharyana/GMW/commit/9dfb0fce5030839792e8d8898afb10d4e4d9f411))
* auto-fix code quality [skip ci] ([31e9f5a](https://github.com/asepharyana/GMW/commit/31e9f5ad52a8bcf4f314bb2737b3352918e7a8b2))
* auto-fix code quality [skip ci] ([21886a8](https://github.com/asepharyana/GMW/commit/21886a8509a28d6720980f2a7f3fefb666d48114))
* auto-fix code quality [skip ci] ([739acb9](https://github.com/asepharyana/GMW/commit/739acb96bd2b7a0994af6fe5dd1d32264fd0c151))
* auto-fix code quality [skip ci] ([aa2cb7f](https://github.com/asepharyana/GMW/commit/aa2cb7f51672fce7613c7fb7590854efca763b32))
* auto-fix code quality [skip ci] ([160f6de](https://github.com/asepharyana/GMW/commit/160f6de1d7c1d8ac04174d5373bb6fc42c06025e))
* auto-fix code quality [skip ci] ([2d38bd1](https://github.com/asepharyana/GMW/commit/2d38bd1825670ed024d07cc02c070076b8210f9c))
* auto-fix code quality [skip ci] ([fe1711f](https://github.com/asepharyana/GMW/commit/fe1711f7c9cf3e1d095b2c5ca1b78913346c38d6))
* auto-fix code quality [skip ci] ([a52c28c](https://github.com/asepharyana/GMW/commit/a52c28c2c22a141c7e3a0f7ffe69c7d61ef91a51))
* auto-fix code quality [skip ci] ([3db779b](https://github.com/asepharyana/GMW/commit/3db779b29208c830788cc352493153852bd7ca92))
* auto-fix code quality [skip ci] ([909edd8](https://github.com/asepharyana/GMW/commit/909edd8b92b99d6573417dca4512d2335b6d7ce6))
* auto-fix code quality [skip ci] ([fdd1642](https://github.com/asepharyana/GMW/commit/fdd1642f8a8f4e08fa387e0782c6f182fbf0093d))
* auto-fix code quality [skip ci] ([e3895d2](https://github.com/asepharyana/GMW/commit/e3895d25266d094286fadb7207c901fd18f064f4))
* auto-fix code quality [skip ci] ([9d8154c](https://github.com/asepharyana/GMW/commit/9d8154ce0d374e493fe4be2082af2c15f862a73e))
* auto-fix code quality [skip ci] ([c8848d2](https://github.com/asepharyana/GMW/commit/c8848d21787a7e0c5e6cbed527dc62d9f945f447))
* auto-fix code quality [skip ci] ([d00e68e](https://github.com/asepharyana/GMW/commit/d00e68e542903db7c7f4df35ec46d301520af7f7))
* auto-fix code quality [skip ci] ([86d9b93](https://github.com/asepharyana/GMW/commit/86d9b937ac1b6d24553ff7737cf69d46aa27b08d))
* auto-fix code quality [skip ci] ([44c26b8](https://github.com/asepharyana/GMW/commit/44c26b848319e3c07c6a860ac2e8b071786d080f))
* auto-fix code quality [skip ci] ([dce3e9f](https://github.com/asepharyana/GMW/commit/dce3e9fe6af6f04196a868f163b8434aa9718265))
* auto-fix code quality [skip ci] ([0281d38](https://github.com/asepharyana/GMW/commit/0281d38c0b07753745fed9a96dac823abe4e4d01))
* auto-fix code quality [skip ci] ([1cf6500](https://github.com/asepharyana/GMW/commit/1cf650082422b25bd77c0e4feb3439b3d95b7a67))
* auto-fix code quality [skip ci] ([0d90088](https://github.com/asepharyana/GMW/commit/0d90088d284103703ec3aca7112d993a1da3a94d))
* auto-fix code quality [skip ci] ([9cb6e97](https://github.com/asepharyana/GMW/commit/9cb6e976a173a7681a797c1a0f5be9420be4f63f))
* auto-fix code quality [skip ci] ([5b9a4cf](https://github.com/asepharyana/GMW/commit/5b9a4cf6d496c8a84940b47a23e040b6674d6f94))
* auto-fix code quality [skip ci] ([01b1518](https://github.com/asepharyana/GMW/commit/01b15181cae9e6342b6778195fde486cbb735ed4))
* auto-fix code quality [skip ci] ([182b722](https://github.com/asepharyana/GMW/commit/182b722d8ffd6f55140c16eb8f8a5ea3b6f6358e))
* auto-fix code quality [skip ci] ([df5aa46](https://github.com/asepharyana/GMW/commit/df5aa46627c08bf4d9e46176e090ca998115b74c))
* auto-fix code quality [skip ci] ([301bda2](https://github.com/asepharyana/GMW/commit/301bda22195048047237d695a41237c4c7e1a518))
* auto-fix code quality [skip ci] ([bccfbd3](https://github.com/asepharyana/GMW/commit/bccfbd325c904c0d92246bcdb64bf99b968d3060))
* auto-fix code quality [skip ci] ([563f8a1](https://github.com/asepharyana/GMW/commit/563f8a1a0be6b0d7541ee72e88f74d07eff270e2))
* auto-fix code quality [skip ci] ([1bcb0ba](https://github.com/asepharyana/GMW/commit/1bcb0bab7a0029aafe378d8bb3e33b4656d758ec))
* auto-fix code quality [skip ci] ([e44800b](https://github.com/asepharyana/GMW/commit/e44800b652b5e5453868357a28327b94124d112c))
* auto-fix code quality [skip ci] ([c47c5e4](https://github.com/asepharyana/GMW/commit/c47c5e411770c96c23a27e07b4af24e012729a0a))
* auto-fix code quality [skip ci] ([d27dc05](https://github.com/asepharyana/GMW/commit/d27dc05942e38986682450b717aab2d8f7738683))
* auto-fix code quality [skip ci] ([68ec6c7](https://github.com/asepharyana/GMW/commit/68ec6c71bc5ecc2e060d78a26c00cb168004beb3))
* auto-fix code quality [skip ci] ([a9439cc](https://github.com/asepharyana/GMW/commit/a9439ccd0488bf216a92674f2de4760cf182deb7))
* auto-fix code quality [skip ci] ([8351174](https://github.com/asepharyana/GMW/commit/83511742111bf5687c8ee3805748cc5cdf91ff88))
* auto-fix code quality [skip ci] ([ce3cd32](https://github.com/asepharyana/GMW/commit/ce3cd32ac589c4354ae71e4f0ff9f561736169e2))
* auto-fix code quality [skip ci] ([27b7746](https://github.com/asepharyana/GMW/commit/27b7746f8f202fedab80eac978042a145d653e61))
* auto-fix code quality [skip ci] ([41e1e43](https://github.com/asepharyana/GMW/commit/41e1e4380b9c4dd199bbafecc9b5e18295743218))
* auto-fix code quality [skip ci] ([a12d188](https://github.com/asepharyana/GMW/commit/a12d18884814b0e2ce45d59ab2cd574f43165dbe))
* auto-fix code quality [skip ci] ([401155b](https://github.com/asepharyana/GMW/commit/401155b50176910d39d43ecfb5229d80b06166c0))
* auto-fix code quality [skip ci] ([ea97dce](https://github.com/asepharyana/GMW/commit/ea97dcea794466a1202057ddf0c32ce251587a0a))
* auto-fix code quality [skip ci] ([25a9e11](https://github.com/asepharyana/GMW/commit/25a9e1194562c6db980775ba04633e93eb97b443))
* auto-fix code quality [skip ci] ([45f2598](https://github.com/asepharyana/GMW/commit/45f259893776504ea24dc3565b74eb175399fb36))
* auto-fix code quality [skip ci] ([73f13ec](https://github.com/asepharyana/GMW/commit/73f13ecac110d828e96caa8ca5f8d864794e4882))
* auto-fix code quality [skip ci] ([87ccbbc](https://github.com/asepharyana/GMW/commit/87ccbbce8e941a312efa640452982883d0d84586))
* auto-fix code quality [skip ci] ([2ef28cc](https://github.com/asepharyana/GMW/commit/2ef28cc5c7d0d827b259107fcc2c7b93da021111))
* auto-fix code quality [skip ci] ([aace81c](https://github.com/asepharyana/GMW/commit/aace81c2d4a5370414d93e391e4e0f4382073cc7))
* auto-fix code quality [skip ci] ([071aab7](https://github.com/asepharyana/GMW/commit/071aab72ed02928a85bfcd77c2a0b87a4015c5c2))
* auto-fix code quality [skip ci] ([fbee943](https://github.com/asepharyana/GMW/commit/fbee943eba974df1697405a35147507aaa6b5260))
* auto-fix code quality [skip ci] ([d9a64d6](https://github.com/asepharyana/GMW/commit/d9a64d693f15f7761d3bfb644ec0dc2fdb5f4797))
* auto-fix code quality [skip ci] ([#81](https://github.com/asepharyana/GMW/issues/81)) ([b5b370e](https://github.com/asepharyana/GMW/commit/b5b370e6eb0d8b525b9fef9bedc04427d5504024))
* auto-fix code quality [skip ci] ([#95](https://github.com/asepharyana/GMW/issues/95)) ([a40e353](https://github.com/asepharyana/GMW/commit/a40e353e599615ffbf7ea1e442c68de9a7f23a99))
* **automod:** flow real LLM analysis + descriptive fallback ([60084b3](https://github.com/asepharyana/GMW/commit/60084b3cc3bbd835dc35604f7bb98a31cf23751b))
* **automod:** force float encoding for embeddings — Nvidia models reject base64 ([7ab9a7f](https://github.com/asepharyana/GMW/commit/7ab9a7fd2d308ceb653d3b91033e20abb4215c3d))
* **automod:** parenthesize ?? chain in autoDeleteNotify — Node runtime SyntaxError ([8480407](https://github.com/asepharyana/GMW/commit/8480407167abfd6051a7574ba1c3f6d886f0d87f))
* **automod:** sanitize Discord tokens + boundary phone regex in Layer 1 ([a2cda74](https://github.com/asepharyana/GMW/commit/a2cda745f7ce7e7b57387f73932d4505503d8dee))
* backend and discord-gateway improvements ([ade5d6a](https://github.com/asepharyana/GMW/commit/ade5d6a7c3ee8598e233e7647a2c378a7bcd85b1))
* **backend:** bind the dashboard to loopback, not 0.0.0.0 ([aa1c025](https://github.com/asepharyana/GMW/commit/aa1c025556755915ebf85f23709006daa28da2ca))
* **backend:** drop .js extension on @/ alias imports (embed/qdrant) ([100b628](https://github.com/asepharyana/GMW/commit/100b62800c42704d02cae23a36c984be3cde218a))
* **backend:** force-exit failsafe so shutdown never hangs ([f251e69](https://github.com/asepharyana/GMW/commit/f251e69f51914cf0c7239a6a50de0e282309ded2))
* **backend:** handle voice PCM as JSON instead of binary ([1c7b7e6](https://github.com/asepharyana/GMW/commit/1c7b7e6398ccf8dfcb418a2a148cc4299835e824))
* **backend:** only require auth for voice/media routes, rest public ([ffea9bb](https://github.com/asepharyana/GMW/commit/ffea9bb0ba0393de615c86ca7d6be369ec3dccaf))
* **backend:** release websocket sockets before draining http ([82e844a](https://github.com/asepharyana/GMW/commit/82e844af264e5d2c5a2c3c8779a6ee82f073d4a5))
* **backend:** remove dead user_reputations schema (table + type aliases) ([7e50c00](https://github.com/asepharyana/GMW/commit/7e50c000dc8e2979ae73daf667e076c71ec53e52))
* **backend:** sort vitest import in stream-many test (CI biome gate) ([29baba3](https://github.com/asepharyana/GMW/commit/29baba3a72bcd8f54584acb11cf5ae5bc3ef06eb))
* **backend:** stop migrations from closing the pool the app runs on ([ab9ae61](https://github.com/asepharyana/GMW/commit/ab9ae610675160ecc8e4916a8aed7aaead5bd6c7))
* **backend:** stop three moderation procedures 500ing on live data ([6cd30ff](https://github.com/asepharyana/GMW/commit/6cd30ffe143753da541d2682dbd94c2880ca9493))
* build @bete/shared before frontend in Dockerfile ([655380d](https://github.com/asepharyana/GMW/commit/655380dd8d548b8e1f981bdb6a0f925f9ccc17ea))
* **build:** make oRPC/tRPC dist runnable under node ESM (deploy crashloop) ([726a8e1](https://github.com/asepharyana/GMW/commit/726a8e116b2f983299a2242cdb5559daba60f4c0))
* **build:** resolve Tailwind 4 [@apply](https://github.com/apply) breaking changes ([d53ec74](https://github.com/asepharyana/GMW/commit/d53ec74d644d4c83d7d8c2d47a019a17e7eb7783))
* **build:** run fix-imports after tsc in both services ([eaea8c6](https://github.com/asepharyana/GMW/commit/eaea8c6a292356e5d9bfa0170613677630fca9bd))
* bypass Cloudflare WAF 403 blocks by spoofing User-Agent and removing X-Stainless headers ([7126959](https://github.com/asepharyana/GMW/commit/71269595485a507f6c7085ac9a9c359340e50767))
* cap AI batch size and split failed batches ([0eee7b9](https://github.com/asepharyana/GMW/commit/0eee7b9390b2fdcbb67b59af1b68d199dcf70c5e))
* capture server nickname (member displayName) per action ([ea23c40](https://github.com/asepharyana/GMW/commit/ea23c405fa4d64e2474beea330f4dce73aa5e193))
* **capture:** exclude threads inside excluded channels ([fcb199a](https://github.com/asepharyana/GMW/commit/fcb199a6aecbee994b5eee87b901d0156cb2574a))
* **capture:** skip age-restricted/NSFW channels entirely ([ebfe942](https://github.com/asepharyana/GMW/commit/ebfe942db9534c307d227957fc1c347209a0e019))
* cd to lib dir in wrapper so drizzle migrations can find _journal.json ([9957321](https://github.com/asepharyana/GMW/commit/99573214239e60a098512c107004e4a2fa8c0668))
* change deploy workflow target branch and pull command to master ([a3fd6e3](https://github.com/asepharyana/GMW/commit/a3fd6e3811bc821c9f3fcef34d4188eb91c7833e))
* **chatbot:** disable thinking + use non-streaming LLM call ([cf1ec25](https://github.com/asepharyana/GMW/commit/cf1ec25c71517110a090c420e69c0b602b58dec6))
* **chatbot:** FAB opens chat directly — remove extra toggle + UX polish ([9718940](https://github.com/asepharyana/GMW/commit/9718940258dcf16b8955ce369a1a996153b96ecc))
* **chatbot:** proper system role, tool catalog prompt, more rounds/history, tool failure observability ([9682abe](https://github.com/asepharyana/GMW/commit/9682abef82596be73db41abc9ec6b42628bb6f1c))
* CI biome errors + enhanced GUILD_CREATE/READY voice_states diagnostic ([43594af](https://github.com/asepharyana/GMW/commit/43594af3c81cdd4a7aa5400ac9a6272c3fb4c379))
* CI with nightly act_runner v0.6.1+1 ([a4937ab](https://github.com/asepharyana/GMW/commit/a4937ab80538324abe4ae378e385c9d606d99801))
* **ci:** add build tools to backend Dockerfile for native deps ([490aad7](https://github.com/asepharyana/GMW/commit/490aad77040ff02856dc150dbc6f3c72d603507f))
* **ci:** add docker compose down before up to resolve container name conflict ([bf5849f](https://github.com/asepharyana/GMW/commit/bf5849f235ac8109f617d832a988a333ccae4cc7))
* **ci:** clear biome errors, and record the policy version that actually ran ([3424e14](https://github.com/asepharyana/GMW/commit/3424e14788e079f0e71cc41ed8849f430c6fc9ae))
* **ci:** clear the biome error that failed run 36314600675 ([081d6bb](https://github.com/asepharyana/GMW/commit/081d6bb0808778c73fcdffde589de922999f2f36))
* **ci:** correct nginx conf path in Dockerfile.proxy ([8c4b32f](https://github.com/asepharyana/GMW/commit/8c4b32f5e1b3173b4619e747d23338168a643c3e))
* **ci:** deploy by SHA tag, not mutable :latest ([b5d4e46](https://github.com/asepharyana/GMW/commit/b5d4e46b792b01d8753abd8ea49da61395ec0d34))
* **ci:** drop git clone, generate docker-compose inline instead ([e142bd5](https://github.com/asepharyana/GMW/commit/e142bd5ad2091eb5cf1133a6164ad98cd2962a14))
* **ci:** force remove stale containers before up to avoid name conflict ([34719d3](https://github.com/asepharyana/GMW/commit/34719d3366b773f81bbd7a55f874ea09b3c09415))
* **ci:** lint and a11y fixes unblocks GHA deploy ([7f41961](https://github.com/asepharyana/GMW/commit/7f4196124dec95027bac7890a857b515e7d88ffd))
* **ci:** lowercase GHCR owner name to fix 'repository name must be lowercase' error ([ee540d1](https://github.com/asepharyana/GMW/commit/ee540d11f6005eb2eb8e8f95152751c9176aa93c))
* **ci:** proper git clone/pull pattern like ZeaVis-Edu ([5fdf951](https://github.com/asepharyana/GMW/commit/5fdf9514355c0c859b3c7d9e8e0ae1ba6d864c7b))
* **ci:** provision postgres and apply schema before the test step ([5b3e53b](https://github.com/asepharyana/GMW/commit/5b3e53bed63f7cf3bb1d7f45c8288028338878c5))
* **ci:** recover attic client binary in VPS-hop fallback path ([8743fcc](https://github.com/asepharyana/GMW/commit/8743fcc0b50ef721632160fe9c44fa7ad729e1bf))
* **ci:** remove --force-recreate from docker compose up ([02564e1](https://github.com/asepharyana/GMW/commit/02564e130274b95a1c67ed54e37ee3c1e87f473c))
* **ci:** rename Dockerfile.nginx to Dockerfile.proxy to match workflow matrix ([6010319](https://github.com/asepharyana/GMW/commit/60103194863cf73d666d1043e67a22167ee50245))
* **ci:** replace leftover pnpm reference in gateway nativeBuildInputs with bun (build failure) ([fdc7f01](https://github.com/asepharyana/GMW/commit/fdc7f01c2699b207edae801495fb90f051e55e50))
* **ci:** resolve TS build errors across all services ([c317cfb](https://github.com/asepharyana/GMW/commit/c317cfb4203d36fd45e99f7ca5ead20a343fbe24))
* **ci:** restart the moderation worker on gateway deploy ([2455cee](https://github.com/asepharyana/GMW/commit/2455cee1fe43d389ea3ce2437d43aff2194bb45e))
* **ci:** run every gate through pnpm, not a bare moon binary ([c1e7b95](https://github.com/asepharyana/GMW/commit/c1e7b95b83f1626772fbd795dda929a4d434c96d))
* **ci:** run nix build with root workspace; align packageManager and Docker ([3984ee9](https://github.com/asepharyana/GMW/commit/3984ee95a2f44958213a7084da3fcfb120b6b970))
* **ci:** stop embedding the release notes in the release commit ([7c0964f](https://github.com/asepharyana/GMW/commit/7c0964fa076d8a24d2260a4648c954fdf3fa36b3))
* **ci:** suppress prism-media type definition errors in build ([7af4af0](https://github.com/asepharyana/GMW/commit/7af4af06a63b9b28154569023617cf6467f60744))
* **ci:** update git remote URL before fetch on VPS ([3d62477](https://github.com/asepharyana/GMW/commit/3d62477a68362b063a8477a9625e31e0785bbb7b))
* **ci:** update repo URL to new location MythEclipse/GMW ([5ae6b73](https://github.com/asepharyana/GMW/commit/5ae6b73c1f8c8549034543685df88b7b610a9cc5))
* **ci:** use git-pull pattern like ZeaVis-Edu, all images from GHCR ([73efc71](https://github.com/asepharyana/GMW/commit/73efc716a5d711b0c3089c961cdbbd2ad2fd9b43))
* **ci:** use SCP to copy docker-compose and nginx from repo instead of hardcoded cat ([bf0d009](https://github.com/asepharyana/GMW/commit/bf0d0090c9da4a9e168985f9123586187a9a76db))
* **ci:** use x-access-token for git clone/pull on private repo ([53d16dc](https://github.com/asepharyana/GMW/commit/53d16dc9cdc8a4c824c740a42013f52840372619))
* **ci:** write .env and recordings to infra/docker/ relative to compose ([1a794f3](https://github.com/asepharyana/GMW/commit/1a794f35fb2cac9720866b0dada2369ec033990d))
* **client:** ensure absolute URL for RPCLink to prevent TypeError on requests ([7162346](https://github.com/asepharyana/GMW/commit/71623468801082a66f9a54259189956aabb20fba))
* compile Prisma generated client to JS + fix nginx pid path ([982d57d](https://github.com/asepharyana/GMW/commit/982d57d18bfddbf8843eb8da9f10e2701b6d3805))
* **concurrency:** eliminate all identified double-queue and race conditions ([e00b23f](https://github.com/asepharyana/GMW/commit/e00b23f9b8ad373fb3e0126ae649c5dbc986d51c))
* **config:** correct regex for DISCORD_TOKEN transformation to remove quotes ([4cd9230](https://github.com/asepharyana/GMW/commit/4cd92303ef64d3190ca3f4bb7e0e9e3b245953e4))
* copy codebase to VPS using appleboy/scp-action to avoid git clone/pull auth dependency ([a92ad63](https://github.com/asepharyana/GMW/commit/a92ad630c9da33340f1ea76ef15a4d6d9c3d2e53))
* correct import ordering and update tests for drizzle-orm migration ([b600dad](https://github.com/asepharyana/GMW/commit/b600dad011e4e21913ad6c4c2b46bd1fbcc8e4c8))
* correct typo in config validation comment ([f940097](https://github.com/asepharyana/GMW/commit/f94009767b2bd67278edd7a7fc705eaadb3b9777))
* correct WebCodecs AudioData.copyTo API and decoder lifecycle ([26efaa9](https://github.com/asepharyana/GMW/commit/26efaa9e4d909e5f8f35ff94c9761c5aca0099b4))
* **dashboard:** infinite scroll, auto-refetch, analytics cache invalidation, remove topic row cap ([4117f83](https://github.com/asepharyana/GMW/commit/4117f83c1b9a9f46d4cdc28bd3f1c7bca366b116))
* **dashboard:** publish verdicts so the live feed stops showing "unjudged" ([ef343b6](https://github.com/asepharyana/GMW/commit/ef343b68f920b0f05b1636ac4b2f6c1c8a936ff5))
* **dashboard:** surface the real queue states instead of a dead "processing" key ([2152b42](https://github.com/asepharyana/GMW/commit/2152b4279b094d2f973b0bc8d421fe921f28c2a6))
* **database:** handle PG15+ public schema CREATE privilege error in seedDrizzleHistory ([906aef1](https://github.com/asepharyana/GMW/commit/906aef180724aac196d9554030f06cbd23c7cf53))
* **database:** use public schema for drizzle migrations to avoid permission error ([378f1b6](https://github.com/asepharyana/GMW/commit/378f1b6bdc82764a63d4138761d509addaaa9294))
* **db:** add 0011_add_voice_transcription to drizzle journal ([6733ea8](https://github.com/asepharyana/GMW/commit/6733ea8f0121d3a87a661fb13b836d42b93bb984))
* **db:** add messages.ai_analysis_duration_ms, which no migration created ([c676012](https://github.com/asepharyana/GMW/commit/c676012227d6b0e288831ed0da1659481c9f4e77))
* **db:** add migration for AI moderation review schema ([29a186f](https://github.com/asepharyana/GMW/commit/29a186fea1a21412ddcbbf1708fbf8619b2adf1f))
* **db:** add migration for corrected_moderations table ([8ff547a](https://github.com/asepharyana/GMW/commit/8ff547af43b3e036852c26d64711de76e3e57765))
* **db:** correct migration 0012 timestamp — drizzle skips when < last applied ([2f298cf](https://github.com/asepharyana/GMW/commit/2f298cfe22626ba7a66c36a0d62a52f7ce7891a3))
* **db:** migration 0013 rename mascot_chat_messages to chatbot_messages ([6f41c22](https://github.com/asepharyana/GMW/commit/6f41c22cb5e923aa46091005a609b053d07ffa12))
* **db:** surface PG error code/detail/cause in voice recording insert failures ([a2beda7](https://github.com/asepharyana/GMW/commit/a2beda77c4ad54948e8416bfc8c4087993123658))
* **dependabot:** update package ecosystem from npm to bun ([08bfdce](https://github.com/asepharyana/GMW/commit/08bfdced6601a6a06304335fd2b9f6e2e60a0f87))
* **deploy:** gate the health check on the http surfaces, not just the units ([d65e2d1](https://github.com/asepharyana/GMW/commit/d65e2d1d8d9bf34ba53c6a35965be31bf6010454))
* **deploy:** restart every writer the data reset stops, and verify liveness ([2451d10](https://github.com/asepharyana/GMW/commit/2451d10d1f783aaaf116080d49375a3dd240a20d))
* **deploy:** stop the release chown escaping into the dev checkout ([40e375d](https://github.com/asepharyana/GMW/commit/40e375ded569af936d0bd139f87e0f061687b528))
* **deploy:** use trunk build for frontend, not pnpm ([03b257d](https://github.com/asepharyana/GMW/commit/03b257d5a70c8bd20931f5e0f54f283324e2260e))
* **discord-gateway:** add missing dependencies (axios, ws, @types/pg, @types/ws) ([5e3c2dd](https://github.com/asepharyana/GMW/commit/5e3c2dddb936b21714de7678170089e4785f1dba))
* **discord-gateway:** bypass Drizzle PG15 schema creation restrictions ([2e5371f](https://github.com/asepharyana/GMW/commit/2e5371f3eed7dfe0f02db530cd98a148da46fa6e))
* **discord-gateway:** generate Drizzle migrations and copy to Docker image ([e2c1197](https://github.com/asepharyana/GMW/commit/e2c1197caf30065bf2cb7356e9093eef272a143a))
* **discord-gateway:** handle forwarded message content via messageSnapshots ([d5c22a3](https://github.com/asepharyana/GMW/commit/d5c22a39591846784994062c48c89f858ee743dc))
* **discord-gateway:** require LLM API key only when AI analysis is enabled ([1e1fbb4](https://github.com/asepharyana/GMW/commit/1e1fbb4583e7f2bd90daa747046b4bd2f4378055))
* **discord-gateway:** resolve type errors in error logging - cast unknown error types to Error | string for logModerationError calls ([1acd452](https://github.com/asepharyana/GMW/commit/1acd452a2c0e4941b8e14332a2b7e34634f24afd))
* **discord-gateway:** skip migration if schema tables already exist ([58afa98](https://github.com/asepharyana/GMW/commit/58afa98132708883b44c3cf12565d1b4c5d5a3f3))
* **discord-gateway:** update tiktoken import to encoding_for_model and replace includeMediaInstructions boolean with mode enum ([8150c5a](https://github.com/asepharyana/GMW/commit/8150c5a20cf4fa0524b533f95f2f84171864e5a1))
* **discord-gateway:** use PostgreSQL positional parameters in sticker cache query ([cdbd8e1](https://github.com/asepharyana/GMW/commit/cdbd8e1684fc402274c0c5fd37c9e82b576cd969))
* **docker:** add build tools for native dependencies in discord-gateway ([6f4053c](https://github.com/asepharyana/GMW/commit/6f4053c1cc9dc678fbaac488c75d49f1c27ad0a6))
* **docker:** add ffmpeg to discord-gateway for voice transmit ([3fcc727](https://github.com/asepharyana/GMW/commit/3fcc727187b157966a14c53d8008337afa93e93c))
* **docker:** build @bete/shared before backend and discord-gateway ([0f32c2a](https://github.com/asepharyana/GMW/commit/0f32c2a83ac8e459099003ae38c7038b4ba8c2a0))
* **docker:** copy all workspace packages and root src to Dockerfiles ([30b03c6](https://github.com/asepharyana/GMW/commit/30b03c68b19ebeac28c8f67fb59e65b32d2b7cca))
* **docker:** copy packages/shared workspace dependency into backend and discord-gateway containers ([cd18169](https://github.com/asepharyana/GMW/commit/cd181698bc12280fe4a9e03ff4f8fdf4a2ed387d))
* **docker:** copy patches directory for pnpm patchedDependencies ([88a1b59](https://github.com/asepharyana/GMW/commit/88a1b59f021c64efefa1008055bf514274403744))
* **docker:** correct CMD paths for service builds ([a9fa222](https://github.com/asepharyana/GMW/commit/a9fa22262e6f1fe7876b6847170793bc1f5d417a))
* **docker:** create recordings directory with proper permissions ([60edb45](https://github.com/asepharyana/GMW/commit/60edb4576f099f650ae4b6581c7cc8c2b25898fb))
* **docker:** remove non-existent frontend/ and public/ COPY from frontend Dockerfile ([31c4a07](https://github.com/asepharyana/GMW/commit/31c4a077d2a330f80b7808eabeb3080b2b3d5807))
* **docker:** upgrade all Dockerfiles to node:22-alpine for pnpm v10 compatibility ([37ab92e](https://github.com/asepharyana/GMW/commit/37ab92e7ea69cc5bdeba4dafa2aba2cdd8dcd3f7))
* **docker:** use pnpm --filter to build each service in Dockerfiles ([e6668ff](https://github.com/asepharyana/GMW/commit/e6668ffe51af3ee2f20b8674bc57cc32817c040b))
* double-.js extension in @/ alias resolution (fix-imports.mjs) ([f5d5690](https://github.com/asepharyana/GMW/commit/f5d569040182e129aa3d94cf4ff8157b29d7aa40))
* edit history 'after' showed original content, not edited content ([5196cb0](https://github.com/asepharyana/GMW/commit/5196cb02216c54a772451f528536a2a09131af63))
* **eligibility:** treat monitor/review/warn as actionable and delete ([6259964](https://github.com/asepharyana/GMW/commit/6259964c05b4d94f820075fd95330814c13bef16))
* enforce max 1 concurrent AI LLM request ([6dc6a31](https://github.com/asepharyana/GMW/commit/6dc6a31ea7825174032288bdcc8057dbd17fc1eb))
* **enforcer:** fetch uncached channels and stop retrying them forever ([cc63da8](https://github.com/asepharyana/GMW/commit/cc63da87252f5d7267bcd24a410ecc8e24971e8b))
* **enforcer:** make the claim query legal Postgres ([586450b](https://github.com/asepharyana/GMW/commit/586450bf695d68065b4dbfacfe4c7b723108805c))
* enhance accessibility for Select component with ARIA attributes ([a54c34c](https://github.com/asepharyana/GMW/commit/a54c34c6b3599e43d88edebeabf8769244a8bf7d))
* enhance error logging with additional context in analysis and moderation processes ([069cf10](https://github.com/asepharyana/GMW/commit/069cf105f3412db36a2002962262afe7461d49b1))
* enhance message ID handling and error resilience in moderation response parsing ([5411f8e](https://github.com/asepharyana/GMW/commit/5411f8ea3d556d820cf60d434eac88a0c9ed683b))
* **env:** add additional channel ID to AI skip analysis list ([fa5c286](https://github.com/asepharyana/GMW/commit/fa5c286dbdd08941e5788aa9127b1829ac553903))
* exclude node_modules, .git, and giant assets from scp to prevent transfer timeout ([781b1da](https://github.com/asepharyana/GMW/commit/781b1da2dd5a06a9d2de2c5dbcf109ac21c61aff))
* expose bun on PATH for non-interactive SSH deploys ([34d17c3](https://github.com/asepharyana/GMW/commit/34d17c39ce13e9fb6fd0c2464d25e1e67157b228))
* false positive gambling detection + route collision + WS events ([#1](https://github.com/asepharyana/GMW/issues/1)) ([f1ddca5](https://github.com/asepharyana/GMW/commit/f1ddca5eeedf34df7adab87dfa6eb16ca3881cf2))
* **fe:** crash 'reading channel_id' + recharts width/height warnings ([ec89d64](https://github.com/asepharyana/GMW/commit/ec89d64dbf3a85f0f90144a8df2f7c065047ee7d))
* **fe:** crash 'reading charAt' on message avatar fallback ([8a4024f](https://github.com/asepharyana/GMW/commit/8a4024f619273cf2573c63a3b0ffca4aa8cfa68e))
* **fe:** dismiss auth overlay on outside click ([6bb9ade](https://github.com/asepharyana/GMW/commit/6bb9ade8b4a88bbf5e31ab61057b0ad5adc87915))
* **feed:** hide the analysis summary when the disclosure is open ([fa0d98a](https://github.com/asepharyana/GMW/commit/fa0d98ae7963983c02c3f67d4653a47de7721ac8))
* **fe:** handle Discord embed thumbnail/image as plain URL string in serde deserialization ([42ad1b4](https://github.com/asepharyana/GMW/commit/42ad1b42318428c43d065ac94e9860257a6e3427))
* **fe:** handle JSON-stringified fields from backend in message deserialization ([e73abf5](https://github.com/asepharyana/GMW/commit/e73abf596d6444b529755cb269cb32ae71752752))
* **fe:** light mode white text — remove background/color from body, set on .app-shell ([09100e9](https://github.com/asepharyana/GMW/commit/09100e97aa37d1095e70246bc52b21e39e7637f4)), closes [#e8edf5](https://github.com/asepharyana/GMW/issues/e8edf5)
* **fe:** perbaiki infinite loop dashboard, config fetching, infinite scroll, dan visualizer reactivity ([b063524](https://github.com/asepharyana/GMW/commit/b0635247595f1ed76f14ef4c8bdcd54bcb8ecde4))
* **fe:** remove remaining voice/recording/media leftovers from navigation, dashboard, and ws layer ([b72423c](https://github.com/asepharyana/GMW/commit/b72423c64d4ec39efbc07eee9b4410fd761008f8))
* **fe:** restore .app-shell glass background for light mode support ([08ddad4](https://github.com/asepharyana/GMW/commit/08ddad407738e550edf37a6399571ad03c77c93a))
* **fe:** wiring WS voice/media events, perbaiki race condition, leak, dan history fetch ([efb1f4e](https://github.com/asepharyana/GMW/commit/efb1f4e4a59951bd8cc5176ff67bbc9c81437910))
* **flake:** build from workspace root so @gmw/db symlink resolves ([cc26fd6](https://github.com/asepharyana/GMW/commit/cc26fd610912e8f2ef14b56f2689e3ac92740224))
* **flake:** correct @gmw/db symlink depth in installPhase ([7deb53a](https://github.com/asepharyana/GMW/commit/7deb53a3cda299fd922e3e5494d6e537959d26c0))
* **flake:** drop unknown bun pm rebuild step for opus ([40721c8](https://github.com/asepharyana/GMW/commit/40721c851f0d9309550303f6a1d9598f8b9cb507))
* **flake:** merge per-app node_modules over root in installPhase ([b0e23c3](https://github.com/asepharyana/GMW/commit/b0e23c32a11c2c5511919de1e898268c1a1fde86))
* **flake:** purge dangling pnpm symlinks in standalone tree ([42b8afd](https://github.com/asepharyana/GMW/commit/42b8afd412a731c3c0261f998adbe7c6f191135f))
* force remove conflicting containers before docker compose up ([c8975b6](https://github.com/asepharyana/GMW/commit/c8975b6f6d40c5a819aba3deddb16a3df3c44845))
* frontend missing components - proxy build sukses ([220c0a2](https://github.com/asepharyana/GMW/commit/220c0a2eaf08f9a1508c7e4bcb1757ea21e8f108))
* **frontend:** add vite preview allowedHosts and port config ([ccd3ccd](https://github.com/asepharyana/GMW/commit/ccd3ccd556e5e5e1e3740e6868a79481c03e1b9c))
* **frontend:** avoid duplicate analysis text in details ([3f6264e](https://github.com/asepharyana/GMW/commit/3f6264eba2d2ae63761c2ae9a1c5de8151946fbd))
* **frontend:** definite-height overlay chain so absolute panels anchor to viewport ([25d5097](https://github.com/asepharyana/GMW/commit/25d5097edb76c4c0645b991dc452c869ee620398))
* **frontend:** handle voice PCM data as JSON instead of binary ([2e9e9c1](https://github.com/asepharyana/GMW/commit/2e9e9c1a067626dccf639dfc962eba0ccac6fac1))
* **frontend:** let empty overlay areas click through to the constellation sky ([d3e3b47](https://github.com/asepharyana/GMW/commit/d3e3b4764a97a3f5cb382aade2ce4bffdfdbcc52))
* **frontend:** mobile nav pills fixed width so labels don't squeeze ([4d0bbed](https://github.com/asepharyana/GMW/commit/4d0bbed5967d5372892e4d437210acc25af64e6a))
* **frontend:** mobile navbar navigation + SSR hydration mismatch ([14bd20f](https://github.com/asepharyana/GMW/commit/14bd20f072dbd7b4e4ecaa31369f4868506bf9e2)), closes [#418](https://github.com/asepharyana/GMW/issues/418) [#418](https://github.com/asepharyana/GMW/issues/418)
* **frontend:** mobile navbar reachable to all pages + responsive form controls ([ae41f64](https://github.com/asepharyana/GMW/commit/ae41f64e46453f69e0326d15e92373e696aa2d8b))
* **frontend:** mount a Select.Root in the guild picker's empty state ([140e7a4](https://github.com/asepharyana/GMW/commit/140e7a402eb60ed5a779e0da7d6feb42d0988b71))
* **frontend:** normalisasi trailing slash pada isActivePath agar nav aktif terdeteksi ([1c8c0ca](https://github.com/asepharyana/GMW/commit/1c8c0ca0813659d82b62d47377124659672843b2))
* **frontend:** pass VITE_BE_API_URL and VITE_BE_WS_URL as Docker build args ([5a094c9](https://github.com/asepharyana/GMW/commit/5a094c926ac51dfbdd5eaf8a292f0805175f4be4))
* **frontend:** pindah aria-label mic meter ke wrapper role=status ([81ce518](https://github.com/asepharyana/GMW/commit/81ce5188eab37c91309060a07b8f870da62d4ebc))
* **frontend:** rebrand Bete → GMW (title, logo aria-label, dashboard heading) ([da02bff](https://github.com/asepharyana/GMW/commit/da02bfff9bb94186052ecbbbf4564c506b010a95))
* **frontend:** remove duplicate Dashboard entry in nav rail ([a4abe3a](https://github.com/asepharyana/GMW/commit/a4abe3abeab1eaa64151f3732b56bda726b840e2))
* **frontend:** rename stale 'AI heuristic reasoning' label to 'AI moderation analysis' ([54d0209](https://github.com/asepharyana/GMW/commit/54d02098c8ededc9d9e89207f554793562a5274d))
* **frontend:** render attached media on message cards ([3263c18](https://github.com/asepharyana/GMW/commit/3263c185e3661dc6b54e1a679ed6df74a6b4f134))
* **frontend:** responsive layout across all dashboard pages ([c892881](https://github.com/asepharyana/GMW/commit/c89288191e466966899634a9b315d128ae7fe784))
* **frontend:** restore eight dashboard components that were still rendered ([266efde](https://github.com/asepharyana/GMW/commit/266efde6e1bd074df24787c98cc0a84a6e414ddd))
* **frontend:** restore voice guild/channel picker + media URL queue input ([d65dc11](https://github.com/asepharyana/GMW/commit/d65dc11c73a884c02439139e5339822f80af6115))
* **frontend:** set preview port to 3000 to match traefik loadbalancer ([0f6cdff](https://github.com/asepharyana/GMW/commit/0f6cdff8eedc758e3ef678f21d6916203fe77c77))
* **frontend:** sidebar + command palette navigation, zero biome warnings ([25b220b](https://github.com/asepharyana/GMW/commit/25b220b7f9907d5c10e052191d2bbe70cb1e5e11))
* **frontend:** soften constellation glow for light theme ([33a557c](https://github.com/asepharyana/GMW/commit/33a557c7619e9eeba0acb249c00fe58255b04839))
* **frontend:** sort messages by created_at to fix WS race condition ([5658726](https://github.com/asepharyana/GMW/commit/5658726ea546fd06b8234c64c230141932a709c1))
* **frontend:** tab bar invisible, select sentinels leaking, square badges ([9c9e5ad](https://github.com/asepharyana/GMW/commit/9c9e5ad060313aa6949eba139fa6f081175b4703))
* **frontend:** type parameter in analysis view map ([b446665](https://github.com/asepharyana/GMW/commit/b446665312cff752027d2c7e21b91c4f1adc6094))
* **frontend:** wrap analysis in pre-wrap span to avoid double render in details ([ee6ce5d](https://github.com/asepharyana/GMW/commit/ee6ce5d8a95bd61ccba155a8c457338264423934))
* **gateway:** align stuck-recovery threshold with batch timeout (300s→120s) ([045cdf1](https://github.com/asepharyana/GMW/commit/045cdf1f753269fef7acd9542907898344b0b589))
* **gateway:** await audio stream line before demux resolve — audio RTP was dropped by metadata race ([196cb1d](https://github.com/asepharyana/GMW/commit/196cb1d3af6329b05d02de2e86f529af9c86507f))
* **gateway:** bump 0011 voice_transcription journal when above applied max ([ada7a76](https://github.com/asepharyana/GMW/commit/ada7a768f8f7758943874a521fa06665ff87179b))
* **gateway:** correct @/ alias import style (no .js) in archiveEmbedder ([5a70a68](https://github.com/asepharyana/GMW/commit/5a70a685b4e29166e06718326b15e06e5d50e7b4))
* **gateway:** crash safety on screen-share input timeout + proper error serialization ([c5898f7](https://github.com/asepharyana/GMW/commit/c5898f7cf05e6ebbe063c4e88de121600643d308))
* **gateway:** deliver audio + per-IDR SPS/PPS in GoLive screen share ([f1aa08c](https://github.com/asepharyana/GMW/commit/f1aa08cdf65cbbc374f3a871e121a4df3874fae2))
* **gateway:** destroy AI worker pools on graceful shutdown ([deed7bd](https://github.com/asepharyana/GMW/commit/deed7bdfb0a1b30697c7e6372e0c937826033ff6))
* **gateway:** detect camera-only video (selfVideo) for stream watch ([1367a22](https://github.com/asepharyana/GMW/commit/1367a2257f0ade3c762c924623d071ee9f4ab453))
* **gateway:** enable stream for all LLM calls — router always streams SSE ([0ef2b71](https://github.com/asepharyana/GMW/commit/0ef2b715c46c7ee0e2a49d66d0ef1ec2089e5a34))
* **gateway:** EPIPE crash on media stop — stream error handlers + no shutdown on transient stream errors ([10d7ecd](https://github.com/asepharyana/GMW/commit/10d7ecd405ffd168daacee059a4d6c6edbd913f6))
* **gateway:** establish selfbot voice connection eagerly so video (camera/screen-share) capture works ([6aeebe7](https://github.com/asepharyana/GMW/commit/6aeebe78267f5126b0275d33ecd2018ab2b08289))
* **gateway:** fail-fast + retry on screen share merge failure (black tile zombie) ([67ab289](https://github.com/asepharyana/GMW/commit/67ab289caa3b6c82a7ebf4d248bc630f2b455497))
* **gateway:** flagged high/critical severity always eligible for auto-delete ([c888f23](https://github.com/asepharyana/GMW/commit/c888f2390129b0d9023fc82e15d9f50e4da4de4c))
* **gateway:** hash full image data URL for cache key to prevent collision ([9f7ce7d](https://github.com/asepharyana/GMW/commit/9f7ce7dbd570270de387e70f965d91aeeef69353))
* **gateway:** image vision analysis + media cache lock failures ([9c83ec8](https://github.com/asepharyana/GMW/commit/9c83ec86cc822717f4bf424017945ea3fd3a4546))
* **gateway:** local infra defaults + qdrant collection retry-on-failure ([4c38d53](https://github.com/asepharyana/GMW/commit/4c38d53972459a253422e2a85e1d27ca83215a12))
* **gateway:** make moderation score optional — LLM omits it in media batches ([e6aa9af](https://github.com/asepharyana/GMW/commit/e6aa9af283a281deaf1d65fa179b37f11901c191))
* **gateway:** make vision moderation actually see images, and fix the state drift around it ([604a59b](https://github.com/asepharyana/GMW/commit/604a59b236836502870726418e4a2b347eba5196)), closes [hi#attempt](https://github.com/hi/issues/attempt)
* **gateway:** make voice transcription model configurable + router-compatible ([c704fbf](https://github.com/asepharyana/GMW/commit/c704fbf7a585a04dfe0c090d4f89f22404f33d6e))
* **gateway:** mediaAnalysis ffprobe path, fallback error-log, generic closer sanitize ([dfe689b](https://github.com/asepharyana/GMW/commit/dfe689bdec93292160a4204ded5fdc8dc2112f30))
* **gateway:** music/screen playback heads — read yt-dlp headers from stderr, drop no-simulate ([aa440ed](https://github.com/asepharyana/GMW/commit/aa440eda69c533fd3a2b7a8f138897255d97228e))
* **gateway:** output NUT (not raw h264) so Demuxer re-splits video+audio correctly ([354e378](https://github.com/asepharyana/GMW/commit/354e378e7478ebc1851ddcb76c421a5a9c905c1c))
* **gateway:** output raw H264+Opus (not NUT) so Demuxer parses NAL keyframes correctly ([392bc35](https://github.com/asepharyana/GMW/commit/392bc35a0d34cd35bf48468b115c2bb613ba28eb))
* **gateway:** publish each verdict exactly once ([6a0aba0](https://github.com/asepharyana/GMW/commit/6a0aba07e8728555b2d2be957216f302644f264e))
* **gateway:** re-assert server-undeafen+unmute before every video watch ([2b6a1ec](https://github.com/asepharyana/GMW/commit/2b6a1eca192fc1f3dc4e1ffb48683258475a14b4))
* **gateway:** repair Ogg page CRCs + deliver recordings as MP3 ([6ce7844](https://github.com/asepharyana/GMW/commit/6ce784471ecd3469eafc70bcc24077f021aa71a8))
* **gateway:** replicate dual-layer DAVE+LTS decrypt for watch video RTP ([77c8454](https://github.com/asepharyana/GMW/commit/77c8454bb2d6ca36381a8b9c9e3bbbbc2fdeddc1))
* **gateway:** resolve DAVE session from net.state.dave, not connectionData ([f1a7b0c](https://github.com/asepharyana/GMW/commit/f1a7b0c2a15dfb1cc11460f319e8e0d24a0e1d29))
* **gateway:** separate text and media lanes in AI analysis queue ([#86](https://github.com/asepharyana/GMW/issues/86)) ([e34dcd6](https://github.com/asepharyana/GMW/commit/e34dcd6bc6c18b258e5d00790d84c993e8db6770))
* **gateway:** skip bot-only channel 1318544753821880362 from capture ([36363fa](https://github.com/asepharyana/GMW/commit/36363fa3db108ed35a0824541037b8a1798540db))
* **gateway:** stop Qdrant upsert aborts (semantic cache was being skipped) ([2d7c7f2](https://github.com/asepharyana/GMW/commit/2d7c7f2c357440a5174974e83019ad088a0e2c49))
* **gateway:** stream screen-share input from yt-dlp stdout — no more raw-URL 403 ([88b1322](https://github.com/asepharyana/GMW/commit/88b13225cd99b9cb81feab51d18691d1527d7c95))
* **gateway:** surface failed URL fetches to moderation LLM ([5fc0e8b](https://github.com/asepharyana/GMW/commit/5fc0e8b3cb6b170633368be17824cc5ded63ca5a))
* **gateway:** swap stateChange arg order so Ready actually attaches UDP ([4405647](https://github.com/asepharyana/GMW/commit/4405647b33ed2c9ddfd85b48877e077562480de6))
* **gateway:** un-claim budget-overflow messages stuck in processing ([80daa9f](https://github.com/asepharyana/GMW/commit/80daa9f04506d225c574e11c9f15423dbfa73016))
* **gateway:** use guild voice sessionId for watch RTC identify ([374fd5a](https://github.com/asepharyana/GMW/commit/374fd5a9c2c0d0ddd73fb3cfc3fbbc2a85901327))
* **gateway:** use rtc_server_id-1 as watch DAVE MLS channelId (WrongGroupId) ([75050bc](https://github.com/asepharyana/GMW/commit/75050bc088678a8c424bd67ac98ef5180c8dfaa7))
* **gateway:** voice module critical bugs ([29d4cb8](https://github.com/asepharyana/GMW/commit/29d4cb87b63e16a2006650575cf042973dd8e237))
* **gateway:** voice speaking handler, metadata cache, transmitter backpressure ([3965ea7](https://github.com/asepharyana/GMW/commit/3965ea79bceeb1708751fef8039f3689807c018c))
* **goLive:** add -re throttle at encoder for screen-share pipe input ([89f1097](https://github.com/asepharyana/GMW/commit/89f1097729659c3af5fdc8544bde87a57c9cfe4e))
* **goLive:** backpressure-throttle screen-share pipeline to 1x (video freezes while audio plays) ([60faaa9](https://github.com/asepharyana/GMW/commit/60faaa93046ea2a01cd72d1ab99e4f901e5c3bca))
* **goLive:** black screen root cause — h264 muxer can't carry audio; disable self_video camera ([407e003](https://github.com/asepharyana/GMW/commit/407e0033993a7ecd75adcccaccb78e39d84c97a3))
* **goLive:** demux access-unit grouping + correct RTP timestamps (black tile) ([42a503c](https://github.com/asepharyana/GMW/commit/42a503c2068a6dcc0a686f9f6a2f1ab0c06e9019))
* **goLive:** deterministic token-bucket video pacing at demuxer (replace unreliable -re) ([add31d3](https://github.com/asepharyana/GMW/commit/add31d356169597ed88fe1815b10826f56f6f673)), closes [#24600](https://github.com/asepharyana/GMW/issues/24600)
* **goLive:** download screen-share media to file before play (not live pipe) ([f156fc0](https://github.com/asepharyana/GMW/commit/f156fc0c9e47d87d0d6f9952c831ac67d75dd5ec))
* **goLive:** encode H264 baseline to match SDP profile-level-id (black tile) ([ef9e243](https://github.com/asepharyana/GMW/commit/ef9e24360950fec3d663d5c91aafdcd0550e3af8)), closes [Hi#profile](https://github.com/Hi/issues/profile)
* **goLive:** gateway crash on screenshare stop — unhandledRejection during teardown ([652974e](https://github.com/asepharyana/GMW/commit/652974e23a6c1ae42efaa0fefb3a9ceef86047f7))
* **goLive:** instrument voice/stream handshake + createStream timeout (12s) ([ff554fc](https://github.com/asepharyana/GMW/commit/ff554fcff2b8c2256be2d9d07bde420cbd88e6f1))
* **goLive:** keep IDR in own slot so decoder always has a reference (was blank) ([7c376ea](https://github.com/asepharyana/GMW/commit/7c376ea66a297eda0bd9647a2dd364c2c4dfa636))
* **goLive:** kill 4.3s backlog — HWM2 pipes + wire A/V sync (dank-faithful) ([11f2ad5](https://github.com/asepharyana/GMW/commit/11f2ad5f23360f811ceddd9e34e6d17afffc9012))
* **goLive:** pace demuxer with -re + bounded frame-drop (was: audio patah, 8s lag) ([6e7c490](https://github.com/asepharyana/GMW/commit/6e7c4901c96d68d1538411e2931ea84088762c90))
* **goLive:** remove syncStream — synthetic PTS timebases make A/V sync deadlock ([5816e94](https://github.com/asepharyana/GMW/commit/5816e94a635bc0b37fc3b975a5194d8e50388e0c))
* **goLive:** retry VIDEO(op12)/SPEAKING(op5) opcodes until ws OPEN — broken shared screen video ([3d57e9c](https://github.com/asepharyana/GMW/commit/3d57e9c10243a6bbc03baa18586ccb851388ea0b))
* **goLive:** retry VIDEO(op12)/SPEAKING(op5) opcodes until ws OPEN — broken shared-screen video ([5505983](https://github.com/asepharyana/GMW/commit/5505983dbdecfc822614eaca16600b2ba6324b06))
* **goLive:** stream demux directly instead of spool-to-file (empty screen share) ([91c7a67](https://github.com/asepharyana/GMW/commit/91c7a67d2fc1f6439cad332b80b11de188dcdfde))
* **goLive:** STREAM_CREATE handshake — self_video voice state + retry + send instrumentation ([8615383](https://github.com/asepharyana/GMW/commit/861538382974b645305e1354516eaa586f456791)), closes [217/#219](https://github.com/asepharyana/GMW/issues/219)
* **goLive:** tail-drop emitter clock — always show the freshest frame, never lag ([8ee32b8](https://github.com/asepharyana/GMW/commit/8ee32b8df86756a4a56c17ef1fa48255eccf0ef5))
* **goLive:** token-bucket pacing + pin biome rules so CI passes ([df24c75](https://github.com/asepharyana/GMW/commit/df24c756a0ac5a6e55dafb9eb6ca480cc6ec7bad))
* guard media controller playback transitions ([b00def2](https://github.com/asepharyana/GMW/commit/b00def2d4d51689950e1526e5d689cf72b9e0572))
* guard music playback process lifecycle ([1e0a00d](https://github.com/asepharyana/GMW/commit/1e0a00d82d67b96944f807ce7b06fd045d977fba))
* handle message_id with extra wrapping quotes and request strict JSON output without reasoning ([520da01](https://github.com/asepharyana/GMW/commit/520da01be7ce09df263c8cbe74684f152c3d7c19))
* handle streaming JSON response from AI LLM API ([d5977c8](https://github.com/asepharyana/GMW/commit/d5977c884557555f4cf37bd33aed816d6924c476))
* harden analysis queue scheduling ([243a18e](https://github.com/asepharyana/GMW/commit/243a18ecadaedc7c17d336e9f66a553d42ecfe90))
* harden dashboard message state ([a812182](https://github.com/asepharyana/GMW/commit/a8121822181f041ed2638e7763f2ecca185d9d8f))
* harden llm moderation parsing ([65ab5ec](https://github.com/asepharyana/GMW/commit/65ab5ecb32b98e834a1323506f539efe2773c8b6))
* harden media source resolution ([acb43b6](https://github.com/asepharyana/GMW/commit/acb43b6dace06cf9adbaca3b5812abb5d6f74a9a))
* harden moderation broadcaster ([8ab7aaa](https://github.com/asepharyana/GMW/commit/8ab7aaa32ddd289c80c904bd4eb99103f44e4fd2))
* hentai reference detection + severity high auto-delete ([641fb47](https://github.com/asepharyana/GMW/commit/641fb47d1020de84055631bde5e106e000874488))
* implement proper audio timing for listen with per-user timelines ([94dc460](https://github.com/asepharyana/GMW/commit/94dc460fc7ef657b875fd1858ccf78abd43da786))
* implement smart docker compose vs legacy docker-compose command fallback for VPS ([079c6c3](https://github.com/asepharyana/GMW/commit/079c6c339981b602cab2f4b822ae14bbd126cfa1))
* import dashboard event type from websocket client ([cb2cfc7](https://github.com/asepharyana/GMW/commit/cb2cfc76f23214272799cf919501094b259391c1))
* improve readability of download URL handling in RecordingsPage ([726ea8f](https://github.com/asepharyana/GMW/commit/726ea8fca50dc8b1be70de3db47f8e83ce59b6d8))
* increase max active requests and adjust debounce timing for conversation analysis ([69ba7b4](https://github.com/asepharyana/GMW/commit/69ba7b497f148688408ce39a9e6c63eef68c0cdc))
* increase max length for user profile summary and sanitize function ([eca0a37](https://github.com/asepharyana/GMW/commit/eca0a378f9d6515076f599a8ceff5d40087344ed))
* **infra:** add ffmpeg + yt-dlp to gmw-discord-gateway runtime ([9d60f00](https://github.com/asepharyana/GMW/commit/9d60f009341b4a3850a3badad5207ad78988ad49))
* **infra:** bind nginx to loopback so Caddy is the only public door ([8cc0b2b](https://github.com/asepharyana/GMW/commit/8cc0b2b359f29d48f5366cfca4a915f17b4f669a))
* **infra:** build native voice deps (opus, datachannel) in Nix closure ([493bca5](https://github.com/asepharyana/GMW/commit/493bca590ddb8ef9f2269b55d0c1cd7676247098))
* **infra:** bypass Cloudflare Rocket Loader — breaks ES module scripts ([112b865](https://github.com/asepharyana/GMW/commit/112b865a5bb8d2af3dd718a533ef41ece3b9c46f))
* **infra:** nginx upstream DNS staleness — 502 after backend restart ([c5a9371](https://github.com/asepharyana/GMW/commit/c5a9371e714d7a2641b46d29971b41c5432d5725))
* **infra:** use ^~ prefix location for /api and /ws to match without trailing slash ([cbe6380](https://github.com/asepharyana/GMW/commit/cbe63809ddf678bee31fdfbaf0f9de9962287175))
* initialize release variable to prevent potential errors in start/stop methods ([12b23b4](https://github.com/asepharyana/GMW/commit/12b23b463203567d720fed4f78de4ecc0c8ed999))
* install coreutils for sed in NixOS container ([47bfbb2](https://github.com/asepharyana/GMW/commit/47bfbb278a281578e4dff04ff87e465090b0af34))
* install gnused and coreutils-full for native module scripts ([23840e3](https://github.com/asepharyana/GMW/commit/23840e33a3f1a10b4a89d146ca358a4822444fed))
* install nix packages sequentially with pinned nixpkgs commit ([20ff930](https://github.com/asepharyana/GMW/commit/20ff930bb3cff48d05ded9144d3bf7ef20cfe2ad))
* isolate frontend typescript config ([298048a](https://github.com/asepharyana/GMW/commit/298048aaafa0e9ef47dc5ea7d324ef624fb49913))
* **leptos:** compile errors in Phase 3 message components - WIP ([63ddc1e](https://github.com/asepharyana/GMW/commit/63ddc1e1128371b415a44805ab70045c3b06b144))
* **leptos:** correct shared-types timestamps to match JSON wire format ([f67bc51](https://github.com/asepharyana/GMW/commit/f67bc5125bdb8d5adb50ee2945ce282451fd8b80))
* **leptos:** resolve Phase 3 compilation errors ([3de7f8d](https://github.com/asepharyana/GMW/commit/3de7f8d823c139f9c4745e5a4e2b846489dc6169))
* **leptos:** wire format corrections from whole-branch review ([1b970a4](https://github.com/asepharyana/GMW/commit/1b970a4c515b22409c98aa34393abdf04b2ba247))
* **lint:** match every build output dir, not just apps/backend/dist ([d94f8cc](https://github.com/asepharyana/GMW/commit/d94f8ccb9d8815c903a99be94c6ea892c41b839d))
* make all recursive local relative imports explicit with .ts extensions to resolve ESM worker thread module failures ([7a2b842](https://github.com/asepharyana/GMW/commit/7a2b8420d1e5a69c35e1214dfb28a1cf12044f12))
* make deploy resilient with || true instead of && chains ([4c9786c](https://github.com/asepharyana/GMW/commit/4c9786c988faea33fe7d7c0234919bfd27ba98fa))
* make deploy-direct.sh idempotent and CI-proof ([23061b9](https://github.com/asepharyana/GMW/commit/23061b9ec4446602a449c5d45497644d232baa67))
* make gateway migrations idempotent + self-heal drizzle history ([631b5e1](https://github.com/asepharyana/GMW/commit/631b5e1027dc4c13fdfc9924478eb8c369954b55))
* make moderation index migration portable ([da5e191](https://github.com/asepharyana/GMW/commit/da5e191b0ff72525dbd6fa52d4bd816054a15f47))
* mark discord.js-selfbot-v13 subproject as dirty ([bd03fe1](https://github.com/asepharyana/GMW/commit/bd03fe1817ffbab2645a5487545480c454b49792))
* **mascot-chat:** reposition tooltip to fixed bottom-left and show when sidebar collapsed ([6a8a84f](https://github.com/asepharyana/GMW/commit/6a8a84fd84f2ee65ca3413b5b0ab2659915c8565))
* match listen logic exactly from aa85dd9 ([bac42b1](https://github.com/asepharyana/GMW/commit/bac42b1d5332f99c5dfb589d82f02a9ae5c05aed))
* **materi:** align tags column type to jsonb (schema ↔ migration mismatch) ([f1d90b6](https://github.com/asepharyana/GMW/commit/f1d90b60975ef59ba296f19c8252f162d2f4e829))
* **materi:** type-cast tags as string[] to satisfy tsc (CI gate) ([f750f39](https://github.com/asepharyana/GMW/commit/f750f39b50506f1510832126e625ce65305fd49b))
* **media:** normalize activeMode in backend MediaState (FE relies on it) ([ce5db6a](https://github.com/asepharyana/GMW/commit/ce5db6aa3cf5dcf09981aea527cd6e98cd511ebc))
* **media:** publish status when a track ends naturally ([dbcf9d6](https://github.com/asepharyana/GMW/commit/dbcf9d68f2514d68714ef46c34ef1b966e8f844e))
* **media:** yt-dlp format fallback chain untuk direct-file URL ([4ffc99b](https://github.com/asepharyana/GMW/commit/4ffc99b3fe9017f7695e0523cf79665739c52aaf))
* merge deploy step into build-and-push job to avoid runner mismatch ([5d1842b](https://github.com/asepharyana/GMW/commit/5d1842b7e5cd7bb788c63c8950668d9aa13f5f6d))
* message detail shows only its own images, not everyone's ([8e7ba67](https://github.com/asepharyana/GMW/commit/8e7ba6724896efd0de4bba274477bbb1ab40a60a))
* **message-capture:** remove bot message filtering from capture logic ([1c4f28c](https://github.com/asepharyana/GMW/commit/1c4f28c5f2ff7386bdd27b9945298bb268a3595d))
* messages with text+media also go into text batch immediately ([ad84d0a](https://github.com/asepharyana/GMW/commit/ad84d0a1bbe09c2ed7e2732fb962ea03b9c94637))
* **messages:** coerce BigInt columns so the enforcement log renders ([b4d3a78](https://github.com/asepharyana/GMW/commit/b4d3a7894638ba1c1fff7f03b508943a5796629b))
* **messages:** coerce the two BigInt columns the guard had missed ([f394e58](https://github.com/asepharyana/GMW/commit/f394e5833621cb444fae1694560dc36724c48509))
* **messages:** cursor pages silently dropped a row at every boundary ([1c15da0](https://github.com/asepharyana/GMW/commit/1c15da0cc75c0360969ff408549bf9268b58bad8))
* **messages:** Discord-style order (oldest top, newest bottom) ([e3dd6a3](https://github.com/asepharyana/GMW/commit/e3dd6a3427df7b2b4d94864e8e382d3d0b581b43))
* **messages:** hide fallback attachment text when media is already displayed visually ([2a2003e](https://github.com/asepharyana/GMW/commit/2a2003e638d1e2de8c3c4b4707dd4fb36c724954))
* **messages:** merge partial WS updates + display edited content ([3f199aa](https://github.com/asepharyana/GMW/commit/3f199aa70d36245b4624d6fce59b87afa43f29ea))
* **migrate:** make the reconciler sentinel test every migration's objects ([a7d2a0e](https://github.com/asepharyana/GMW/commit/a7d2a0e92a21fe6db066ee2f9e7a021e34a581ad))
* **migrate:** stop the reconciler from stamping 0020 applied without running it ([201f916](https://github.com/asepharyana/GMW/commit/201f916c1a86a07a236878f22eae1268954bface))
* **migrate:** stop the reconciler stamping data-only migrations as applied ([a4730a5](https://github.com/asepharyana/GMW/commit/a4730a5fea5c01960357d9e2fb9aecf3aa406404))
* **migration:** backfill verdicts for the 48,290 messages left unjudged ([c4f8e31](https://github.com/asepharyana/GMW/commit/c4f8e31ea9734979637630442b76aa7de89a5fe1))
* **migration:** make all DDL idempotent with IF NOT EXISTS ([33b787d](https://github.com/asepharyana/GMW/commit/33b787dbd67be16fab96e54950c8ba852c17082e))
* **moderation:** audit fixes — media/vision timeout 120s, Qdrant retry w/ backoff, JSON repair in LLM caller ([f85af39](https://github.com/asepharyana/GMW/commit/f85af3952a5c9f2c9f886ce0ee6964e05b5ec31c))
* **moderation:** count vision waves in the lease, and stop denying unasked words ([d4b0b42](https://github.com/asepharyana/GMW/commit/d4b0b425634e50bf7230e2720438e0c721ba3e95))
* **moderation:** enforcement safety net — username-only offense never auto-deleted ([85204ca](https://github.com/asepharyana/GMW/commit/85204ca6f03cf4093afd5b9ab8d29a8b149f6a87))
* **moderation:** fix image attachment pipeline causing PIL BadRequestError on NVIDIA inference ([d0e9067](https://github.com/asepharyana/GMW/commit/d0e906763eb79de8c637079f80d87cbdfd4f838a))
* **moderation:** flag sexual terms without context, and report when another moderator already removed a message ([0d2ba8c](https://github.com/asepharyana/GMW/commit/0d2ba8c130ec647cbf8072ffd1663a830596027b))
* **moderation:** immediately abort retries on 429 Too Many Requests ([c6af313](https://github.com/asepharyana/GMW/commit/c6af313c334015e21abcd71aeeb88690f0cf993e))
* **moderation:** improve error handling for malformed JSON responses and ensure proper response headers ([f851ea0](https://github.com/asepharyana/GMW/commit/f851ea0fa9b2e41d05c396dc7bfead8231455dc2))
* **moderation:** interleave images with owning messages, Indonesian-first prompt ([4ec9b50](https://github.com/asepharyana/GMW/commit/4ec9b50f33316a33a5699271c72042aa44d837c5))
* **moderation:** make analyses describe the message instead of judging it ([c7c0d8e](https://github.com/asepharyana/GMW/commit/c7c0d8ebd3a7806111235be73f2fe17fe1cb063e))
* **moderation:** never judge or delete a message we could not read ([dde1cba](https://github.com/asepharyana/GMW/commit/dde1cbabf222e713b8463eef10d516231f53efd1))
* **moderation:** patch 3 additional aiAnalyzer vulnerabilities ([9976e66](https://github.com/asepharyana/GMW/commit/9976e66ca5765ccabd71af3e4d9f65bac1ec93ef)), closes [#new](https://github.com/asepharyana/GMW/issues/new) [#10](https://github.com/asepharyana/GMW/issues/10) [#9](https://github.com/asepharyana/GMW/issues/9) [#8](https://github.com/asepharyana/GMW/issues/8)
* **moderation:** patch 6 aiAnalyzer audit vulnerabilities ([61045aa](https://github.com/asepharyana/GMW/commit/61045aabc86ca059b8a9f9a13b66b2cce9bf9aee)), closes [#5](https://github.com/asepharyana/GMW/issues/5) [#1](https://github.com/asepharyana/GMW/issues/1) [#3](https://github.com/asepharyana/GMW/issues/3) [#4](https://github.com/asepharyana/GMW/issues/4) [#6](https://github.com/asepharyana/GMW/issues/6) [#7](https://github.com/asepharyana/GMW/issues/7)
* **moderation:** prevent username-only violations from triggering content-level zero tolerance ([68fbaa6](https://github.com/asepharyana/GMW/commit/68fbaa631a5529ffd4e416f948b9bad56d88fdbe)), closes [#9](https://github.com/asepharyana/GMW/issues/9) [#11](https://github.com/asepharyana/GMW/issues/11) [#11b](https://github.com/asepharyana/GMW/issues/11b)
* **moderation:** remove manual badword list and fix deferral regex false positives ([13efb57](https://github.com/asepharyana/GMW/commit/13efb576d6fb634b4fb40a8085fabb02aa9b26af))
* **moderation:** remove manual reanalyze triggers — auto-recovery only ([2f51f94](https://github.com/asepharyana/GMW/commit/2f51f9461094bc2a97875b53540a507b333a206b))
* **moderation:** remove unsupported chat_template_kwargs and reasoning_budget ([80f1069](https://github.com/asepharyana/GMW/commit/80f1069e2fdf5ad93bf816cf677fa5f7c96cff0a))
* **moderation:** revert API failures to pending instead of sticking in error state ([367d869](https://github.com/asepharyana/GMW/commit/367d8696c8a157a751dfb1a44c4ae87235e71cbc))
* **moderation:** text batch timeout 45s→75s — router text model regularly exceeds 45s ([db4e84f](https://github.com/asepharyana/GMW/commit/db4e84f05774926060c2017f4e80cfe6d0d849a5))
* **moderation:** treat age_restricted skipped messages as clean instead of error ([a965fb1](https://github.com/asepharyana/GMW/commit/a965fb1e08088c7b745cda38dc3143d99268d623))
* **moderation:** update Traefik router rule to use correct host ([82e77d9](https://github.com/asepharyana/GMW/commit/82e77d9f1227c34fbe6c8a4e56d5afa832a18b6d))
* **moderation:** update Traefik router rule to use correct host ([130f13e](https://github.com/asepharyana/GMW/commit/130f13e8a7286159ed04748187555cf650aa681e))
* **moderation:** update Traefik router rule to use correct hosts ([f624eea](https://github.com/asepharyana/GMW/commit/f624eea94b2ef4bf5d7c76200fec7be6e78297d4))
* **moon:** diff against main, not a master branch this repo never had ([5653805](https://github.com/asepharyana/GMW/commit/5653805a1cce8e85bbf55c0294c715481ea584e3))
* **moon:** load the toolchain config moon 2.x actually reads ([307e6e4](https://github.com/asepharyana/GMW/commit/307e6e4e539efa55cd907d1ca43943e23ba0d37a))
* **moon:** make the task graph actually executable under moon 2.x ([c1e81fe](https://github.com/asepharyana/GMW/commit/c1e81fe8b4224bb1fa274942694e58d1d6dc894d))
* nginx listen on 0.0.0.0:8080 for Docker Traefik access ([24aa2bc](https://github.com/asepharyana/GMW/commit/24aa2bca3091f93137ee65fffbfd6cf8427665f9))
* nix wrappers, path aliases, env config for systemd deployment ([05eb490](https://github.com/asepharyana/GMW/commit/05eb4902146adb7957039a07554ce06c4b35361d))
* **nix:** filter build artifacts from frontend source ([831254b](https://github.com/asepharyana/GMW/commit/831254bb71579b67c80758076a862775049f2e22))
* **nix:** restrict flake to x86_64-linux (nixpkgs 26.11 dropped darwin) ([308be9f](https://github.com/asepharyana/GMW/commit/308be9f05ade938a64e5460602c54ff888e5a446))
* organize imports and apply linting fixes ([d1282f2](https://github.com/asepharyana/GMW/commit/d1282f2f5701164fe73a930a36c268f8d1e79147))
* pake VPS_SSH_KEY (bukan KEY_VALUE) — cocok sama secrets GMW ([e2f4f65](https://github.com/asepharyana/GMW/commit/e2f4f65e5df9463b1b52c5093083326b4f75647c))
* parallelize text + media LLM analysis instead of sequential ([e828624](https://github.com/asepharyana/GMW/commit/e8286247d640cbd828c6f81f47a45eb8d789582c))
* pass parent process.execArgv to Worker to support TSX/ESM loader in worker threads ([5d67ecf](https://github.com/asepharyana/GMW/commit/5d67ecfd2412f38a6649d1bcf44ad5aab23d5c16))
* pin nixpkgs to specific commit for reproducible Docker builds ([8883f2b](https://github.com/asepharyana/GMW/commit/8883f2bf3a01f9944cbe23aa614f9918dd4d721a))
* point nix flake at apps/ and drop dead Drizzle code from backend ([16f7bce](https://github.com/asepharyana/GMW/commit/16f7bceab5a23985323536a833ffada041b92cb9))
* preserve failed media queue item ([2194d4a](https://github.com/asepharyana/GMW/commit/2194d4a8b6654562ac15939d98fc46fc5233458f))
* preserve structured logger metadata ([f8ba4b4](https://github.com/asepharyana/GMW/commit/f8ba4b41e97db3eb771a66db172fb743746d377e))
* preserve ui state broadcasts in routes ([d8aeefb](https://github.com/asepharyana/GMW/commit/d8aeefb739d0c8f93979c31e44db1cf4b94e6a19))
* preserve ui state broadcasts in routes ([08cd515](https://github.com/asepharyana/GMW/commit/08cd515d8a2dfeadc67a66267132928bb47279b6))
* prevent false positive moderation on physics/tech discussions ([37787cc](https://github.com/asepharyana/GMW/commit/37787cc4f0ede1f424b494cd1261feb2be350435))
* prevent opening undefined download URLs in RecordingsPage ([779fb6b](https://github.com/asepharyana/GMW/commit/779fb6b338bc05997c4ac5bd5a078ddedab006d7))
* prompt dua mode — gambar+teks vs gambar saja ([a69de85](https://github.com/asepharyana/GMW/commit/a69de85564f624e8d6dc3ea79f39630dc0555402))
* **prompt:** a claimed meaning must match the dictionary, and memory cannot authorise a delete ([4f81010](https://github.com/asepharyana/GMW/commit/4f8101085eb9a45fd68a0b01dc304d49b26e2a25))
* **prompt:** forbid inventing a sense for a word the dictionary answered ([3ecf72c](https://github.com/asepharyana/GMW/commit/3ecf72cd2443b19080cc377b057faa286db2950b))
* **prompt:** state dictionary absences instead of letting the model fill them ([857b00b](https://github.com/asepharyana/GMW/commit/857b00bd3ddd4029bfb4db6bb0d9befdf5bc86a1))
* **proxy:** relative redirects so Traefik doesn't leak :8080 ([2addfb6](https://github.com/asepharyana/GMW/commit/2addfb64920cf9b3fe27e3ddee8d702ded587444))
* **proxy:** route /trpc to backend so browser oRPC WebSocket opens ([1d809b2](https://github.com/asepharyana/GMW/commit/1d809b2c951f2692f0b25e013704229eebcad199))
* reanalyze edited messages ([44368e6](https://github.com/asepharyana/GMW/commit/44368e646fddd2f1a72225dc700185c6d278960d))
* recordings endpoint 500 — broken SQL parameter binding ([3a282d8](https://github.com/asepharyana/GMW/commit/3a282d8467bffab59da12af26b11fbd474ba95aa))
* recordings endpoint 500 — column 'transcription' doesn't exist ([a3c99a0](https://github.com/asepharyana/GMW/commit/a3c99a08c30ad7a2134782b8eb5bac64d24892f6))
* **recordings:** stop faking duration from file size + render edited content in search ([25f6609](https://github.com/asepharyana/GMW/commit/25f6609a9f9ea1f14ab1c746ec717383cd826658))
* recursively exclude nested node_modules and .git in vendor workspace package from scp ([437a973](https://github.com/asepharyana/GMW/commit/437a9735fe6823ea0896972397f999ce3259f042))
* refactor constructor parameter properties in errors.ts to prevent strip-only mode type stripping errors ([059d569](https://github.com/asepharyana/GMW/commit/059d569566c1aace3387b4a52914e928a6492906))
* register new github public remote for selfbot submodule and update workflow to checkout recursively ([b789655](https://github.com/asepharyana/GMW/commit/b789655ce95d227376c449ea532cbdbf86fc5af5))
* reintegrate runtime-data reset into the deploy pipeline ([bced908](https://github.com/asepharyana/GMW/commit/bced90836536d3f257d3adee47b32b30cba97487))
* remove --wait flag from docker compose up ([823b342](https://github.com/asepharyana/GMW/commit/823b342c2c21963f13cafdb7ca3ac93a299850b4))
* remove connect timeout from ffmpeg arguments in music player and tests ([a037d17](https://github.com/asepharyana/GMW/commit/a037d17f53bd04891d21f402a2f8c69ea76765d0))
* remove dead OpenAI client instance and fix ChatCompletion type imports ([363676b](https://github.com/asepharyana/GMW/commit/363676b608da8fad80b599dd8e78968d30f8f799))
* remove duplicate media dashboard handlers ([76470a5](https://github.com/asepharyana/GMW/commit/76470a51293466e1e69f8392c9eeef5de9f5d7ce))
* remove explicit cacert install to resolve version conflict ([86853bb](https://github.com/asepharyana/GMW/commit/86853bbd4eb546627ffc428019dd72460939ef1f))
* remove explicit git from nix profile install to resolve packinfo.pl conflict with git-minimal ([65d5306](https://github.com/asepharyana/GMW/commit/65d53067646c9061edf4f618679b11803834bf76))
* remove Picser upload, use Discord URLs directly ([eb27d36](https://github.com/asepharyana/GMW/commit/eb27d36cce3ffd85197834044b670f62be7552d2))
* remove read timeout from ffmpeg arguments in music player ([04ba772](https://github.com/asepharyana/GMW/commit/04ba772e6111ac7d8100fc3fbda4f836012dbc44))
* remove unused analysis import ([3fb1fcb](https://github.com/asepharyana/GMW/commit/3fb1fcb72cfa1dbdef51dfe546eeab46a687ef8f))
* remove unused dashboard type import ([0a7965e](https://github.com/asepharyana/GMW/commit/0a7965e1d4579d3446b143d510fe7d75da502461))
* remove unused GITHUB_TOKEN and REPO_URL from deployment workflow ([4687443](https://github.com/asepharyana/GMW/commit/4687443fd4e57ad88e7b2b5e7e588cdf425b8734))
* remove user history injection to prevent false positive moderation ([f849a87](https://github.com/asepharyana/GMW/commit/f849a87f2f73d991eb82818fd3ace278e9ff7d5d))
* render custom emoji as images and feed to AI vision pipeline ([5078b34](https://github.com/asepharyana/GMW/commit/5078b34ac243deaa6182ee1b44bf6d2a5383c3a7))
* render server nick per user in messages tab and analysis ([8049b70](https://github.com/asepharyana/GMW/commit/8049b7073823685283c53abc3eb0c28c6cf82beb))
* replace appleboy actions with native zero-dependency ssh + rsync for bulletproof deploys ([88a02f2](https://github.com/asepharyana/GMW/commit/88a02f2a66ae5835de4d2b944c27212274991dfb))
* replace global username if also offensive after nickname reset ([1590479](https://github.com/asepharyana/GMW/commit/1590479f5883f771f3c6d40a916cb74f3e4ea628))
* replace invalid \U escapes in ZALGO regex with RegExp constructor ([59dc277](https://github.com/asepharyana/GMW/commit/59dc27733ea6c298590bc7095dd1c716887eb758))
* report backlog sync errors in dashboard ([575302d](https://github.com/asepharyana/GMW/commit/575302db57a3f63b9ae142323687046561bf776d))
* resolve architecture disconnects and codebase weaknesses ([3a7b005](https://github.com/asepharyana/GMW/commit/3a7b005d95e185db443681daf92767546e79bcae))
* resolve architecture disconnects and codebase weaknesses ([3614d32](https://github.com/asepharyana/GMW/commit/3614d3270195e8d9d204c3dd5c6e80846d24e9a9))
* resolve architecture disconnects and codebase weaknesses ([f84b380](https://github.com/asepharyana/GMW/commit/f84b380f4ff9df3aadd9ec40e0d5a5296e2a123d))
* resolve frontend module resolution errors ([bd9e7d8](https://github.com/asepharyana/GMW/commit/bd9e7d8151be62c836a55c2865c6df18194d07ca))
* resolve gateway build failures - type cast + exclude archive/ ([540a71f](https://github.com/asepharyana/GMW/commit/540a71f983df56bdca31f99dae1739eb391a33b7))
* resolve message query test diagnostics ([13078e7](https://github.com/asepharyana/GMW/commit/13078e7c3c8586252120b2403a487e85095e2656))
* resolve silent voice playback on VPS and queue screenshare streams ([ff425e1](https://github.com/asepharyana/GMW/commit/ff425e1f4625e9ba23875b32178751e127a0cdf6))
* resolve silent voice playback on VPS and queue screenshare streams ([3ae7a4c](https://github.com/asepharyana/GMW/commit/3ae7a4c6ad62e34932d7e3b3c098381250443107))
* resolve UI state reset and backlog sync hang ([0a5cedf](https://github.com/asepharyana/GMW/commit/0a5cedfed1fdcedebbecbadf724cfdd7bfe56fa3))
* restore working transmit and listen logic from aa85dd9 ([ff83e34](https://github.com/asepharyana/GMW/commit/ff83e34b77bdde3655835d8a669b174dbab5d8b1))
* retry CI with ubuntu:22.04 executor ([66ac43b](https://github.com/asepharyana/GMW/commit/66ac43bed4d4b33455826621affb4406a4b8a156))
* rewrite Prisma specifiers before compile + real health check ([228a125](https://github.com/asepharyana/GMW/commit/228a12588c58316f5bdae8f77fe2e90369912e66))
* route API/WS calls to backend port 3001 in local dev ([b8f3588](https://github.com/asepharyana/GMW/commit/b8f358861ee5e2d6b58ccbdcdc9f566b58841f34))
* route API/WS to remote server even from localhost ([1eca1e8](https://github.com/asepharyana/GMW/commit/1eca1e819a70667a1aa397b4ed7e328519bce031))
* screen-share audio capture — hook VoiceReceiver.onUdpMessage to discover unregistered SSRCs ([20e9910](https://github.com/asepharyana/GMW/commit/20e991062cf5751ca199eb97e0a7f1dc61aca9d8))
* **sidebar:** hide mascot animation when sidebar is collapsed ([30b07e2](https://github.com/asepharyana/GMW/commit/30b07e2c63678893fa463c86132a6b5ad46538c3))
* **sidebar:** move mascot chatbot outside framer-motion nav to fix click interaction ([3a5e921](https://github.com/asepharyana/GMW/commit/3a5e9212d9823f2ccf54fabcceb2d21520a52260))
* simplify AudioData playback with direct copyTo approach ([3dbe310](https://github.com/asepharyana/GMW/commit/3dbe3105afc889b6eb13aa4070d8e8e2a6a4a5db))
* skip AI analysis for channel 1508059937031589949 ([bf9d018](https://github.com/asepharyana/GMW/commit/bf9d018f7a09455f3da714fa9e2d9064fc3a1cec))
* store username on moderation_actions for retention safety ([cccfd89](https://github.com/asepharyana/GMW/commit/cccfd8926660f981da595ca3cc5e4a882d5adb80))
* **streaming:** quote User-Agent header to prevent ffmpeg argument splitting ([9b49c05](https://github.com/asepharyana/GMW/commit/9b49c05f32c43dc12394dc4ea46bca350e5e4910))
* **streaming:** quote User-Agent header to prevent ffmpeg argument splitting ([f2b476e](https://github.com/asepharyana/GMW/commit/f2b476e1f0d98384f690632065995dc1ac15a1b5))
* switch GMW AI source from omniroute to 9router ([588e750](https://github.com/asepharyana/GMW/commit/588e750edefe84ac2de9db8e3615559a1d86ada1))
* switch GMW AI source from omniroute to 9router (model alias revert) ([91de43a](https://github.com/asepharyana/GMW/commit/91de43a6c687f7cfd4de82bd0e866fbb53839afe))
* switch GMW AI source from omniroute to 9router (model alias revert) ([f8fc08d](https://github.com/asepharyana/GMW/commit/f8fc08de418877f3ac0f26a7ee6a587ffec72c40))
* switch to node:22-slim, install deps from npm, remove vendor ([fa82593](https://github.com/asepharyana/GMW/commit/fa82593a38e4fc89bd15a4b4ec553420e45aa4c7))
* **test:** repair placeholder tests referencing deleted @bete/shared package ([2357421](https://github.com/asepharyana/GMW/commit/2357421841cc881d314cd67574677fdb3b54dfb8))
* **test:** the isolation guard never actually ran, and the table list was guessed ([1829daa](https://github.com/asepharyana/GMW/commit/1829daaa82bc186391160ce6811028695acf4c50))
* **text-cache:** add missing model_version column to migration + strict git detection ([682fb31](https://github.com/asepharyana/GMW/commit/682fb31debe32a32a36ed5029821f18ca6efd8a8))
* **text-cache:** apply model version migration on existing dbs ([e584a79](https://github.com/asepharyana/GMW/commit/e584a7941e24f325b05dea707c89e4d7d159dc9e))
* **trace:** journalctl needs -o cat or the formatter drops every line ([6849dcb](https://github.com/asepharyana/GMW/commit/6849dcb83e1863f54dc74360876ea6777b6ba068))
* trigger backlog sync when text channel is selected ([1c945b9](https://github.com/asepharyana/GMW/commit/1c945b9cac2582ee23ca4676b895e18083bd7d60))
* trigger clean CI run 97 ([1cb0131](https://github.com/asepharyana/GMW/commit/1cb0131e5fde854d7f30b8a263f1d2756e6f15d1))
* type llm moderation test fixtures ([54cd4e0](https://github.com/asepharyana/GMW/commit/54cd4e038664df8b745081375a4ca4cd62ad0974))
* **ui:** adjust mascot tooltip positioning and bubble pointer ([3c130bf](https://github.com/asepharyana/GMW/commit/3c130bf81342e9f249928a0103561a2a4d84d99b))
* **ui:** chat bubble max-w-xs broken by tailwind spacing override (4px not 320px) ([948e41c](https://github.com/asepharyana/GMW/commit/948e41cec65feeb408e820281faa9a8de61db12c))
* **ui:** chat bubble text wrapping — replace break-words with overflow-wrap:anywhere ([58de0df](https://github.com/asepharyana/GMW/commit/58de0df24bd226291e9db0cdcc8c42ce0f2bed5e))
* **ui:** fit select popup to content and wrap long items ([5d09482](https://github.com/asepharyana/GMW/commit/5d094829c473c264320fd8262b742cd34d558369))
* **ui:** theme popover/input tokens and open select below trigger ([abbd78f](https://github.com/asepharyana/GMW/commit/abbd78f42bc03afac511a981062acda83c41e29f))
* update Docker image tag to use commit SHA for versioning ([80957d1](https://github.com/asepharyana/GMW/commit/80957d1eb343a1b2b7ecea00342d8cd40afe1755))
* update drizzle config to read env vars directly for CLI compatibility ([b9d0a06](https://github.com/asepharyana/GMW/commit/b9d0a06d01faf8b7eb6af02ef723a4fd38f3372a))
* update image URLs to use httpbin.org for testing and add new test cases for attachment analysis ([a338d6b](https://github.com/asepharyana/GMW/commit/a338d6b7e27244f720a5041bd86855c6848eaa23))
* update lint script to include oxlint for enhanced linting ([1fbd211](https://github.com/asepharyana/GMW/commit/1fbd211d4dd6e777b62c8ad60d4c02bf53b07a3a))
* update permissions in deploy workflow and correct GITHUB_TOKEN reference ([0fe61e0](https://github.com/asepharyana/GMW/commit/0fe61e0634f155e581f1d96ea5c4972ac75dbd83))
* use AI for global username check instead of keyword list ([4991164](https://github.com/asepharyana/GMW/commit/4991164591bdd9de2bfe072a7bd4e248a6fa1aec))
* use bind mounts for hot-deploy so changes survive container restart ([0668862](https://github.com/asepharyana/GMW/commit/0668862db5a84af0327fd0a8212997f0f5fcbe9c))
* use Float32Array intermediate for AudioData.copyTo ([9066e5b](https://github.com/asepharyana/GMW/commit/9066e5b1f2346a762842c978bf219551cf1705f9))
* use Tone.js global object from CDN instead of ES module import ([65dc73e](https://github.com/asepharyana/GMW/commit/65dc73e90343f6a4a24a022fa11e88de45be31b2))
* **users:** drop dead user_reputations JOIN that broke Members page + audit ([d045388](https://github.com/asepharyana/GMW/commit/d0453881b8913b6e7d88c170c791152f20a0e54b))
* **vendor:** update discord-video-stream subproject commit reference ([419018a](https://github.com/asepharyana/GMW/commit/419018ab0c315157423e828f42920df5d66aaba1))
* **vendor:** update discord-video-stream subproject commit reference ([d0259dd](https://github.com/asepharyana/GMW/commit/d0259ddae02cb9df66580766ee33b51352848705))
* verify full CI run works ([43ae7f5](https://github.com/asepharyana/GMW/commit/43ae7f53d4492c6ade5352adcdbbcea5b0e856ea))
* **video:** detect pre-existing voice members after gateway restart ([cee33c0](https://github.com/asepharyana/GMW/commit/cee33c0d1f315f6fdd3fff0d4f7dac2e61c8ef4d))
* **video:** detect pre-existing voice users from GUILD_CREATE.voice_states ([ac32179](https://github.com/asepharyana/GMW/commit/ac32179bb10226204ee5311b3b899b82d449cd69))
* vision analysis retry + fallback jelas saat gagal ([7440037](https://github.com/asepharyana/GMW/commit/74400376a0e5c1da47d0aa699f29ad76d81d7cab))
* vision model hanya deskripsi, tidak memutuskan moderasi ([55ee8ad](https://github.com/asepharyana/GMW/commit/55ee8ade163d39f5156674e95db36c218ce0a1a0))
* **voice-recording:** stop missing start-of-burst audio & mid-burst splits ([e3016a8](https://github.com/asepharyana/GMW/commit/e3016a858ab2b027b9ff2d19df5eb0c0ee6516d2))
* **voice:** activity tab rendered a permanently empty chart ([ef4281c](https://github.com/asepharyana/GMW/commit/ef4281cd1f1de1391e2f1ac4e66e6d1685f64c36))
* **voice:** add HTTP API fallback for transmit commands ([52f2968](https://github.com/asepharyana/GMW/commit/52f2968d8f7d6c30c8b6fcd4223858bbaa67c581))
* **voice:** add OggDemuxer to transmitter for proper Opus streaming ([e8e95f6](https://github.com/asepharyana/GMW/commit/e8e95f635cb9678527558c92abb207f01392b8b4))
* **voice:** copy cookies to temp before yt-dlp + fall back to Invidious on cookie/permission errors ([c285a4c](https://github.com/asepharyana/GMW/commit/c285a4c813409cb202367e6e7239f8501b5a824e))
* **voice:** correct API URL path for voice command ([3252b32](https://github.com/asepharyana/GMW/commit/3252b323d3250e6eda40904279f41122d500a1c9))
* **voice:** correct Express route for voice command ([a4c2b93](https://github.com/asepharyana/GMW/commit/a4c2b9331480f6cfd3d9fb67a9eadcfa0b08a99a))
* **voice:** DAVE video decrypt fallback chain (VIDEO→AUDIO→passthrough) ([7c21629](https://github.com/asepharyana/GMW/commit/7c216294049e0159d91f4ef4f76499f494e5f070))
* **voice:** delay voice restore after screen share — avoid session teardown race ([d36c877](https://github.com/asepharyana/GMW/commit/d36c8777fe9287efc192d8e0a54c1f63dd287e25))
* **voice:** disable OGG CRC to avoid node-crc native build failure ([0e79ba0](https://github.com/asepharyana/GMW/commit/0e79ba0d50e4aec3a255d9e8328ddb6338b5aa85))
* **voice:** live connection state instead of static SSR snapshot ([a66db8d](https://github.com/asepharyana/GMW/commit/a66db8d70292aa4e746b069e35008d27c1d366ef))
* **voice:** media queue field mismatch, voice joinable filter, connect error toast ([a57eeb2](https://github.com/asepharyana/GMW/commit/a57eeb2e22c40d90b9c64a472da13876f95622fa))
* **voice:** proper shadcn select dropdowns + top reactors leaderboard ([9a2fa99](https://github.com/asepharyana/GMW/commit/9a2fa999bfa2eb8e294523d6163bb8d027424b90))
* **voice:** read SSRCMap internal map via 'map' (not '_map') ([7122258](https://github.com/asepharyana/GMW/commit/7122258d7c01310bc79da89b4556c0d6c41c55e1))
* **voice:** remove OggDemuxer from transmitter pipeline ([25eb3f6](https://github.com/asepharyana/GMW/commit/25eb3f6353d91a8550523ce8dc7f5d936fe10ed1))
* **voice:** resolve Redis subscriber corruption, transmitter races, and DB error logging ([dbc2879](https://github.com/asepharyana/GMW/commit/dbc2879e16e787b9937bcad4e93ea0c600a5c6d1))
* **voice:** restore voice after screen share — pass pre-release status to callbacks ([9fd4ded](https://github.com/asepharyana/GMW/commit/9fd4ded9c8f13dcc81111f222dcc8bbaf8c0ff0c))
* **voice:** restore voice features and apply critical optimizations ([13a75a5](https://github.com/asepharyana/GMW/commit/13a75a51016f1734af373aed6b5f8135c3031067))
* **voice:** revert to prism-media@2.0.0-alpha.0 to fix production runtime errors ([306ccf5](https://github.com/asepharyana/GMW/commit/306ccf58f08144730ee9b611459b50de48cbd2cd))
* **voice:** screen share crashed gateway — Streamer never joined voice + unhandledRejection ([53f2618](https://github.com/asepharyana/GMW/commit/53f26185bcfe0b863953dae8f632ecce1bc7f8e2))
* **voice:** screen share GoLive died instantly — neutralize node-av custom ffmpeg filters ([a53d7b7](https://github.com/asepharyana/GMW/commit/a53d7b71da2bcde0e6e32903067ec22cd841eb4e))
* **voice:** screen share join timeout — Streamer join hangs with dual voice conn ([8528f2c](https://github.com/asepharyana/GMW/commit/8528f2c73d2b581ece92190c26446740972eceed))
* **voice:** screen share now carries audio — merge DASH video+audio into single NUT input ([a254249](https://github.com/asepharyana/GMW/commit/a2542493cd20ee30f6de548cf2028e463943fb32))
* **voice:** screen share releases audio connection so Streamer owns voice session ([02e2243](https://github.com/asepharyana/GMW/commit/02e2243a9864dac0ed8814ea956f82d295aa9dfd))
* **voice:** screen share restore is best-effort — Discord session teardown race ([44a0358](https://github.com/asepharyana/GMW/commit/44a0358b0ceef33cd8bf8e86f32676058c6da9d1))
* **voice:** self-undeafen/self-unmute bot instantly on server mute/deafen ([dd9f2f6](https://github.com/asepharyana/GMW/commit/dd9f2f6bbcd15f72e2b6159f5885bbe29fd29c5e))
* **voice:** separate Mic and Listen state (were both bound to listen) ([589fd38](https://github.com/asepharyana/GMW/commit/589fd38fd807138c95e60641910e67af4a0cc189))
* **voice:** use FFmpeg for OggOpus encoding in transmitter ([9426056](https://github.com/asepharyana/GMW/commit/942605661a8b7caf4ccc2141795dc22c0dd42921))
* **voice:** use HTTP-only for transmit commands ([fc2bd3b](https://github.com/asepharyana/GMW/commit/fc2bd3baf15ba0e13223aa99028cb29b4c9f45e7))
* wrap parsed moderation response in results object for LLM variations ([9d5559a](https://github.com/asepharyana/GMW/commit/9d5559a45ba07a370608ecfb7193924fe812db3a))


### Features

* add .planning directory to .gitignore ([efca86c](https://github.com/asepharyana/GMW/commit/efca86c50e0618558c12dde50fcb8a09bf55e15e))
* add 'recordings' title to dashboard tab titles ([b2cd9f6](https://github.com/asepharyana/GMW/commit/b2cd9f672cf1beb1a168f54732d9994a9e1c5cac))
* add 'screenshare' to MediaMode union for screen-share audio recording ([80248d4](https://github.com/asepharyana/GMW/commit/80248d4b7a6466b24979f3ade771c56684e3c7b0))
* add "Retry All Errors" batch reanalyze button ([6da8a32](https://github.com/asepharyana/GMW/commit/6da8a32c9babf7f037a11da77570d97ed85f57fc))
* add /api/messages/images endpoint + ImageGrid fetch ([c3b2b3f](https://github.com/asepharyana/GMW/commit/c3b2b3f33429415fe5d8a4cafb5b35bc0f8e03df))
* add additional built dependencies for media processing ([119258c](https://github.com/asepharyana/GMW/commit/119258c2b09af85a2f3f30fdf2ce8c57c1ea9816))
* add admin authentication to media and voice routes for secure access ([d04093e](https://github.com/asepharyana/GMW/commit/d04093ec6eb4872221881f812289661da14baa70))
* add AI analysis integration with moderation and LLM processing ([be6c9f8](https://github.com/asepharyana/GMW/commit/be6c9f813268c8b1df58f5baea15ea927a62a29c))
* add analytics hooks and routes for moderation statistics ([8c3bb77](https://github.com/asepharyana/GMW/commit/8c3bb77984572a3d654d32077a171e4133ba4b70))
* add API endpoint for syncing selected channel backlog ([5aa57f8](https://github.com/asepharyana/GMW/commit/5aa57f884f144c86413480b8aafb7bf367a56a86))
* add app header, sidebar, and mobile navigation components ([d5a547e](https://github.com/asepharyana/GMW/commit/d5a547eb25e3d1484ec07331a201780af400a4e3))
* add Cmd+K search overlay ([1a0126f](https://github.com/asepharyana/GMW/commit/1a0126f7b4fb3f38dd85a01b086268420f5e1d3c))
* add conversation context builder ([2b4e2a7](https://github.com/asepharyana/GMW/commit/2b4e2a7ab7f04fe346e60abd9f74c35e5deef42c))
* add cursor-based message queries ([9f5f8a3](https://github.com/asepharyana/GMW/commit/9f5f8a3090d7d851c1bfd8d35b0fa1286778f8c8))
* add dashboard api clients ([2d56012](https://github.com/asepharyana/GMW/commit/2d56012bf59980ba56b7198f277a296a7a49e745))
* add dashboard charts — message trend, activity heatmap, top channels ([9504edc](https://github.com/asepharyana/GMW/commit/9504edc32710df20d7689be2907a5feb75ec0e98))
* add dashboard media controls ([192f83d](https://github.com/asepharyana/GMW/commit/192f83d31d153a711654d58f7923aa6b140fc97a))
* add data migration script from SQLite to PostgreSQL ([dbc11bb](https://github.com/asepharyana/GMW/commit/dbc11bbd16691d32e8592401d8117a73ee8caad3))
* add database adapter layer for SQLite/PostgreSQL abstraction ([84e20ae](https://github.com/asepharyana/GMW/commit/84e20ae373f10886466bd648d50f1b7fd7140f31))
* add dependabot auto-merge workflow ([dfa69e9](https://github.com/asepharyana/GMW/commit/dfa69e9f45751cfd3828e9a6f485376571c6550e))
* add dependabot config (npm) ([eb0be98](https://github.com/asepharyana/GMW/commit/eb0be981c67863aba75045abbefdf37efc39401d))
* add design specifications for AeroNet Visualization, Nexus Capital Render, and Summit Cloud Migration Platform ([e7d4a45](https://github.com/asepharyana/GMW/commit/e7d4a45391d61efb1668c9674b5684b2004dc9d4))
* add design tokens, glass utilities, and ambient animations ([f616ec3](https://github.com/asepharyana/GMW/commit/f616ec36d9387144cba31b943256ec288af93a90))
* add discord-video-stream submodule for enhanced video streaming capabilities ([4c80b4f](https://github.com/asepharyana/GMW/commit/4c80b4f30bd21dcb355161dc966e380aee738db3))
* add Docker configuration and automated deployment workflows for VPS orchestration ([f35710d](https://github.com/asepharyana/GMW/commit/f35710db3fc539d583e3c55457314555208bf38c))
* add drizzle configuration and initial migrations ([4e28cf9](https://github.com/asepharyana/GMW/commit/4e28cf96711d82e4da1b4a2d01ba92d69a82ada8))
* add drizzle-orm and drizzle-kit dependencies ([b833b6d](https://github.com/asepharyana/GMW/commit/b833b6d97849596224c61182adcee6c1001c3a51))
* add error boundary, glass shimmer skeleton, empty state ([1c6f981](https://github.com/asepharyana/GMW/commit/1c6f98117aa3643a567e8f3bc7b86dcff14fe6dd))
* add ffmpeg music player ([9e07a0a](https://github.com/asepharyana/GMW/commit/9e07a0a1f34f4b88359ed35a8d963f444e22f900))
* add floating top navigation bar ([91ad054](https://github.com/asepharyana/GMW/commit/91ad054a41c0241321efcb9569462d57cf8c8c7f))
* add forwarding & reply detection with frontend indicators ([21b818a](https://github.com/asepharyana/GMW/commit/21b818a3445f8508a7bda9375de777f4ef5f3938))
* add glass component system -- GlassCard, GlassPanel, GlassDivider ([63ad55e](https://github.com/asepharyana/GMW/commit/63ad55edb512879884a31741725b2b4060c1cda7))
* add glass component system -- GlassCard, GlassPanel, GlassDivider ([4472191](https://github.com/asepharyana/GMW/commit/44721913a2e32e1550d7654efb28dc3621d6fd23))
* add Groq Llama Prompt Guard moderation integration ([47bac6f](https://github.com/asepharyana/GMW/commit/47bac6ff8f1315c131f81719547b4202540c330c))
* add installation script for yt-dlp and update package.json ([6ac4a5c](https://github.com/asepharyana/GMW/commit/6ac4a5c11a274bfa3dd5e92912d236fc26cb6e57))
* add live stream and mod queue dashboard components ([59bce79](https://github.com/asepharyana/GMW/commit/59bce79bcd8b40c43ccc420007e7aebb9315611c))
* add Materi section + AI agent RAG to GMW business flow ([0aa893a](https://github.com/asepharyana/GMW/commit/0aa893ab7d35bb731af45949c758a4f2a59657d1))
* add media queue foundation ([3b6bf49](https://github.com/asepharyana/GMW/commit/3b6bf49160fa3c61d30e83b57f69c85fe7c9d828))
* add media queue foundation ([d42d3f8](https://github.com/asepharyana/GMW/commit/d42d3f8def5d571a4f4e8e093b7a15b450591b5c))
* add mock-crc module for ESM compatibility ([4825dc6](https://github.com/asepharyana/GMW/commit/4825dc6d4d0a86674a5e86683d540adb6913ef2c))
* add moderation dashboard UI ([6d353c1](https://github.com/asepharyana/GMW/commit/6d353c1753a379b3db4c3b99a9dcac917250583a))
* add moderation query indexes ([558d653](https://github.com/asepharyana/GMW/commit/558d65342b992e6a33bdc938b0f02da9b8de9ddf))
* add moderation review dashboard ([ae02556](https://github.com/asepharyana/GMW/commit/ae02556f7525aef89b93292c2bcae02cf3812c5f))
* add multimodal analysis support to LLM moderation client by processing image attachments ([51dc1f8](https://github.com/asepharyana/GMW/commit/51dc1f886932e0f018ce9c3959588cf5e8cb2068))
* add muxer job queue with SQLite integration and metrics tracking ([f9a4b4a](https://github.com/asepharyana/GMW/commit/f9a4b4a92d8930c17780aab55372cda584c336a5))
* add new UI components including RadioGroup, Resizable, Sidebar, Spinner, Table, Toast, and ToggleGroup ([2c995b4](https://github.com/asepharyana/GMW/commit/2c995b41d79c9ea013f543ad04cfcecd9c78f9d3))
* add OpenAI integration with custom header logging and request aborting ([2156c52](https://github.com/asepharyana/GMW/commit/2156c52c354c393b8103f11caf2725bc7c967afa))
* add play-dl search resolver ([95ea0ce](https://github.com/asepharyana/GMW/commit/95ea0cee7543876bc9682f05f0029e3a97eafcb9))
* add PostgreSQL client and migration runner ([caf90ea](https://github.com/asepharyana/GMW/commit/caf90ea9e6d9a233253ccf603f92ca5456ebf8a1))
* add PostgreSQL config and dependencies ([818a059](https://github.com/asepharyana/GMW/commit/818a0591218bcd8f8ed9c2b2500914abce52229f))
* add programmatic migration runner for better PostgreSQL support ([9889d20](https://github.com/asepharyana/GMW/commit/9889d20edd5f0bc339665df2b0eb2bf49b3edd89))
* add recordings, settings, and voice pages with WebSocket integration ([c2502a0](https://github.com/asepharyana/GMW/commit/c2502a0e5f822d356168ff494b67a11b1d08fc98))
* add response logger for moderation/vision audit trail + cache model versioning ([e4302c2](https://github.com/asepharyana/GMW/commit/e4302c22b46fa6967060986f415e146d2c6ca38c))
* add response logger for moderation/vision audit trail + cache model versioning ([385fc0b](https://github.com/asepharyana/GMW/commit/385fc0bbbf0b0170739fc1414ff7d3e4644f92f0))
* add REST API and WebSocket events for moderation ([6929624](https://github.com/asepharyana/GMW/commit/692962408f0c686972dc202799b549611f81f373))
* add searchMessages function and corresponding API endpoint for message queries ([f3c915e](https://github.com/asepharyana/GMW/commit/f3c915eacd8a03af2cd8b33bfdbb2962e998135a))
* add selfbot performance and feature optimization design document ([ff90f9e](https://github.com/asepharyana/GMW/commit/ff90f9e95c293893ab4f1bc8155ac5f30654f44f))
* add sexual/provocative username detection to LLM prompt rules ([ef41898](https://github.com/asepharyana/GMW/commit/ef41898a6012cca2ba4cb95a5fdf45e0013f57c4))
* add stat card with micro sparkline chart ([473bdba](https://github.com/asepharyana/GMW/commit/473bdbae7734665ccb947dfe30527bb52884c7c4))
* add sticker context to LLM prompts + sticker image cache ([4fa7875](https://github.com/asepharyana/GMW/commit/4fa7875b800356d571acad5bd2645eb7cf0c1800))
* add streaming demuxer tests and implement dual-stream output piping in streaming service ([e22e620](https://github.com/asepharyana/GMW/commit/e22e620bae37fc6107dc0b78f4835dd3fe07442c))
* add strict llm moderation client ([81253e4](https://github.com/asepharyana/GMW/commit/81253e4ffe9b40b9447ef434344476d66847fafe))
* add systemd + nginx deployment (non-Nix) ([0a13588](https://github.com/asepharyana/GMW/commit/0a1358845e7cde00f8f0a7cf01e065ada1fdc317))
* add two-column text tab layout with flagged messages panel ([54a4096](https://github.com/asepharyana/GMW/commit/54a40963235444fd5b2dec185ed1dcbcdf87e1cf))
* add typed moderation broadcaster ([01dc9b1](https://github.com/asepharyana/GMW/commit/01dc9b1836a5e3657b5ff7efb395718a392def79))
* add UI components for skeleton, slider, spinner, switch, table, tabs, textarea, toast, toggle group, and tooltip ([ec0dd87](https://github.com/asepharyana/GMW/commit/ec0dd87e8a396d6e29b9b6fff2e62fa9d92f7084))
* add UI components including Skeleton, Slider, Sonner, Spinner, Switch, Table, Tabs, Textarea, Toggle Group, Toggle, Tooltip, and custom hook for mobile detection ([e2c2365](https://github.com/asepharyana/GMW/commit/e2c23652081ef3142f61c1f2b416679e6eb58924))
* add UI components including Skeleton, Slider, Spinner, Switch, Table, Tabs, Textarea, Toast, Toggle Group, and Toggle with respective styles and functionalities ([107cebf](https://github.com/asepharyana/GMW/commit/107cebf4b604fad63cfded621fbcd723226c2d21))
* add user detail and selection functionality to dashboard ([b886b71](https://github.com/asepharyana/GMW/commit/b886b71bad6ec67a6e45f2a44dfeb95496a07366))
* add voice recordings feature with database integration ([3b9e87e](https://github.com/asepharyana/GMW/commit/3b9e87ee6ca325fe9ccdcbb29c37367a9db88d33))
* add warn category for minor rule violations ([93eb230](https://github.com/asepharyana/GMW/commit/93eb2303c7965c1312488fd71a316a5ad575c27e))
* add web interface and WebSocket server for real-time audio transmission to Discord ([18cf941](https://github.com/asepharyana/GMW/commit/18cf941da0ed040ade47e328d277499be18fc3ec))
* add WebSocket connection handling and UI styles ([0ba4228](https://github.com/asepharyana/GMW/commit/0ba4228042da494777140348c6b411a5c4a12fd3))
* add yt-dlp media helper ([2e30a06](https://github.com/asepharyana/GMW/commit/2e30a063d2b2c27098a2642479be5a8f4612ce1c))
* **ai-moderation:** add anti-evasion rule for emoji spelling ([399919d](https://github.com/asepharyana/GMW/commit/399919ded0b5480aa7d2dca94cd54c5831c4bfae))
* **ai-moderation:** add circuit breaker alert system with extensible handlers ([121b781](https://github.com/asepharyana/GMW/commit/121b78198c1da3caf31e20a05779c3feb3cc9fab))
* **ai-moderation:** add configurable context window (AI_MODERATION_CONTEXT_WINDOW) ([04bebb5](https://github.com/asepharyana/GMW/commit/04bebb5b21d2eb66efb8cdcf4c6f0f75db8618e4))
* **ai-moderation:** add conflict instigation, offensive username, and discrimination moderation flags and prompt rules ([1c46a8a](https://github.com/asepharyana/GMW/commit/1c46a8a0845ecf7e446cee0ef9f078bbf2080bff))
* **ai-moderation:** add per-batch timeout for text-only moderation calls ([57d28a0](https://github.com/asepharyana/GMW/commit/57d28a08afa9ede6f0768ba86ee6d3c7da690dfe))
* **ai-moderation:** add per-user moderation result cache for spammer deduplication ([c1e79dc](https://github.com/asepharyana/GMW/commit/c1e79dca233d3e2d0b5e37b42a48d0601e2acc99))
* **ai-moderation:** add simple text-only LLM fallback when normal analysis fails for small models ([3fc2659](https://github.com/asepharyana/GMW/commit/3fc26592fc8ad9baacef0364b38b6418a89db3c9))
* **ai-moderation:** add URL analysis rules to moderation prompt to prevent domain-based false positives ([b0278de](https://github.com/asepharyana/GMW/commit/b0278de51a9a93388aacf60b291c2c07cd939042))
* **ai-moderation:** add user profile self-learning system ([fbc2184](https://github.com/asepharyana/GMW/commit/fbc2184c6eecd0c3a3509d220af473c3b8087f3d))
* **ai-moderation:** cache per-user moderation results for text-only messages to skip redundant LLM calls ([fc52fe5](https://github.com/asepharyana/GMW/commit/fc52fe5c1dfbd923c07ff46cec097a2b672475aa))
* **ai-moderation:** eliminate LLM-based badword detection in favor of pure rule-based matching ([ce8a42f](https://github.com/asepharyana/GMW/commit/ce8a42f5fd1bbd673502e7cbfd768fa523d4c688))
* **ai-moderation:** enhance context handling with structured XML blocks and user profiles ([0a5254b](https://github.com/asepharyana/GMW/commit/0a5254bf208aa136187ff036bd322f88c7e4ceae))
* **ai-moderation:** enrich analysis context with recency, repetition, user history and channel topic ([65c9c2c](https://github.com/asepharyana/GMW/commit/65c9c2cd9e3f645e372c528881ab1c38da5f8dfd))
* **ai-moderation:** fetch web content from URLs in text-only messages for accurate LLM analysis ([65a65fd](https://github.com/asepharyana/GMW/commit/65a65fdf3985b3f8aa83d10067a649f82b10bf25))
* **ai-moderation:** flag excessive religious jokes and satire as sara ([9a02ac8](https://github.com/asepharyana/GMW/commit/9a02ac8d170d7aacc9e805dd0544dc822018471e))
* **ai-moderation:** ground recall in conversation context ([94b9bff](https://github.com/asepharyana/GMW/commit/94b9bffbf3f66f294187033bf5d24ceecfdb0904))
* **ai-moderation:** ground the model on KBBI definitions ([b8ffb7e](https://github.com/asepharyana/GMW/commit/b8ffb7e9420d18c88a3486c60dea1e5070f4a6d0))
* **ai-moderation:** implement auto-fallback for streaming and refine prompt rules ([49ada18](https://github.com/asepharyana/GMW/commit/49ada183b29816a60aac1c3d6c3a01b38183bf9e))
* **ai-moderation:** implement error handling and robust streaming for llmClient ([0495825](https://github.com/asepharyana/GMW/commit/049582504e25e92c906500ed79361e71a04e04dd))
* **ai-moderation:** introduce user reputation and channel culture context ([2f3d7e1](https://github.com/asepharyana/GMW/commit/2f3d7e1d6133c0b0a845d09db476a356377d7330)), closes [hi#trust](https://github.com/hi/issues/trust)
* **ai-moderation:** load recent thread history into the moderation prompt ([44f694a](https://github.com/asepharyana/GMW/commit/44f694a85b4e90ff43f2c80bad13e7e08ef19bc8))
* **ai-moderation:** parse moderation category from LLM fallback response instead of using static defaults ([259b0ba](https://github.com/asepharyana/GMW/commit/259b0babb5d44b37af30cb2e61b4c762d737f56e))
* **ai-moderation:** personality-rich user/channel profiling & memory-aware analysis ([e5fa2b3](https://github.com/asepharyana/GMW/commit/e5fa2b3f304038a199ffa22b90c7e08f791af702))
* **ai-moderation:** phrase-first KBBI lookup for multi-word Indonesian ([2ee108a](https://github.com/asepharyana/GMW/commit/2ee108ad742c4fe3533edf1a70e31256e310dd0f))
* **ai-moderation:** profile learner ai_status filter + channel-aware + simple fallback memory ([04f2862](https://github.com/asepharyana/GMW/commit/04f2862abc6cfa42bafa240ce61f99fc91a00709))
* **ai-moderation:** remove KBBI dictionary grounding entirely ([f32b097](https://github.com/asepharyana/GMW/commit/f32b09758ed7d5a63918d1fd5ed80f8c5c0f6779))
* **ai-moderation:** replace base64 sticker cache with image URL storage and add uploadAndCacheSticker helper ([a3e1801](https://github.com/asepharyana/GMW/commit/a3e1801b24158a76b8a5fde15419b208774bfef1))
* **ai-moderation:** reset offensive nickname instead of deleting message ([185d81f](https://github.com/asepharyana/GMW/commit/185d81f0e0224e8200934183d302df770ab8dfdd))
* **ai-moderation:** rich context + link media vision analysis ([4049ab4](https://github.com/asepharyana/GMW/commit/4049ab420120f1c6fd3dd5627dbaf95576990d3b))
* **ai-moderation:** tighten rules for anatomical vulgarity and BL mentions ([6b3f2cd](https://github.com/asepharyana/GMW/commit/6b3f2cdecdec3b13804aec16f08db6b75ab46654))
* **ai-moderation:** use cached sticker image URLs directly instead of re-uploading base64 data ([5701b5f](https://github.com/asepharyana/GMW/commit/5701b5f15f517f84ea6d1c7bc948748f79385e8f))
* **ai-moderation:** use per-server nickname (displayName) in analysis payload ([ecbb538](https://github.com/asepharyana/GMW/commit/ecbb538c9f87da0607c9b1ee0fe2460a837a88c8))
* **ai:** audit + harden embedding pipeline ([7ef86c8](https://github.com/asepharyana/GMW/commit/7ef86c81ca8a5e955a3528e312b1320f3b3a6ff0))
* **ai:** make standalone image/vision analysis timeout explicit (1 min) ([d8552a9](https://github.com/asepharyana/GMW/commit/d8552a9fb829b9bffcdd41560c5e4cb01dbe7657))
* **ai:** scope persistence, parallel tools, Prometheus token/cache counters ([276062f](https://github.com/asepharyana/GMW/commit/276062fdd442ddbd750c409fa936f68ee45bf7bb))
* **analytics:** add AI distribution and attachment stats panels ([b8979cb](https://github.com/asepharyana/GMW/commit/b8979cbee1eeb6063df930369d2049817e1fec53))
* **analytics:** add AI stats, attachment stats, and moderation actions queries to useAnalytics hook ([caa9ecc](https://github.com/asepharyana/GMW/commit/caa9ecca639e9c6a68eccb1620bec152f88d879b))
* **analytics:** add daily trend and activity heatmap endpoints, and implement corresponding frontend components ([71e240c](https://github.com/asepharyana/GMW/commit/71e240c1e71178db3e307514750064d979f59179))
* **analytics:** add error boundary for AnalyticsPanel and improve loading state handling ([38ae6b0](https://github.com/asepharyana/GMW/commit/38ae6b03ddd8499970892896afc0ca2de5231acc))
* **analytics:** add moderation actions, AI stats, and attachment stats endpoints ([f1bc36d](https://github.com/asepharyana/GMW/commit/f1bc36d6d86cbe551363883d1e29db731e8114e5))
* **analytics:** add support for selected analytics guild and channel in App component ([4bb9015](https://github.com/asepharyana/GMW/commit/4bb90153b0cffecb4eebbc006cd0a1da4ba0d75e))
* **analytics:** refactor ActivityChart and TrendChart to use custom rendering and improve data visualization ([39e4e0d](https://github.com/asepharyana/GMW/commit/39e4e0ddc5ca6417710c0e288ba902a6179707ec))
* **archive:** rich metadata in semantic search — username/channel/guild context + guild filter ([26a6909](https://github.com/asepharyana/GMW/commit/26a690943dd60e0aafba76bed635f92d65e1e3f1))
* **archive:** show real channel/thread names in semantic search UI ([fa72fe0](https://github.com/asepharyana/GMW/commit/fa72fe03cda8681026ff324b177ea69d40f41792)), closes [#snowflake](https://github.com/asepharyana/GMW/issues/snowflake)
* automate .env deployment via GitHub Secrets and local file sync ([8584030](https://github.com/asepharyana/GMW/commit/8584030633200d0cc2ca962f7369028c77c93f03))
* **automod:** render sticker, role & user names in moderation views ([1f91f99](https://github.com/asepharyana/GMW/commit/1f91f99de3062cf8ab31f554f9c7d2a0a1496afd))
* **automod:** store semantic cache embeddings in Qdrant ([fc475df](https://github.com/asepharyana/GMW/commit/fc475dfbb7743752185433b94164c985b5311093))
* **backend,frontend:** migrate data APIs from REST to native tRPC over WebSocket ([2fa1827](https://github.com/asepharyana/GMW/commit/2fa1827f178f0543164afd61101bf64b4673c82b))
* **backend,frontend:** read the verdict tables instead of the dead vocabulary ([9091a73](https://github.com/asepharyana/GMW/commit/9091a73e8d46526d5f8841688687bc10584307d7))
* **backend:** implement all missing endpoints, real analytics queries, and WebSocket server ([9b41eb9](https://github.com/asepharyana/GMW/commit/9b41eb9c12318f30514713d8443c24519285a837))
* **backend:** recordings — expose transcription, keyword search, date range, speaker summary ([22c09ec](https://github.com/asepharyana/GMW/commit/22c09ecd28c10284032e5034f61eaae3dbe5224d))
* batch AI analysis messages for faster processing ([0060c4a](https://github.com/asepharyana/GMW/commit/0060c4a09732de981f199f8b87fdcb8b7d036b09))
* **build:** optimize Dockerfile to build vendor packages during image build and streamline package.json scripts ([41197fd](https://github.com/asepharyana/GMW/commit/41197fd2c23d1a50ec9687db2269ff2744ac4404))
* **chatbot:** expand tool set to cover all server-watcher situations ([b678564](https://github.com/asepharyana/GMW/commit/b67856462f712bdde392d9c16fb7bad060f2468b))
* **chatbot:** per-user history via X-User-Id + agentic tools calling ([d1c1f3e](https://github.com/asepharyana/GMW/commit/d1c1f3e4a7284de9e6f1290f0cbb54acd9586c14))
* comprehensive UX improvements — messages, analysis, moderation ([c5c667b](https://github.com/asepharyana/GMW/commit/c5c667b14740b13a7025ea7540f6c18a0f540983)), closes [#1](https://github.com/asepharyana/GMW/issues/1)
* **config:** add AI analysis tuning parameters and update related logic ([3d64228](https://github.com/asepharyana/GMW/commit/3d64228d6a50aa159e2321878d191bafe062841d))
* **config:** add API route for app configuration and update related logic for monitor guild ([8310e58](https://github.com/asepharyana/GMW/commit/8310e58239312a10b43debd7963a202096a84635))
* **config:** add build options for rolldown checks in Vite configuration ([610bcf2](https://github.com/asepharyana/GMW/commit/610bcf2b8e86e479e7abd5bf83aa075b6c67fb82))
* **config:** change default value of boolean to false in config schema ([b96fb61](https://github.com/asepharyana/GMW/commit/b96fb619c95c2710a57a4770bcaa5f3281fcdf48))
* **config:** enhance DISCORD_TOKEN validation by trimming quotes ([37cb177](https://github.com/asepharyana/GMW/commit/37cb177b1158a5600af3374daab3a80ba4388406))
* configure postgresql as primary database with neon connection ([35269b5](https://github.com/asepharyana/GMW/commit/35269b5bef5221645bc951c447a25c0a670996e4))
* connect WS events to mascot expression triggers ([94f8903](https://github.com/asepharyana/GMW/commit/94f8903b24de46609997d564b85494bcad247af8))
* **console:** rombak penuh dashboard layout jadi Event Horizon ([84757bd](https://github.com/asepharyana/GMW/commit/84757bdcf4a1b8f87d9c2876969338c867916675))
* coordinate media playback state ([c509f48](https://github.com/asepharyana/GMW/commit/c509f48f956f91229c94f76c231e144069a01095))
* **core:** implement data retention, metrics, and enhanced media handling ([2557a07](https://github.com/asepharyana/GMW/commit/2557a079164af2b84da8ba80eed94ebfd4db8da9))
* create drizzle database client ([7e528a4](https://github.com/asepharyana/GMW/commit/7e528a473b4be98890981976595cf6170baa6286))
* create drizzle schema definitions ([52b36c9](https://github.com/asepharyana/GMW/commit/52b36c963f2a4281694555eb1eb0e9482fe30ec0))
* **dashboard:** add moderation log page + message edit history ([f999be4](https://github.com/asepharyana/GMW/commit/f999be4fa020a0642caa7c6f23962c25d353f42d))
* **dashboard:** expose trust reputation + reactions leaderboard ([a309570](https://github.com/asepharyana/GMW/commit/a309570d29fbdcf10e6c52e82df9d00e314b71db))
* **dashboard:** ground-up rombak jadi Ambient Field layout (bukan re-skin) ([b98101c](https://github.com/asepharyana/GMW/commit/b98101c5765b9bb31c8301befe6857436536e822))
* **dashboard:** message activity timeline + moderation donut ([78d514b](https://github.com/asepharyana/GMW/commit/78d514b73d1f4e2910d57d9dece4faa1c6dc9475))
* **database:** add automatic migration on startup and enhance text analysis cache source ([7607282](https://github.com/asepharyana/GMW/commit/7607282db2c211a24b108acad8f3fcc28c47fcb8))
* **database:** update migration command to use migrateCli and separate migration logic ([c2d5bde](https://github.com/asepharyana/GMW/commit/c2d5bde633b6317c7cbc521b73a24b211c54f26e))
* **db:** add migration snapshot for corrected_moderations table ([88acda4](https://github.com/asepharyana/GMW/commit/88acda470341e4bc011edeb2520a0603e68f2e48))
* **db:** add migration to drop unused AI columns and dynamically resolve initial migration tag ([d81aaf2](https://github.com/asepharyana/GMW/commit/d81aaf2b4a8dc114d2cf6a723d4351ddc89569f3))
* **db:** add migrations for user reputation and channel culture tables ([42ea292](https://github.com/asepharyana/GMW/commit/42ea2924ac90b766912bafccc29d3de10970a91d))
* debounce ai analysis by conversation ([f14e893](https://github.com/asepharyana/GMW/commit/f14e893cb735c097d85405fb440f820887f3bb30))
* dependabot config with multi-dir (backend, gateway, frontend) ([7f0aa5a](https://github.com/asepharyana/GMW/commit/7f0aa5a7adfb174c760834ba68495ac136b9f064))
* **dependencies:** add TypeScript 5.9.3 and update vitest to 4.1.7 ([6a5bbf9](https://github.com/asepharyana/GMW/commit/6a5bbf99d675583652ba423f9a99e7cdda491a03))
* **deploy:** add GitHub Actions workflow for deploying GMW to VPS ([942b446](https://github.com/asepharyana/GMW/commit/942b446ff581658169c27796516036c136f7425c))
* **deploy:** enhance deployment workflow with improved Docker setup and SSH actions ([9b2472a](https://github.com/asepharyana/GMW/commit/9b2472ac58839678957ff94e76fe30b0eca28b04))
* **deploy:** reset GMW runtime data on deploy, in CI ([6adff51](https://github.com/asepharyana/GMW/commit/6adff5120fe433c76d560167b4130fcbc8a1308a))
* **deploy:** update deployment workflow and remove obsolete Docker publish workflow ([49e9197](https://github.com/asepharyana/GMW/commit/49e9197ce075031d70580ed25587c6d3ab60ca1b))
* **deploy:** update Docker Compose configuration for improved app deployment ([0530bf9](https://github.com/asepharyana/GMW/commit/0530bf9a6024904c8ffb541d08fbe7a8fea96022))
* **deploy:** update ssh-action version and remove container_name from docker-compose ([1ab0fdf](https://github.com/asepharyana/GMW/commit/1ab0fdf8840a754c45cbacc1f90287bcb60e8be6))
* design tokens, globals CSS, fonts, navigation config ([3ae0c96](https://github.com/asepharyana/GMW/commit/3ae0c96a130d79a34ff48582b564ffb095be5bee))
* detect reply/forward/crosspost in message capture + inject into AI moderation ([e3249ed](https://github.com/asepharyana/GMW/commit/e3249edb6c417f382887b99c3087a1414970bf53))
* **devcontainer:** add initial devcontainer configuration for development environment ([5935e79](https://github.com/asepharyana/GMW/commit/5935e79867fef552bdd122c64a69c87bd023db7c))
* **discord-gateway:** add local badword pre-filter, accurate token estimation, Piscina maxThreads config, and PromptMode support ([f163ead](https://github.com/asepharyana/GMW/commit/f163ead3cf50f2233ab893e97a8d99e767a69191))
* **discord-gateway:** add perceptual hash helpers for image deduplication in ai-moderation ([b0a8796](https://github.com/asepharyana/GMW/commit/b0a879647e12ad38c023e60b12362f190b28656d))
* **discord-gateway:** export correctedModerationsTable from database schema ([f10fa9a](https://github.com/asepharyana/GMW/commit/f10fa9aa88d4279e2564ccce5a083bb0e3b354a9))
* **discord-gateway:** implement voice & push improvements ([14c0081](https://github.com/asepharyana/GMW/commit/14c0081f014559823089ddaf7f87195fce27c9c2))
* **discord-gateway:** replace base64 sticker cache column with image URL storage ([6a3d0eb](https://github.com/asepharyana/GMW/commit/6a3d0eb17caa43fdbcf8bf2599af15ee38c825af))
* **discord-gateway:** use Discord CDN for image analysis, uploader archive-only ([9c9cd89](https://github.com/asepharyana/GMW/commit/9c9cd8917e67bf82b0dbd9c6830e0e4cfd5fef58))
* **docker:** update Docker configuration and add build workflow ([a7b3692](https://github.com/asepharyana/GMW/commit/a7b36929822d10b89118056ac6a63d1b9e01d251))
* **docker:** update Traefik router rule to remove redundant host entries ([685b972](https://github.com/asepharyana/GMW/commit/685b97217d1a6c2d5f47ce919d6a21212e586887))
* **docs:** Add comprehensive agent guides and templates for spec-driven development ([43f2f84](https://github.com/asepharyana/GMW/commit/43f2f8449dab021f6387e98f27152b36c10490d0))
* enforce strict AI env validation and force close ([c1c1498](https://github.com/asepharyana/GMW/commit/c1c149855a6f7fbd1a2719deecf74a9acb7d99e4))
* enhance backlog sync logging and implement UI state persistence ([d4a4f73](https://github.com/asepharyana/GMW/commit/d4a4f737a83148ac48efbbad3157e2f2fc4dd40d))
* enhance configuration management and add error handling ([978c2c4](https://github.com/asepharyana/GMW/commit/978c2c468db288f83feb5b4e3c68cc42dad20c26))
* enhance database initialization for test isolation and add transcoder metrics ([b8a6f40](https://github.com/asepharyana/GMW/commit/b8a6f40b1b03f1615ce394644746662671f5f1e4))
* enhance deployment instructions and exclude spam threads from message capture ([c0edb0f](https://github.com/asepharyana/GMW/commit/c0edb0fa40847c8fc395b473eca12e0087beb762))
* enhance EventMetadata interface and improve user data handling in recording process ([6e67da2](https://github.com/asepharyana/GMW/commit/6e67da21924480ed341e948906046f530e13d7b7))
* enhance getTopViolators query to use conditional counts for improved accuracy in moderation stats ([4e9e370](https://github.com/asepharyana/GMW/commit/4e9e370eb14c63700a94c897f88a25ffeb49c73e))
* enhance guild selection logic with auto-selection based on config ([74eabb7](https://github.com/asepharyana/GMW/commit/74eabb7231d56460eb3b759d64824a34a52c8d29))
* enhance image message rendering with metadata extraction and error handling ([4e28136](https://github.com/asepharyana/GMW/commit/4e281365388e11b121f9da6a81d92d754abb99d7))
* enhance logging and moderation response handling with improved serialization and error management ([b19529f](https://github.com/asepharyana/GMW/commit/b19529f135f494f04ceab292fd0d003ba44339ae))
* enhance media handling and audio processing logic ([e32e092](https://github.com/asepharyana/GMW/commit/e32e0925960a096d324d378336a662cef5f60aa7))
* enhance message capture and processing with backlog support ([930c399](https://github.com/asepharyana/GMW/commit/930c399484f2bc9c4036d0582ae2b021aae9e23d))
* enhance MessagesPanel with improved UI components and functionality ([eae0d7c](https://github.com/asepharyana/GMW/commit/eae0d7ce56ee996ecb42711683239e9ca8dd1237))
* enhance moderation functionality with type improvements and global broadcaster integration ([235c112](https://github.com/asepharyana/GMW/commit/235c1120c2c835e5a9d88b6fc8d87f1124d90ff4))
* enhance screen share controller with Streamer integration and voice channel management ([518577d](https://github.com/asepharyana/GMW/commit/518577d79d55bcd04925518c78904f3d6029806b))
* expand activeTab options in SharedUIState to include messages, media, and review ([9ad7d16](https://github.com/asepharyana/GMW/commit/9ad7d16a1789ce00f7ba209485668424a9dd375d))
* expand AI moderation with structured analysis, review workflow, and guardrails ([c894e5c](https://github.com/asepharyana/GMW/commit/c894e5cd75f6fb2440787beefd0566ea2fdf73bc))
* expose media playback routes ([94e497b](https://github.com/asepharyana/GMW/commit/94e497b7a67b6b8a3cebbbc3c452664984997969))
* **fe:** add close/skip button to auth overlay so users aren't stuck ([8e457c0](https://github.com/asepharyana/GMW/commit/8e457c05b48742644bddd64fee4674fb39593f0f))
* **fe:** add Member Intelligence (/users) page wired to full reputation data ([30d640c](https://github.com/asepharyana/GMW/commit/30d640ca5bd5f8bbb88292f4c7c7bc1e65bd97e7))
* **fe:** add reactor message/emoji stats to analysis leaderboard ([5fdd6ed](https://github.com/asepharyana/GMW/commit/5fdd6ed80c75a07caa82b9398deb929916d80934))
* **feed:** distinguish bot deletions from moderator deletions ([a0a9bc1](https://github.com/asepharyana/GMW/commit/a0a9bc15bc908d74bae85a4c1a416220147a50f8))
* **fe:** enrich dashboard, moderation, messages inspector, channels roster with full backend data ([38b74cc](https://github.com/asepharyana/GMW/commit/38b74cc1db96d2870b7d4d2eb1b46d9b2c5a2b6f))
* **fe:** optimize error handling, state consistency, and WS feedback ([31e303c](https://github.com/asepharyana/GMW/commit/31e303c1870d0558a8413ae57c35b44dfccb3de6))
* **fe:** play Discord voice live + fix recording play/download ([762e78d](https://github.com/asepharyana/GMW/commit/762e78d6b6e7b6f8e7ad6d30f4c9971bcf2078fc))
* **fe:** real mic capture for voice transmit (kirim suara) ([189ab1c](https://github.com/asepharyana/GMW/commit/189ab1c1f6721f0f96479547b3cccaa2177b68d9))
* **fe:** recordings — visible playing/loading/paused states ([98064d1](https://github.com/asepharyana/GMW/commit/98064d1dd99c0b4c876f0cd06ed76fb5da89b11a))
* **fe:** remove Live tab from dashboard ([0771e62](https://github.com/asepharyana/GMW/commit/0771e62223c190fcf1828c7e5bb4bded3664fdcb))
* **fe:** remove Settings page from dashboard ([903e7c4](https://github.com/asepharyana/GMW/commit/903e7c4aeb87a502c8669d5e21890a60f673cfe8))
* **fe:** surface fetched-but-hidden data — voice bridges, recorder last-activity, hourly flow ([82f1698](https://github.com/asepharyana/GMW/commit/82f169804350e9b720c3f88005f33aab9eb03515))
* **frontend:** a11y constellation mirror — sr/keyboard-accessible node list ([32de281](https://github.com/asepharyana/GMW/commit/32de2819df817b2846b880930d6da6c29ce781a9))
* **frontend:** add alert-priority HUD header with GSAP pulse to moderation route ([e157ae3](https://github.com/asepharyana/GMW/commit/e157ae3ce4358d6f8e1d423da64182cf738574b4))
* **frontend:** add animation and 3D rendering dependencies ([ddd144d](https://github.com/asepharyana/GMW/commit/ddd144df53b6aeaa34d79b8e525adc61b6d3d8ed))
* **frontend:** add ChibiMascot component with animation variants ([caee0c6](https://github.com/asepharyana/GMW/commit/caee0c692a663b829b67443140c2c9b34d8e8a97))
* **frontend:** add dark mode with a shadcn mode-toggle ([9bde5d7](https://github.com/asepharyana/GMW/commit/9bde5d741c1467193e971041b5ef9ac15065e6fc)), closes [#f0f2f5](https://github.com/asepharyana/GMW/issues/f0f2f5) [#060709](https://github.com/asepharyana/GMW/issues/060709) [#0f172a](https://github.com/asepharyana/GMW/issues/0f172a) [#f8fafc](https://github.com/asepharyana/GMW/issues/f8fafc)
* **frontend:** add HUD header and GSAP accordion reveal to glossary route ([2433618](https://github.com/asepharyana/GMW/commit/24336186dc98866c34754d43e7e870238c446c6b))
* **frontend:** add HUD header, count-up gauge, and stagger reveal to analysis route ([6b66863](https://github.com/asepharyana/GMW/commit/6b66863897c09ad796ddf152497f81b4e7fe3393))
* **frontend:** add light mode with runtime theme toggle ([9abb09d](https://github.com/asepharyana/GMW/commit/9abb09dd338c9d68c08aed28be62ba05d3bf4d46))
* **frontend:** add ParticleBackground component with sakura petals and mouse-tracked sparkles ([0d83ada](https://github.com/asepharyana/GMW/commit/0d83ada0ef87eca9c408b93cb495e80afe928805))
* **frontend:** add tactical HUD header and GSAP speaking-pulse loop to voice route ([9c25e08](https://github.com/asepharyana/GMW/commit/9c25e0887c377f9e5be1fa8d05ba4129da6356e3))
* **frontend:** add tactical HUD header and GSAP stagger deck to recordings route ([fc40609](https://github.com/asepharyana/GMW/commit/fc40609a3ad3b655b7c2bbecfa2e8b71458dac15))
* **frontend:** add tactical HUD header and scan-line reveal to messages feed ([3f4c05f](https://github.com/asepharyana/GMW/commit/3f4c05f5bbda9f9a351f48e4fed0e596dc637e93))
* **frontend:** add useGsapTransition hook for page animations with reduced motion support ([09119ef](https://github.com/asepharyana/GMW/commit/09119ef1c295b2daae3a1da97684d1db05f7ed0a))
* **frontend:** Ambient/WebGL console revamp + lint/type cleanup ([392db8e](https://github.com/asepharyana/GMW/commit/392db8eba155d6f9331362a85feddfba4721ccce))
* **frontend:** clearer load-older spinner + cap history pages (Messages) ([4655125](https://github.com/asepharyana/GMW/commit/46551255412f33b403107d2b5e2202a0a81b5549))
* **frontend:** constellation lib scaffold — graph/layout/camera pure modules (tested) ([3d4236e](https://github.com/asepharyana/GMW/commit/3d4236e8df016732e7c5124f2e522ff4e1049258))
* **frontend:** constellation stage + floating chrome replace classic shell ([a9e09c3](https://github.com/asepharyana/GMW/commit/a9e09c38e93c8151dee3f072eb2e427b6ae3a5cd))
* **frontend:** content micro-animations — stagger, button press, toast polish ([217ecc1](https://github.com/asepharyana/GMW/commit/217ecc1aa1eb2fbbc0b4e2837eef77ab3c9c1772))
* **frontend:** dashboard & channels constellation scenes — publish bridge + floating overlays ([60ae1fb](https://github.com/asepharyana/GMW/commit/60ae1fb5c37b867a178938c638b029d548a296a9))
* **frontend:** eased camera fly-to on scene transitions (reduced-motion aware) ([a21d252](https://github.com/asepharyana/GMW/commit/a21d252e9b1e9590ba3ed60af116a9f6e408c97b))
* **frontend:** filter recordings per-speaker + export WAV for Audacity ([75ff927](https://github.com/asepharyana/GMW/commit/75ff9274b3b603c551a81353fc9502e840861710))
* **frontend:** glossary satellite ring + analysis search console scenes ([3d6c07b](https://github.com/asepharyana/GMW/commit/3d6c07bd918dc00d43058ad294fcc5ecb66e9ec1))
* **frontend:** group recordings into call sessions + session playback + session WAV export ([7f45cbf](https://github.com/asepharyana/GMW/commit/7f45cbff2d15d9065dceb918e43eb66104677954))
* **frontend:** IMPHNEN design deep integration — full 5-layer redesign ([81a004d](https://github.com/asepharyana/GMW/commit/81a004d250c327e9c078588e9bf5c1bdebe5d770))
* **frontend:** lazy-load images, add lightbox viewer, polish AI panel ([03d59f0](https://github.com/asepharyana/GMW/commit/03d59f0738022b20a5d96dbeabbeb3dff8de0e9a))
* **frontend:** load older messages in Messages view (cursor pagination) ([ba60448](https://github.com/asepharyana/GMW/commit/ba60448d05def078e3e5e648e29c93ac9eee1595))
* **frontend:** messages orbital-belt & moderation verdict-hub scenes ([0581dc3](https://github.com/asepharyana/GMW/commit/0581dc34856db3dd9abc36200f99e98cd0f0dc93))
* **frontend:** micro-interactions — page-enter transition + MetricTile lift ([95f2903](https://github.com/asepharyana/GMW/commit/95f2903067f675f42031402d9ad83e5dcb478f5d))
* **frontend:** migrate animations to GSAP and add useGSAP lifecycle hooks ([7e92de6](https://github.com/asepharyana/GMW/commit/7e92de63d6f7a464b0656ab7c05dc0cf81232231))
* **frontend:** migrate animations to GSAP and update client socket types for Next 16.3 ([2c30140](https://github.com/asepharyana/GMW/commit/2c30140ddd6f5337f6e7929e3f1848b684fb356f))
* **frontend:** migrate tokens to "The Record Office" visual world ([0423746](https://github.com/asepharyana/GMW/commit/0423746629f9e599fc3566f8085e2c1bb366eb2b)), closes [#f6f2e8](https://github.com/asepharyana/GMW/issues/f6f2e8) [#fbf8f1](https://github.com/asepharyana/GMW/issues/fbf8f1) [#7a2b24](https://github.com/asepharyana/GMW/issues/7a2b24) [#2f5d3f](https://github.com/asepharyana/GMW/issues/2f5d3f) [#14120f](https://github.com/asepharyana/GMW/issues/14120f) [#f6f2e8](https://github.com/asepharyana/GMW/issues/f6f2e8) [#fbf8f1](https://github.com/asepharyana/GMW/issues/fbf8f1)
* **frontend:** mobile bottom nav, chatbot overhaul, responsive polish ([6bd6ddc](https://github.com/asepharyana/GMW/commit/6bd6ddcdca277cae424ce8dacdb31b3257e419d4))
* **frontend:** perbagus voice & audio playback UX ([4e0c21d](https://github.com/asepharyana/GMW/commit/4e0c21d86c0473fffb582231f62aa5475aa7c2cb))
* **frontend:** polish remaining views + centralize time/status helpers ([ff8a9c5](https://github.com/asepharyana/GMW/commit/ff8a9c50ae083b07a1c9ca7327c35bada9fd16eb))
* **frontend:** rebuild as Ambient/WebGL console with all pages + command palette ([1b56212](https://github.com/asepharyana/GMW/commit/1b56212d1abe5d32ccee85b7f97dd61e62bfe943))
* **frontend:** rebuild as SSR with server-authoritative shared state ([f208898](https://github.com/asepharyana/GMW/commit/f20889868d392b44c9cd74ffe7060af17e8827ca))
* **frontend:** rebuild chatbot UI to match backend — wider panel, guild context, Indonesian ([2b815e1](https://github.com/asepharyana/GMW/commit/2b815e156c5554b852ba4cdb4fc05ed3b0491ac1))
* **frontend:** rebuild the dashboard against the trimmed backend contract ([31b6b25](https://github.com/asepharyana/GMW/commit/31b6b259b4578c2f37ffaea821101bad99fdf2c7))
* **frontend:** refactor ParticleBackground for performance and type safety ([3802ca3](https://github.com/asepharyana/GMW/commit/3802ca357fa6d4c6d3c9616f4e80d7f25798c10b))
* **frontend:** remove ugly canvas placeholder from chatbot ([7513681](https://github.com/asepharyana/GMW/commit/7513681b4b5606ccfbf04677cc115dcd422f88b7))
* **frontend:** revamp channels into signal-map roster with GSAP stagger ([2aa12b9](https://github.com/asepharyana/GMW/commit/2aa12b9ec57d1d2ca38ad793b1d24d71cfc88c88))
* **frontend:** revamp dashboard into tactical HUD and integrate GSAP reactive stages ([183a510](https://github.com/asepharyana/GMW/commit/183a51003aca5894bb57f42adea13bedd81374b9))
* **frontend:** revamp media frequency deck with GSAP animations and tactical visualizer ([cab451f](https://github.com/asepharyana/GMW/commit/cab451f0e5cb566e2b226150a152f91f3a5b4450))
* **frontend:** revamp UI to Linear Precision Clean Dark with GSAP micro-interactions ([29f59fd](https://github.com/asepharyana/GMW/commit/29f59fd91f54f3710a10c9e81e087cb58bd9273e))
* **frontend:** rewrite moderation layout as slip, drawer, and queue band ([d468ed5](https://github.com/asepharyana/GMW/commit/d468ed5a553381f8f88acdddbe3f6eb71169d602))
* **frontend:** safe-area insets + hardened reduced-motion ([0ace758](https://github.com/asepharyana/GMW/commit/0ace758c79f2410eff95b754e1b3f0b36122715a))
* **frontend:** show transcription + keyword search + channel/date filters + speaker leaderboard ([e12b130](https://github.com/asepharyana/GMW/commit/e12b1302ffbe85080f268b5603aeee184a41ceeb))
* **frontend:** skeleton loading states, empty-state glow, light-mode polish ([d78d7a0](https://github.com/asepharyana/GMW/commit/d78d7a018186ba2c56a8145490b693b614ddde0f))
* **frontend:** staggered list reveals + toast tone accents (level 5 polish) ([d7aa034](https://github.com/asepharyana/GMW/commit/d7aa034661d9008f27327ca3f42aaaa57835feee))
* **frontend:** tema monokrom + sidebar animasi game-menu + gate ringan mobile ([5f42c17](https://github.com/asepharyana/GMW/commit/5f42c17caa17b20954f567bd8ef301b8ff88bd0f))
* **frontend:** voice stage-orbit, media queue-spiral & recordings timeline-ring scenes ([84a766d](https://github.com/asepharyana/GMW/commit/84a766db0c133acc8f88397a74c2a303ec71b22d))
* **gateway:** add manual video-watch command for selfbot screen-share capture ([e5304fd](https://github.com/asepharyana/GMW/commit/e5304fde294e9ae5720e121ae0ba96e0d4a7452f))
* **gateway:** add observability logging for vision cache hits/misses ([3b22182](https://github.com/asepharyana/GMW/commit/3b221823e7d0d27107be3820a5276b5d89f10679))
* **gateway:** add VIDEO-PKT diagnostic logging to stream-watch UDP handler ([266e149](https://github.com/asepharyana/GMW/commit/266e149233d929cc39de418915046d1ed4282cf9))
* **gateway:** aggregate VIDEO-PKT diag — distinct PTs + maxLen ([b423d21](https://github.com/asepharyana/GMW/commit/b423d21b238cd5ae26c91508531c84288d83bd9a))
* **gateway:** auto server-undeafen + unmute the bot itself on voice join ([462f643](https://github.com/asepharyana/GMW/commit/462f643d6fbd5f9282656696e01df60156de3a23))
* **gateway:** auto-mux recorded video to playable MP4 (Phase B) ([999c054](https://github.com/asepharyana/GMW/commit/999c054bb25325c8de4ec2815cc95a9a6760dc2e))
* **gateway:** capture NSFW/age-restricted messages but skip AI analysis + exclude from public archive ([441b528](https://github.com/asepharyana/GMW/commit/441b5282efe02a2230d8fa4ac14273cf203208af))
* **gateway:** capture NSFW/age-restricted messages but skip AI analysis + exclude from public archive ([50967f6](https://github.com/asepharyana/GMW/commit/50967f6481fe2deaa06967bc0345e612e9f03ff8))
* **gateway:** close video burst promptly when a user's SSRC is removed ([5241f97](https://github.com/asepharyana/GMW/commit/5241f9784aeda72095cd189e08f3aa1aec8e3d4b))
* **gateway:** DAVE-capable stream-watch video receive (Phase D) ([0ea76a8](https://github.com/asepharyana/GMW/commit/0ea76a8373827c7974198c04e1161e3d450b185a))
* **gateway:** describe image attachments with the vision model before moderation ([7519b80](https://github.com/asepharyana/GMW/commit/7519b808974a07bbe6cc870e421b7bee355419ae))
* **gateway:** detect pre-existing streamers on bot voice join ([87f1f8b](https://github.com/asepharyana/GMW/commit/87f1f8be8d269d61423a56be54268a847091f118))
* **gateway:** enable djs/voice debug logging on watch Networking ([b3e350d](https://github.com/asepharyana/GMW/commit/b3e350d40fefd548a5b9fe4152f82be1d9a09a76))
* **gateway:** hexdump+ssrc of watch UDP packets ([9606187](https://github.com/asepharyana/GMW/commit/9606187861d6dfe1a7dce14a346144141e438c71))
* **gateway:** implement separate Piscina pools for text and media analysis to optimize processing ([12cc956](https://github.com/asepharyana/GMW/commit/12cc9563294114c4fce21bd91620d686ae6d606a))
* **gateway:** Invidious fallback for YouTube 403 in screen share ([bd292fd](https://github.com/asepharyana/GMW/commit/bd292fdf3df64da27546da28560f73b3a85b3036))
* **gateway:** Jev (System One) as primary text moderator with LLM fallback ([#80](https://github.com/asepharyana/GMW/issues/80)) ([b9bba64](https://github.com/asepharyana/GMW/commit/b9bba643bdb9a1145f09366aaeef8298f8c46276))
* **gateway:** log full watch Networking state transitions ([4534b7a](https://github.com/asepharyana/GMW/commit/4534b7a17df33c0d3cc207340945cd8105091e83))
* **gateway:** persistent voice auto-reconnect — rejoin same channel after restart/reboot or unexpected drop ([7dfb403](https://github.com/asepharyana/GMW/commit/7dfb4035b708b7052bef29cc635ac64658aafac5))
* **gateway:** read YouTube cookies from BWS env (gmw_yt_downloader_cookies) fallback to on-disk file ([7a7f433](https://github.com/asepharyana/GMW/commit/7a7f4339882c04ba9a5fab5e786779fe1513b96d))
* **gateway:** record others' video (camera/screen share) — Phase A capture ([419946f](https://github.com/asepharyana/GMW/commit/419946f38e7715b288be0d1dbec36b6bbfee0959))
* **gateway:** record others' video via native selfbot watch/receive (Phase C) ([6738279](https://github.com/asepharyana/GMW/commit/6738279bade24c32990ec7503fde55a0dc84de14))
* **gateway:** refactor term extraction and scoring logic into textSignals.ts for reuse ([0e31aa0](https://github.com/asepharyana/GMW/commit/0e31aa06b873cc8fbcdbedf7d857f83791b6d718))
* **gateway:** remove Jev (System One) analyzer, restore LLM-only text moderation ([c7f53e4](https://github.com/asepharyana/GMW/commit/c7f53e4f7e49853d60c87a746ba67ee85d3abb4a))
* **gateway:** restore auto-delete enforcement, dead since the rewrite ([489e766](https://github.com/asepharyana/GMW/commit/489e7663dc7eb5ff4fc62be29c56a9be17ae8363)), closes [warn/hi#severity](https://github.com/warn/hi/issues/severity)
* **gateway:** restore Discord GoLive screenshare (dulu pernah ada, hilang saat split microservices) ([891c130](https://github.com/asepharyana/GMW/commit/891c1305f0b7c615a344b5a92046bf9e54d5dae8))
* **gateway:** skip NSFW channels, and make image descriptions actually reach the prompt ([8f978e5](https://github.com/asepharyana/GMW/commit/8f978e52510eb1e950d052525a4d313c2d251a00))
* **gateway:** split video recording into silence-based segments like voice ([4ec9685](https://github.com/asepharyana/GMW/commit/4ec96851949c519e18b86af24fb998cccb56a655))
* **gateway:** tinyfish web search as fallback when wikipedia misses ([5c133f7](https://github.com/asepharyana/GMW/commit/5c133f7302854c77c504635251117a7e94e9e9f6))
* **gateway:** weekly moderation digest via WEBHOOK_URLS ([#15](https://github.com/asepharyana/GMW/issues/15)) ([b784d6d](https://github.com/asepharyana/GMW/commit/b784d6d796d6d1453bc5e49132fe1c0714016c6a))
* **gateway:** YouTube cookies support for yt-dlp screen share + music ([84c5c36](https://github.com/asepharyana/GMW/commit/84c5c36672744d002d7b6b54b44d3d07eabe6887))
* **glossary:** implement term glossary for LLM moderation with caching and extraction logic ([f70a928](https://github.com/asepharyana/GMW/commit/f70a92880edb966f3ea2a3b78a807cea0f996a13))
* **glossary:** persist resolved definitions in Postgres + harden live SearXNG lookups ([d9f5592](https://github.com/asepharyana/GMW/commit/d9f5592e6e1843a55e3278121740a5f69d8cd379))
* **gmw:** moderation explainability + semantic message search ([1ae1907](https://github.com/asepharyana/GMW/commit/1ae19074eeb7923a45f661f589b3d8743eca43a0))
* **gmw:** public features [#2](https://github.com/asepharyana/GMW/issues/2)-[#6](https://github.com/asepharyana/GMW/issues/6) — live moderation feed, toxic topic trends, channel timeline, CSV export, activity heatmap ([9b3134d](https://github.com/asepharyana/GMW/commit/9b3134d7671ccb0ff86be928ff92c7a33b1ff17b))
* **gmw:** public features [#7](https://github.com/asepharyana/GMW/issues/7)-14 — scam domains, top channels, hourly heatmap, category drill-down, coverage stats, channel culture glossary, term KB, edit history ([00e8d68](https://github.com/asepharyana/GMW/commit/00e8d68ce572981a6841956d9ec51fad923824f1)), closes [#7-14](https://github.com/asepharyana/GMW/issues/7-14)
* **gmw:** route all LLM traffic through 9router ([ef7708b](https://github.com/asepharyana/GMW/commit/ef7708bf7d0f47aabde92e4d2d04351858690199))
* **ignore:** exclude channel 1323365288447574128 from capture ([1efa7b6](https://github.com/asepharyana/GMW/commit/1efa7b650551dd395ff2ad3afd8cce24716d2464))
* implement admin authentication overlay and API integration for secure access to voice and media controls ([05feb69](https://github.com/asepharyana/GMW/commit/05feb697f0bb0436a2b24148ed0bca35387cca9d))
* implement age restriction handling in message analysis and metadata ([10f4413](https://github.com/asepharyana/GMW/commit/10f44138bc194fe3bf29ce7b836001f37c847129))
* implement all real backend endpoints, Redis pub/sub bridge, and gateway command handler ([3b27094](https://github.com/asepharyana/GMW/commit/3b2709455e1aecfc4c73c04022aba72064da0922))
* implement backlog sync cooldown mechanism and update related tests ([61b07e4](https://github.com/asepharyana/GMW/commit/61b07e4b019105e6dbd4daf3dcf06dde22c3a8c7))
* implement full session recording with muxing support ([2744e70](https://github.com/asepharyana/GMW/commit/2744e7035b7b1ec22ea2187284bd26c73488ca9c))
* implement graceful shutdown process for bot ([673a063](https://github.com/asepharyana/GMW/commit/673a06376ca564b70fc014453e78d09006a22b62))
* implement local audio streaming with controls in voice components ([62d131c](https://github.com/asepharyana/GMW/commit/62d131cf147128236a0d80afcc6a2fd5f9273f5b))
* implement logging and retry mechanism with pino and p-retry ([3ae2815](https://github.com/asepharyana/GMW/commit/3ae28157a3ba2d8aeb07a5a8006fbedc51800688))
* implement media echo fix and YouTube screenshare design ([d50ce86](https://github.com/asepharyana/GMW/commit/d50ce8698f585e476ca484c24f332781c448deb3))
* implement moderation message capture system ([017efb0](https://github.com/asepharyana/GMW/commit/017efb0b867f44b38fc79852d5df9941c38af526))
* implement one-port WebSocket server with updated connection handling and configuration ([0e05673](https://github.com/asepharyana/GMW/commit/0e056732bc4873f73010932eb169640d03f7fc2e))
* implement Opus decoder runtime checks and add tests for decoder functionality ([220c3b9](https://github.com/asepharyana/GMW/commit/220c3b93d2650438a8fcc05a226aaf517963c0e0))
* implement Opus demuxing for browser streams, cache headers for playback, and enable microphone input in recorder ([c911b06](https://github.com/asepharyana/GMW/commit/c911b06b95edb4b9fd2c5ed32b8b83e4efe21510))
* implement RMS noise gate and enhance microphone capture settings for improved audio quality ([a5a794c](https://github.com/asepharyana/GMW/commit/a5a794c590993d28b8bdc6d90fd02ccd146a6ddc))
* implement robust JSON parsing and multimodal image capping ([dde8358](https://github.com/asepharyana/GMW/commit/dde8358736ca9778cc452e3f49630e71a35a1a06))
* implement selfbot workspace submodule ([bbd65d3](https://github.com/asepharyana/GMW/commit/bbd65d369ec4879e97a33e3691cd3602d9ca4b4b))
* implement session-level recording with self/bot audio filtering ([8e1f5ad](https://github.com/asepharyana/GMW/commit/8e1f5adaa4df321fb0bd91e59f87ea59897a2e82))
* implement shared UI state management with API endpoints for state retrieval and updates ([b36d038](https://github.com/asepharyana/GMW/commit/b36d038ebaa1ba9d6112f4e8c5ce3518a134524a))
* implement split text and voice selection in configuration and UI ([a97feb1](https://github.com/asepharyana/GMW/commit/a97feb1e2a9f5236e9ccc34cced9ad36e03f2a62))
* implement Tone.js for professional audio transmit and listen ([bc21233](https://github.com/asepharyana/GMW/commit/bc212333d8cbcb05a4d74afe8b8c987e12564dd7))
* implement vendor selfbot dependency modernization plan ([958a6d7](https://github.com/asepharyana/GMW/commit/958a6d7236cec4c10b5dc2a5bc8bbc0a85625abb))
* Implement video capture improvements and mobile navigation fixes ([b3418ad](https://github.com/asepharyana/GMW/commit/b3418ad799ffb5f2a659b363f62a07e0adfe9aa6))
* implement web-driven voice connection with guild/channel selection and API integration ([4dadcf3](https://github.com/asepharyana/GMW/commit/4dadcf38714129e037baa46c66aca240932e3055))
* implement WebCodecs Opus decode for browser listen ([25dbd84](https://github.com/asepharyana/GMW/commit/25dbd8413bf090fbaf76f9d2944035f4872b0777))
* **infra:** replace traefik path routing with nginx reverse proxy ([2b8d1ac](https://github.com/asepharyana/GMW/commit/2b8d1ac703034668e74c1277d2ac69862bf489e1))
* initialize database adapter on startup ([c5297da](https://github.com/asepharyana/GMW/commit/c5297da7951fafe1cf9220234416141da8bae10a))
* integrate message capture into bot startup ([738f5cf](https://github.com/asepharyana/GMW/commit/738f5cfbd6684f4028dc33e201340be1cae9f1a8))
* integrate NVIDIA Nemotron-3 Content Safety API for Indonesian badword detection ([8f6a35f](https://github.com/asepharyana/GMW/commit/8f6a35f591b98efca4604564f4bf8bf94b9aa9d9))
* **layout:** add theme script to prevent light mode flash during hydration ([192685e](https://github.com/asepharyana/GMW/commit/192685e1ce28a5b8635dd03afb306712fc704c45))
* **leptos:** API client with all endpoint functions ([aa20d1a](https://github.com/asepharyana/GMW/commit/aa20d1a633139ad243284c6900f3810b4d90aed0))
* **leptos:** app shell with auth gate and tab routing ([2520faa](https://github.com/asepharyana/GMW/commit/2520faad47cb580f4b54f1cfd7f6c18ef2a275cb))
* **leptos:** css design system with component classes and animations ([65804ac](https://github.com/asepharyana/GMW/commit/65804acacafeef86c427cca771eb29f6ef744c52))
* **leptos:** frontend crate scaffold with empty app ([c4c43ce](https://github.com/asepharyana/GMW/commit/c4c43ce9129fa1c45128c51a4a7e0e97066b73a8))
* **leptos:** integrate auth with API + WS auth gating ([bf36bf5](https://github.com/asepharyana/GMW/commit/bf36bf55fec5f5575dff0e9a27ebc36ce3fa1773))
* **leptos:** layout components -- Header, Sidebar, TabStrip, MobileTabBar ([5389c82](https://github.com/asepharyana/GMW/commit/5389c82f31a5d9782f7ef0f9c218bbf53487c0a0))
* **leptos:** messages module skeleton + use_messages hook ([9322434](https://github.com/asepharyana/GMW/commit/9322434daa83a7a4316a450c36ddea3b1b6aa318))
* **leptos:** Phase 4 Task 1 - voice/media control hooks ([c9bc5f5](https://github.com/asepharyana/GMW/commit/c9bc5f5b507e18121ed9d0db2b425f238feeaf52))
* **leptos:** Phase 4 Task 2 - ActiveSpeakers component ([d797b6b](https://github.com/asepharyana/GMW/commit/d797b6b4c5baac47de77f2b104a7006aaf65fdc1))
* **leptos:** Phase 4 Task 2 - VoiceConnectionCard component ([1cc04bd](https://github.com/asepharyana/GMW/commit/1cc04bda664cf4f383e02c91a857056da7752bcb))
* **leptos:** Phase 4 Task 3 - AudioVisualizer + MicLevelMeter components ([8a3ac78](https://github.com/asepharyana/GMW/commit/8a3ac78bde9141340948a88b3782dbb7ad03f656))
* **leptos:** Phase 4 Task 4 - NowPlaying, MusicSubPanel, ScreenSubPanel ([1d7a433](https://github.com/asepharyana/GMW/commit/1d7a433b3ca7760bdf4ad0c1d770b10fb7a74435))
* **leptos:** Phase 4 Task 5 - RecordingsSubPanel + WaveformPlayer ([aaa8faa](https://github.com/asepharyana/GMW/commit/aaa8faad55e9ac3cd869e9fcdc8e49ec91d607eb))
* **leptos:** Phase 4 Task 6 - PCM audio playback + mic transmit hooks ([ca89dd7](https://github.com/asepharyana/GMW/commit/ca89dd7a03979638c0e3a637901497d49f835de3))
* **leptos:** Phase 4 Task 7 - LivePanel composition + app.rs wiring ([52d53fc](https://github.com/asepharyana/GMW/commit/52d53fc7f75fc5ce5f49f222e408fe5e897dd911))
* **leptos:** Phase 5 dashboard feature ([8a2e914](https://github.com/asepharyana/GMW/commit/8a2e914f08f3287b1ee54a109e4a535284faecc9))
* **leptos:** Phase 6 polish components ([5216f22](https://github.com/asepharyana/GMW/commit/5216f2204e230a48efc904748cfb41f518be2a6e))
* **leptos:** UI primitives — Button, Badge, Card ([2b51414](https://github.com/asepharyana/GMW/commit/2b514142e6c226bb40dd2ad904b9be93135b1378))
* **leptos:** UI primitives — Input, Select, Tabs, ScrollArea, Toast ([b9e3a25](https://github.com/asepharyana/GMW/commit/b9e3a255bb9e94d0339279828dbb7df34cfa64b9))
* **leptos:** UI primitives — Skeleton, StatusBadge, EmptyState, Modal ([5832ca7](https://github.com/asepharyana/GMW/commit/5832ca7cd45af609b9377ed74b965289938cbdfe))
* **leptos:** WebSocket singleton with event dispatch ([20ef844](https://github.com/asepharyana/GMW/commit/20ef8446827f57dbe5cc5aa4edc6446dcf096fd3))
* **llm:** add disableThinking option for faster LLM analysis and update config ([7ebee75](https://github.com/asepharyana/GMW/commit/7ebee7559d9f161bde71d054a13661c03c6f7cac))
* **logging:** add error serialization and log metadata formatting ([480bcff](https://github.com/asepharyana/GMW/commit/480bcff5e21e43a59e8e5cbce2d6a8f7b24f88ff))
* **logging:** Implement structured logging across the frontend ([e3228af](https://github.com/asepharyana/GMW/commit/e3228af19677401f180e4368024a8cff45e3e801))
* lower auto-delete confidence threshold to 0.50, add allowed severities to defaults ([202ea31](https://github.com/asepharyana/GMW/commit/202ea311a52ba9d9334dc1c01b2c76560bdfcf3e))
* make analytics real-time via WebSocket-triggered refresh ([9a7b8f5](https://github.com/asepharyana/GMW/commit/9a7b8f569db7bd04c1745240ec7e9eca71b3d29c))
* **mascot-chat:** implement LLM-based response generation ([ee50afb](https://github.com/asepharyana/GMW/commit/ee50afb1c1c6f3f845f60f15a0fcde0ecbf7895e))
* **mascot:** add AI-powered chat insights to sidebar mascot with useMascotSummary hook ([9f454b5](https://github.com/asepharyana/GMW/commit/9f454b57bb02fde70fa3ea75c37f7f8834ec018c))
* **mascot:** add interactive chatbot with intelligent responses ([99190a8](https://github.com/asepharyana/GMW/commit/99190a830a4ca429062faba2e4729f9ff2170310))
* **mascot:** integrate mascot chatbot with AI-powered responses in sidebar ([84d1b55](https://github.com/asepharyana/GMW/commit/84d1b551139ad50e673c7ebb4c8b7d04c5fafd68))
* **media:** default music volume 30% instead of 100% ([62ffb67](https://github.com/asepharyana/GMW/commit/62ffb676f97b4dc021f86642800f5717f147a61f))
* **media:** loop mode + high-quality OggOpus music playback ([18dd6a5](https://github.com/asepharyana/GMW/commit/18dd6a56ba6cca0df2b6ffc1f11804dfd7a9c7c2)), closes [hi#quality](https://github.com/hi/issues/quality)
* merge Voice, Media, and Recordings into unified Live panel ([9019e24](https://github.com/asepharyana/GMW/commit/9019e2426327303eaf663caa39328e862db5f515))
* merge warn and flagged messages into one review panel ([9ff1261](https://github.com/asepharyana/GMW/commit/9ff1261239e9737cc121a6a476eb56cd6f3469b9))
* **message-capture:** add bot exclusion logic for message capture ([66c33a2](https://github.com/asepharyana/GMW/commit/66c33a2657e878c56044f941a80832f4c4abd275))
* **messages:** add text channel filtering for message browser ([79c2e31](https://github.com/asepharyana/GMW/commit/79c2e31b179a438491958ba3658c122aa0d87551))
* **messages:** enhance message and edit history with channel names and content diffs ([cacebfd](https://github.com/asepharyana/GMW/commit/cacebfd94e6eb6634c6e1a5de16bf2b36ca5888d))
* **messages:** enhance message rendering with metadata parsing and inline image support ([e813914](https://github.com/asepharyana/GMW/commit/e81391484b2fbc1e7b0da33afefcbca16ce1df6b))
* **messages:** group message feed by channel and thread sections ([198d5a6](https://github.com/asepharyana/GMW/commit/198d5a632985fb4b57208170d2ed2d4df834660b))
* **messages:** show AI analysis always expanded without toggle ([acf6c93](https://github.com/asepharyana/GMW/commit/acf6c931e0e82fafde70daa848c52498dff9eb38))
* **messages:** show channel and thread location context in message cards ([71801b7](https://github.com/asepharyana/GMW/commit/71801b7f77a863794d8073a60f7b27fc4eeb5735))
* **messages:** stream history one-message-per-WS-frame instead of 50-row batch ([0cb0b82](https://github.com/asepharyana/GMW/commit/0cb0b82fb1a7354732954689edcd6efe34ff1655))
* migrate and redesign dashboard to modern React ([82025a1](https://github.com/asepharyana/GMW/commit/82025a19b215e731c92e4502416e42c40f35a297))
* migrate Leptos frontend to Next.js 16 (React 19) ([5e01ec0](https://github.com/asepharyana/GMW/commit/5e01ec08062efa46dc1d7af3f3bfb68ba1fcfc6c))
* **moderation:** add additional channel to skip in message capture logic ([c30785a](https://github.com/asepharyana/GMW/commit/c30785a9782aa7d9009c48979d581c49b9af358d))
* **moderation:** add support for vision model in moderation analysis ([34c4e3e](https://github.com/asepharyana/GMW/commit/34c4e3e0175f239774a473ad0865f4d64b449e59))
* **moderation:** auto-delete flagged messages ([7da8338](https://github.com/asepharyana/GMW/commit/7da83387eeda285c9df1e3457760a0b638bc452b))
* **moderation:** enhance attachment handling and AI analysis integration ([7eb0160](https://github.com/asepharyana/GMW/commit/7eb01606b787e49fbd339744859874e7c3a90244))
* **moderation:** enhance Indonesian slang lexicon with additional profanity normalization and expand badword detection logic ([b938420](https://github.com/asepharyana/GMW/commit/b938420eb3b8acee2145a513a7b93625ac139995))
* **moderation:** enhance Indonesian slang lexicon with profanity normalization ([81606f4](https://github.com/asepharyana/GMW/commit/81606f49a5ef9abb5a9750a36c711d91ed064d6a))
* **moderation:** enhance JSON extraction and validation in moderation analysis ([834b19b](https://github.com/asepharyana/GMW/commit/834b19b1aea68f1a536be9b61b8edbb7156f7d57))
* **moderation:** enhance media analysis handling and integrate image evidence ([649283a](https://github.com/asepharyana/GMW/commit/649283a3bcafd6a22272c246daa3b60309202674))
* **moderation:** enhance media analysis with separate handling for images and text ([331076a](https://github.com/asepharyana/GMW/commit/331076a540a32cc1af170c5c2713a27e3c096e87))
* **moderation:** enhance media evidence handling and deferral analysis rejection ([2b1c436](https://github.com/asepharyana/GMW/commit/2b1c436b3e6476f4422462d865401d78f71f1319))
* **moderation:** enhance message capture and storage with thread support ([d55b56c](https://github.com/asepharyana/GMW/commit/d55b56c8979d39a6de081d6d37b21b7f334f6ccf))
* **moderation:** exempt individual threads from AI analysis ([359307a](https://github.com/asepharyana/GMW/commit/359307a9a7c8b339a66346a9eb02be41bb85729e))
* **moderation:** fetch and analyze URLs (images and web text) from messages ([441ff5a](https://github.com/asepharyana/GMW/commit/441ff5a0ed6b994b88db8981c32a4b2925931019))
* **moderation:** ground the model in Hindsight memory ([7c7a9b6](https://github.com/asepharyana/GMW/commit/7c7a9b684f8b9dc4f53c142cb9f41108cb4edd77))
* **moderation:** implement backlog message synchronization and enhance message metadata handling ([0b8111d](https://github.com/asepharyana/GMW/commit/0b8111de8116703c30a9ea8cc6ace06ba3e0b80a))
* **moderation:** implement media analysis caching with deterministic keys and database integration ([47e7e8e](https://github.com/asepharyana/GMW/commit/47e7e8e5499097a915776ba795328ab26072186c))
* **moderation:** implement per-word analysis caching for improved performance ([7e58741](https://github.com/asepharyana/GMW/commit/7e58741b5c71c6c76e1b9a8f11e585822067d896))
* **moderation:** improve message analysis scheduling and update moderation prompt structure ([c1c3c99](https://github.com/asepharyana/GMW/commit/c1c3c9968615253c25f37161a5e739a77f28e854))
* **moderation:** Indonesian slang normalizer and false-positive prevention ([fb09ac8](https://github.com/asepharyana/GMW/commit/fb09ac81c5c3074f1daec1d4dbfd5fdc25fea584))
* **moderation:** let the model name the action, with evidence as the override ([9866ae1](https://github.com/asepharyana/GMW/commit/9866ae1060b58482932e3659769e0d962e56453f))
* **moderation:** normalize JSON response handling and enhance test coverage for moderation analysis ([5588ece](https://github.com/asepharyana/GMW/commit/5588ece6c7dac454ff9f235e495f0b540689d9ef))
* **moderation:** refactor word analysis caching to text analysis caching with improved context handling ([d63e34d](https://github.com/asepharyana/GMW/commit/d63e34d259c15a3bf059373ea03cd3d65dc4df25))
* **moderation:** skip AI analysis for music bots via AI_SKIP_ANALYSIS_USER_IDS ([023217b](https://github.com/asepharyana/GMW/commit/023217b260e5f272dcd1a36f84b77994cb1e91d9))
* **moderation:** skip message capture for specific channels in shouldCaptureMessageLocation ([394bd5a](https://github.com/asepharyana/GMW/commit/394bd5a4718bbed29e038a8d17230935ccf50a06))
* **moderation:** terminal `skipped` state for channels exempt from analysis ([43e05cf](https://github.com/asepharyana/GMW/commit/43e05cfba41a44ef8d5e4d0484c6cbc91bbcfc1a))
* **moderation:** two-tier batch+individual fallback pipeline ([5925c11](https://github.com/asepharyana/GMW/commit/5925c11c54154cc2b570586073714ec4573c9959))
* **moderation:** update auto-delete logic to include 'warn' status for message eligibility ([6eb83b8](https://github.com/asepharyana/GMW/commit/6eb83b864f08e4a07c0f067fb8b0e124ffb092cb))
* **moderation:** update lexicon to include sexual deviation topics and clarify analysis guidelines ([d03244a](https://github.com/asepharyana/GMW/commit/d03244a0aef08b3a2784d3c5477787f5e9415ade))
* multimodal video detection + reply/forward/crosspost + batch optimization ([f502918](https://github.com/asepharyana/GMW/commit/f502918b2719867bc0db88a2436a84b2e43b958a))
* Nix build + CI untuk GMW (3 services) ([e4e0a92](https://github.com/asepharyana/GMW/commit/e4e0a92fe0217989808c4ababddd338aeaabfb73))
* **observability:** trace every message from capture to verdict ([fae3704](https://github.com/asepharyana/GMW/commit/fae3704d8c8920460260924fe963296d4b92110e))
* prepare media resolver source kinds ([6aeabc6](https://github.com/asepharyana/GMW/commit/6aeabc690f603a08ecb771e56b65ef280f67394f))
* prevent recording of audio from bot users ([8b33af8](https://github.com/asepharyana/GMW/commit/8b33af8286cdbeecd7a00c0d2aed2622ed5e59cb))
* real guild/channel names from Discord + remove selectors in Messages/Analytics ([5f419a6](https://github.com/asepharyana/GMW/commit/5f419a6f0f4118891038ae50610e1c30650b0ec4))
* rebrand to GMW — Discord Moderation Watcher ([fed9f39](https://github.com/asepharyana/GMW/commit/fed9f39bd96337b5b6b186f6035afbab2050f6b9))
* **recordings:** add RecordingsPanel component for displaying voice recordings ([8884e29](https://github.com/asepharyana/GMW/commit/8884e29ce75c5694faef85cd373bdee735ce2d2f))
* redesign dashboard messages UI with better sticker/image display and AI filtering ([c213300](https://github.com/asepharyana/GMW/commit/c2133008001481a034f270fa707fdc03b2b64647))
* redesign mobile bottom nav with glass styling ([7b517c3](https://github.com/asepharyana/GMW/commit/7b517c388f5c97211c3312b1ea6baf342e1c0ff8))
* redesign UI and overhaul audio processing for Discord Gateway v4 ([ad7dcde](https://github.com/asepharyana/GMW/commit/ad7dcde47c86e1b238174f2b55ca6a083ffdc0c6))
* **redis:** integrate Redis for job queue management and persistent storage ([d1ef036](https://github.com/asepharyana/GMW/commit/d1ef036358b33f4eea32983821df7dda0daaa029))
* refactor database access in analyticsStore to use executeAll and executeGet for improved query handling ([c9e79c8](https://github.com/asepharyana/GMW/commit/c9e79c8c7cb3de50beda0d8717853a89810008b1))
* refactor screen share controller to use Streamer for session management and simplify stream handling ([6de5342](https://github.com/asepharyana/GMW/commit/6de5342703421979d939c935e3d2aa684526ad58))
* remove image handling and update related UI elements for streamlined moderation experience ([251a176](https://github.com/asepharyana/GMW/commit/251a176b2b1c72c004e868149e6e444f708b0825))
* remove obsolete optimization specs and implement various improvements ([2e2e27c](https://github.com/asepharyana/GMW/commit/2e2e27c26b5d9d3232abc4553776c5ec07c16da9))
* remove OpenAI moderation configuration and update AI analysis logic ([6e20360](https://github.com/asepharyana/GMW/commit/6e203604eccd0a51c4dc384a9222f59f1253b931))
* remove outdated design documents for AeroNet Visualization, Nexus Capital Render, and Summit Cloud Migration Platform ([5ba891e](https://github.com/asepharyana/GMW/commit/5ba891ecfb9bb2e8db86cdaca2955b5a25cca69d))
* replace corrections/tuner with dashboard module ([30f8d7c](https://github.com/asepharyana/GMW/commit/30f8d7cce3d674f7a4b76da58baa079b3d75a66c))
* replace ScriptProcessorNode with AudioWorkletNode for transmit ([bd8e5b7](https://github.com/asepharyana/GMW/commit/bd8e5b78d8b963040048a527455b49eaa1e497d5))
* resolve media music sources ([93134a9](https://github.com/asepharyana/GMW/commit/93134a9793a02007ccb5aea1a7767e6e9cd42f73))
* resolve youtube search and spotify media ([c954cc0](https://github.com/asepharyana/GMW/commit/c954cc0406e3c8bcb15a3d7890b1c1809f26318c))
* rewrite dashboard as Ops Center with stats, live, and activity tabs ([826dfcd](https://github.com/asepharyana/GMW/commit/826dfcd56cbb80c75a2032f34af2ed9cb9b42714))
* rewrite dashboard layout with top nav, hidden sidebar, mascot, mini-player ([a7cc70b](https://github.com/asepharyana/GMW/commit/a7cc70b5a3def78f0c3bb1f9bbf4ceb112dcf0f2))
* rewrite messages page with split-pane layout, sub-nav, and search overlay ([5033161](https://github.com/asepharyana/GMW/commit/5033161567201159d6abf3e3c10b5e2cca6f3213))
* rewrite settings page with glass cards and sub-nav tabs ([2b06d82](https://github.com/asepharyana/GMW/commit/2b06d824500c580e23b72efff3982dc98e861cc4))
* **rtp-capture:** add two-peer RTP capture test for H264 frame transmission ([00fc852](https://github.com/asepharyana/GMW/commit/00fc852a329503009c93cabbbd7be13d1031bb66))
* scaffold react dashboard ([71a2808](https://github.com/asepharyana/GMW/commit/71a28085d208f3be4fbc1f4c961e4f6963b57758))
* search ALL messages via SearXNG + Redis cache dedup ([dfabdc8](https://github.com/asepharyana/GMW/commit/dfabdc85cd3814e79c492066f672781f03e7e09f))
* SearXNG search enrichment for moderation ([18ee8a3](https://github.com/asepharyana/GMW/commit/18ee8a35d2b64d5b9016c58d1e4ecacae4ffbd7c))
* **security:** require a token for the two write procedures ([a4c1f2b](https://github.com/asepharyana/GMW/commit/a4c1f2b79ecb78a291660637aed171e60f584ab7))
* separate music and screen share UI in media player ([3c7d722](https://github.com/asepharyana/GMW/commit/3c7d7229737bbcdba59df831dda2e9cf081c7c7f))
* serve React dashboard from public/app when available ([196ca1b](https://github.com/asepharyana/GMW/commit/196ca1b7848b87e022a1a05b60554df894dc72b6))
* **shared:** reorder AppError constructor to (message, code, status), add singleton logger, retry and TTL cache utilities ([2d79d8a](https://github.com/asepharyana/GMW/commit/2d79d8aefd59aad605c9594102506b51d9db138c))
* split text and voice channel selection ([ed438e6](https://github.com/asepharyana/GMW/commit/ed438e6fc0e00b9d34d7674452becc1df4c006e6))
* surface AI analysis duration across gateway, backend, and FE ([6244e30](https://github.com/asepharyana/GMW/commit/6244e307a365d253d08f0a40079571f98aefd807))
* **system:** implement graceful shutdown and expand websocket events ([7108f6b](https://github.com/asepharyana/GMW/commit/7108f6bb47d084d392952c8c80315afb39c3b494))
* **text-cache:** resolve cache version from real GitHub API, no static env or dummy ([e5673c2](https://github.com/asepharyana/GMW/commit/e5673c2bbd7232cca742e904883daf8f7b61555b))
* **thread-discovery:** implement separate endpoint for fetching threads and update channel loading logic ([95cb8b8](https://github.com/asepharyana/GMW/commit/95cb8b837aa2fe958f7f03b230d2305248f9a6c6))
* **ui:** add "analytics" tab to activeTabs and defaultSharedUIState ([9ed50bc](https://github.com/asepharyana/GMW/commit/9ed50bc8ed434fea7332b7e90422394c8caeffcf))
* **ui:** add Adaptive Prompt Tuner tab with correction submission UI ([7f3eb7b](https://github.com/asepharyana/GMW/commit/7f3eb7b9ac2a208c646c86b922d25e9027f71e5c))
* **ui:** overhaul frontend with IMPHNEN visual identity ([5c00c9f](https://github.com/asepharyana/GMW/commit/5c00c9f60b0a312e7b4f57191825cbf7bf6a6faa)), closes [FFB7C5/#FCA5A5](https://github.com/asepharyana/GMW/issues/FCA5A5)
* update application initialization for drizzle ([9ff0f0b](https://github.com/asepharyana/GMW/commit/9ff0f0bedea8290fe65b11117b098b6112ef2b88))
* update backlog sync logic to queue requests and adjust response structure ([7390123](https://github.com/asepharyana/GMW/commit/73901231c35c7c44c7c5fbf64d4e155dc35ff6c8))
* update components and hooks to use get_untracked for improved performance ([27e9295](https://github.com/asepharyana/GMW/commit/27e929580e45fec1e85c5e78b6cc81f0bd610fe1))
* update dependabot config ([0972428](https://github.com/asepharyana/GMW/commit/09724287cb6f5920a8514410d15e68e6aefee8bb))
* update dependencies and improve dashboard functionality ([0a6a9fd](https://github.com/asepharyana/GMW/commit/0a6a9fd982eb7308ae8175768f46ec980a0dfad8))
* update media input guidance ([5abe5cc](https://github.com/asepharyana/GMW/commit/5abe5cc39f1216fa2a0455e58198d85aa79b330e))
* update navigation config -- remove search link, add recordings ([f4299ae](https://github.com/asepharyana/GMW/commit/f4299aea9f8f2ecdc0517157b70f58585823d949))
* update root layout with new fonts and redirect to dashboard ([460acbc](https://github.com/asepharyana/GMW/commit/460acbc72b9e7d6ae7c0a3db4c18eb0c9282aabd))
* upgrade frontend deps — leptos 0.9.0-alpha, leptos-use 0.19, trunk 0.22.0-beta.1 ([9614546](https://github.com/asepharyana/GMW/commit/96145462433f7966f1c9f78cf23b1e490d06b699))
* vendor Discord video stream workspace ([12fdc71](https://github.com/asepharyana/GMW/commit/12fdc713d92df92f6eb37a70b8ed74ef4ad64b73))
* **vision:** route multimodal analysis to dedicated NVIDIA direct endpoint ([bcb563e](https://github.com/asepharyana/GMW/commit/bcb563ea7f2faa2729427553e71d715dfd19f5fc))
* **voice:** add voice transmit functionality for real-time audio streaming ([f74252f](https://github.com/asepharyana/GMW/commit/f74252f594f725fdb61d8e70a8800bee9f1f6e5d))
* **voice:** auto-detect speech language for transcription (drop forced 'en') ([a3a91aa](https://github.com/asepharyana/GMW/commit/a3a91aa2ce6aedb1225f1548909427f620cfd517))
* **voice:** fork @discordjs/voice with video receive support ([7bfdf9c](https://github.com/asepharyana/GMW/commit/7bfdf9c85c19f731c002b3f5589c57fecd36c489))
* **voice:** implement full voice transmit (Browser → Discord) ([314d2ba](https://github.com/asepharyana/GMW/commit/314d2baec44be229179e011a03035ab86161d07d))
* **voice:** implement stale speaker management and clear functionality ([4f4f927](https://github.com/asepharyana/GMW/commit/4f4f92706cc330921cad619a33acd33f9ffd1c8d))
* wire media playback into webserver ([06b6db7](https://github.com/asepharyana/GMW/commit/06b6db703c68b3e392986a5a49d5dc04fe9dda4f))


### Performance Improvements

* **ai-moderation:** compact system prompt + memoize build + hoist vision pass ([d68f6b6](https://github.com/asepharyana/GMW/commit/d68f6b653ad24de8dd1f887d1ba89751bcd9ae10))
* **ai-moderation:** drop personal user-profile descriptions from context ([aa280c4](https://github.com/asepharyana/GMW/commit/aa280c48b72c5c0939a52525516c04dd80624b0a))
* **ai-moderation:** dual-key write-back — clean verdict ikut di-cache global ([ccf3fa2](https://github.com/asepharyana/GMW/commit/ccf3fa260e825435b1b9d06633d34bd691dd24bf))
* **ai-moderation:** naikkan cache hit dgn guard akurasi ([1accfd9](https://github.com/asepharyana/GMW/commit/1accfd9390137ccf4f6a2b98e92568aed07b8fbc))
* **ai-moderation:** pack more messages per LLM request (fewer API calls when busy) ([4cf5b87](https://github.com/asepharyana/GMW/commit/4cf5b87f2b8d1dec7d8a1a13d724b259b8dd8ff3))
* **ai-moderation:** remove per-user reputation from analysis context ([2825250](https://github.com/asepharyana/GMW/commit/2825250804235e9ac08b1e60927605702115f91a))
* **ai-moderation:** speed up analysis queue (ramai + sepi) ([0dff777](https://github.com/asepharyana/GMW/commit/0dff7770a1cc4327f17c68070e91bc8fd75becb7))
* **ai:** kontiguitas batch budget + max_tokens dinamis + urutan kronologis RETURNING ([16becd5](https://github.com/asepharyana/GMW/commit/16becd53405980dd74e981cf1b9022acaca9f64f))
* **automod:** compress prompts ~40% + semantic cache via AI_LLM_EMBEDDING_MODEL ([1249ae8](https://github.com/asepharyana/GMW/commit/1249ae81d8617cdb6bf3ad579aad0a2eb69c5fcc))
* **backend:** parallelize getMessageById DB queries + drop unused indexes ([5fc3cf8](https://github.com/asepharyana/GMW/commit/5fc3cf86d59598535b7f0adfddd4b3df1e2d8209))
* **discord-gateway:** add tiktoken token counting, vision LRU cache, PromptMode few-shot splits, and Piscina maxThreads config ([774472b](https://github.com/asepharyana/GMW/commit/774472b6ba7f79bc707be70534bedc023804b351))
* **discord-gateway:** parallelize all media downloads into single Promise.all batch ([aac80e5](https://github.com/asepharyana/GMW/commit/aac80e569f1dd0dfe4cab118ef3705c344515aa2))
* **discord-gateway:** start AI moderation analysis immediately, running attachment uploads in parallel instead of blocking ([6d2da7c](https://github.com/asepharyana/GMW/commit/6d2da7ce1d6ab4f2a12d9c6dae6f273d71c50c83))
* **gateway:** hoist correctedExamples query out of retry closure ([a3e5a8c](https://github.com/asepharyana/GMW/commit/a3e5a8c1b9267dc84ab934df5487e6a577579004))
* **gateway:** retry transient attachment + wikipedia failures ([9685fa0](https://github.com/asepharyana/GMW/commit/9685fa02be2ac71353e175b50fb30375ee018edc))
* **gmw-ai:** cache-hit optimization — bare-key Qdrant upsert + hit_count bump ([796c639](https://github.com/asepharyana/GMW/commit/796c6390ac91a64a822e1b5db52366bfe34e4e3a))
* **golive/spike:** binding addTrack + TS port of [@dank074](https://github.com/dank074) media stack ([9ae230d](https://github.com/asepharyana/GMW/commit/9ae230d04765973bbbc5a15e738e5002d38bef72))
* **golive:** drop @dank074/discord-video-stream — node_modules 1.5GB → 423MB ([9109d3c](https://github.com/asepharyana/GMW/commit/9109d3c89813aaa8f41c8f5949e71c1816dc7dcd))
* **golive:** ffmpeg-spawn demuxer (no node-av) + E2E pipeline tests ([9139e22](https://github.com/asepharyana/GMW/commit/9139e225f48689bef53da7cb24e80b240de2111c))
* hapus semua cooldown/backoff delay — retry tanpa bottleneck ([64643bb](https://github.com/asepharyana/GMW/commit/64643bb066fd58a98e5956d32e7d47c226ef145a))
* maximize AI batches by token budget ([81bb9cc](https://github.com/asepharyana/GMW/commit/81bb9cc6ab418d852c24437a80c0794254107e72))
* **nix:** prune devDependencies from shipped node_modules ([0792ff4](https://github.com/asepharyana/GMW/commit/0792ff4dc022a6143865412ede6977751c344d25))
* optimasi rule moderasi — hapus redundansi di SYSTEM_RULES + OUTPUT_INSTRUCTIONS ([df69b3f](https://github.com/asepharyana/GMW/commit/df69b3f05d558026178bfa1edae2ab0c87a9ae6c))
* optimize Docker images - backend 294MB, gateway 1.89GB ([0c6e18d](https://github.com/asepharyana/GMW/commit/0c6e18db77921ea126637b4695727777f61c6987))
* parallelize backlog sync with concurrency limit ([54534fe](https://github.com/asepharyana/GMW/commit/54534fe84cf802b7f4f470c91c38d2ff91134cce))
* tune selfbot runtime defaults ([2c58e44](https://github.com/asepharyana/GMW/commit/2c58e44c67752a82cfa730757a2522a8d82f7a26))
* **voice:** reduce transmit latency ([7b74061](https://github.com/asepharyana/GMW/commit/7b7406178876652b5320116625218f5e90a27803))


### Reverts

* **frontend:** kembalikan shell usable — hapus total eksperimen constellation (three/d3-force dihapus) ([eda5c75](https://github.com/asepharyana/GMW/commit/eda5c752b70982805e599787ffd82df8a535f413))
* **gateway:** source defaults kembali ke imrnes (100.121.180.82) — outage usai ([ccfdbc8](https://github.com/asepharyana/GMW/commit/ccfdbc860ee859ac6fc2b362f223b409115d2e10))
* simplify listen to PCM-only, remove WebCodecs complexity ([0f30a4a](https://github.com/asepharyana/GMW/commit/0f30a4aa675f144a248cf8e63c7fd03cde7fca9b))
* **voice:** restore working transmit pipeline ([d0d9e16](https://github.com/asepharyana/GMW/commit/d0d9e1669e14c8a888dee632ae8286b87f1da95c))

# Changelog

All notable changes to gmw are documented here.
Versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
and are derived automatically from
[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/).
