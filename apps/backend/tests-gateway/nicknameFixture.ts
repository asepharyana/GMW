/**
 * Nickname analysis is its own LLM call, so every scripted gateway must answer it.
 *
 * The worker now runs a SEPARATE pass over the names a batch carries
 * (`NICKNAME_SYSTEM_PROMPT`, cached per member) before it judges message
 * content. A fixture that returns its scripted message verdict for ANY request
 * therefore hands that verdict to the nickname pass, which then consumes the
 * script it was meant for — and the content call receives the *next* thing in
 * the fixture's sequence, or nothing at all.
 *
 * That is not a hypothetical: seven DB-backed test files failed in CI (and only
 * in CI, because they skip without a database) with assertions like "expected
 * 'Analisis nama berikut. Kembalikan satu results per message_id.' to contain
 * <channel topic>". The prompt under test was the NICKNAME prompt, not the
 * moderation prompt.
 *
 * So: a fixture's `complete()` should call `nicknameFixtureVerdict(req)` first
 * and return it when it is non-null, BEFORE it records or scripts anything.
 *
 * The returned verdict is always `clean`, which is what these fixtures want —
 * they are testing capture→prompt wiring, not nickname policy. A file that
 * tests nickname behaviour must script its own answer instead.
 */

import type { LlmRequest } from "../src/plugins/ai-moderation/index.js"
import { NICKNAME_SYSTEM_PROMPT } from "../src/plugins/ai-moderation/index.js"

/**
 * A clean nickname verdict for every `<nickname message_id="…">` in `req.user`,
 * or `null` when this request is not the nickname pass.
 *
 * Returning `null` (rather than `""`) is deliberate: the caller must be able to
 * tell "not mine" from "an answer", so a fixture cannot silently swallow a real
 * moderation request by returning an empty string.
 */
export function nicknameFixtureVerdict(
	req: LlmRequest,
	options: { deleted?: boolean; analysis?: string } = {},
): string | null {
	if (req.system !== NICKNAME_SYSTEM_PROMPT) return null
	const ids = [...req.user.matchAll(/<nickname message_id="([^"]+)"/g)].map(
		(m) => m[1],
	)
	const deleted = options.deleted ?? false
	return JSON.stringify({
		results: ids.map((id) => ({
			message_id: id,
			status: deleted ? "deleted" : "clean",
			action: deleted ? "reset_nickname" : "clean",
			flags: deleted ? ["offensive_nickname"] : [],
			categories: deleted ? ["offensive_nickname"] : [],
			confidence: 0.95,
			score: deleted ? 0.9 : 0,
			analysis:
				options.analysis ??
				(deleted
					? "Nama mengandung hinaan."
					: "Nama biasa, tanpa kata kasar atau promosi."),
			evidence: [],
		})),
	})
}
