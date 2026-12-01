import { type SQL, sql } from "drizzle-orm"
import { decodeCursor } from "../utils/pagination.js"

/**
 * Build a Drizzle cursor condition expression.
 *
 * Used in WHERE clauses:
 * `(created_at < cursor.created_at OR (created_at = cursor.created_at AND id < cursor.id))`
 *
 * Returns the SQL expression or undefined when cursor is absent.
 *
 * SQL cursor construction belongs to the database adapter. Encoding and
 * decoding remain pure string operations in `core/utils/pagination.ts`, so
 * consumers of those helpers do not need to load the ORM.
 */
export function buildCursorCondition(
	created_at_col: SQL | unknown,
	id_col: SQL | unknown,
	cursor?: string,
): SQL | undefined {
	const data = decodeCursor(cursor)
	if (!data) {
		// Older clients still hold timestamp-only tokens. Keep accepting those
		// while all newly issued tokens include the id tiebreaker.
		if (cursor?.trim() && Number.isFinite(Number(cursor))) {
			return sql`${created_at_col} < ${Number(cursor)}`
		}
		return undefined
	}
	return sql`(${created_at_col} < ${data.created_at} or (${created_at_col} = ${data.created_at} and ${id_col} < ${data.id}))`
}
