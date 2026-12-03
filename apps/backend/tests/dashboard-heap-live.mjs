/**
 * Measure the heap cost of the two dashboard read paths against the live
 * database.
 *
 * This is the evidence for the fix: the old path read every `messages` row into
 * the process and reduced it in JS, and that is what aborted the backend with
 * `Reached heap limit` (peak 618-636 MB against a 560 MB V8 ceiling) — which in
 * turn made Caddy answer 502 on `/ws` for the length of every restart.
 *
 * Run on the host with DATABASE_URL set:
 *   node apps/backend/tests/dashboard-heap-live.mjs
 */
import pg from "pg"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })

const heapMb = () => Math.round(process.memoryUsage().heapUsed / 1048576)

async function measure(label, fn) {
	global.gc?.()
	const before = heapMb()
	const started = Date.now()
	const rows = await fn()
	global.gc?.()
	const after = heapMb()
	console.log(
		`${label.padEnd(28)} rows=${String(rows).padStart(6)}  ` +
			`heap=${String(before).padStart(4)}->${String(after).padStart(4)} MB  ` +
			`+${String(after - before).padStart(4)} MB  ${Date.now() - started}ms`,
	)
}

// --- OLD path: what shipped before the fix -------------------------------
await measure("OLD leaderboards (flat)", async () => {
	const { rows } = await pool.query(
		`SELECT user_id, username, channel_id, metadata, m.created_at, status AS verdict_status
       FROM messages m LEFT JOIN verdicts v ON v.message_id = m.id
      ORDER BY m.created_at DESC`,
	)
	// Touch every row the way the JS reduction did, so the strings are really
	// materialised rather than left as lazy slices.
	let acc = 0
	for (const r of rows)
		acc += (r.metadata?.length ?? 0) + (r.username?.length ?? 0)
	return rows.length + (acc > 0 ? 0 : 0)
})

await measure("OLD top_channels (flat)", async () => {
	const { rows } = await pool.query(
		`SELECT channel_id, metadata FROM messages WHERE metadata IS NOT NULL`,
	)
	let acc = 0
	for (const r of rows) acc += r.metadata?.length ?? 0
	return rows.length + (acc > 0 ? 0 : 0)
})

// --- NEW path: what the fix does ----------------------------------------
await measure("NEW leaderboards (users)", async () => {
	const { rows } = await pool.query(
		`SELECT m.user_id,
            (array_agg(m.username ORDER BY m.created_at DESC))[1] AS username,
            count(*)::int AS total,
            count(*) FILTER (WHERE v.status = 'deleted')::int AS deleted
       FROM messages m LEFT JOIN verdicts v ON v.message_id = m.id
      GROUP BY m.user_id`,
	)
	return rows.length
})

await measure("NEW leaderboards (channels)", async () => {
	const { rows } = await pool.query(
		`SELECT m.channel_id,
            (SELECT m2.metadata FROM messages m2 WHERE m2.channel_id = m.channel_id
              ORDER BY m2.created_at DESC LIMIT 1) AS metadata,
            count(*)::int AS total,
            count(*) FILTER (WHERE v.status = 'deleted')::int AS deleted
       FROM messages m LEFT JOIN verdicts v ON v.message_id = m.id
      GROUP BY m.channel_id`,
	)
	return rows.length
})

await measure("NEW top_channels (grouped)", async () => {
	const { rows } = await pool.query(
		`SELECT channel_id, count(*)::int AS message_count
       FROM messages
      WHERE metadata IS NOT NULL AND metadata <> ''
      GROUP BY 1`,
	)
	return rows.length
})

await pool.end()
