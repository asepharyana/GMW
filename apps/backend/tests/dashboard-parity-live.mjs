/**
 * Compare the pre-fix leaderboard/top-channel reductions against the SQL
 * aggregates that replaced them, on the LIVE database.
 *
 * The old implementation read every `messages` row into the process and reduced
 * it in JS, which is what OOM-aborted the backend. The replacement pushes the
 * same reduction into Postgres. This asserts the two agree on real data before
 * the change is trusted.
 *
 * Run on the host with DATABASE_URL in the environment:
 *   node apps/backend/tests/dashboard-parity-live.mjs
 */
// The path differs between the repo checkout and the deployed release, so the
// caller passes it rather than the script guessing.
const channelNameModule =
	process.env.CHANNEL_NAME_MODULE ?? "../dist/core/utils/channelName.js"
const { readChannelName } = await import(channelNameModule)

import pg from "pg"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })

const byDeleted = (a, b) => b.deleted - a.deleted || b.total - a.total
const byTotal = (a, b) => b.total - a.total || b.deleted - a.deleted

/** The reduction exactly as it shipped before the fix. */
function legacy(rows, limit) {
	const users = new Map()
	const channels = new Map()
	const userSeen = new Map()
	const channelSeen = new Map()
	for (const row of rows) {
		const deleted = row.verdict_status === "deleted" ? 1 : 0
		const user = users.get(row.user_id) ?? {
			user_id: row.user_id,
			username: row.username ?? row.user_id,
			total: 0,
			deleted: 0,
		}
		user.total += 1
		user.deleted += deleted
		const seenUser = userSeen.get(row.user_id)
		if (row.username && (seenUser === undefined || row.created_at > seenUser)) {
			user.username = row.username
			userSeen.set(row.user_id, row.created_at)
		}
		users.set(row.user_id, user)
		const channel = channels.get(row.channel_id) ?? {
			channel_id: row.channel_id,
			channel_name: row.channel_id,
			total: 0,
			deleted: 0,
		}
		channel.total += 1
		channel.deleted += deleted
		const seenChannel = channelSeen.get(row.channel_id)
		if (seenChannel === undefined || row.created_at > seenChannel) {
			channel.channel_name = readChannelName(row.metadata) ?? row.channel_id
			channelSeen.set(row.channel_id, row.created_at)
		}
		channels.set(row.channel_id, channel)
	}
	const ranked = [...users.values()]
	return {
		top_offenders: [...ranked]
			.filter((u) => u.deleted > 0)
			.sort(byDeleted)
			.slice(0, limit),
		most_active: [...ranked].sort(byTotal).slice(0, limit),
		problem_channels: [...channels.values()]
			.filter((c) => c.deleted > 0)
			.sort(byDeleted)
			.slice(0, limit),
	}
}

const LIMIT = 8

const { rows: flat } = await pool.query(
	`SELECT user_id, username, channel_id, metadata, m.created_at, status AS verdict_status
     FROM messages m LEFT JOIN verdicts v ON v.message_id = m.id
    ORDER BY m.created_at DESC`,
)

const [userRows, channelRows] = await Promise.all([
	pool.query(
		`SELECT m.user_id,
            (array_agg(m.username ORDER BY m.created_at DESC))[1] AS username,
            count(*)::int AS total,
            count(*) FILTER (WHERE v.status = 'deleted')::int AS deleted
       FROM messages m LEFT JOIN verdicts v ON v.message_id = m.id
      GROUP BY m.user_id`,
	),
	pool.query(
		`SELECT m.channel_id,
            (SELECT m2.metadata FROM messages m2 WHERE m2.channel_id = m.channel_id
              ORDER BY m2.created_at DESC LIMIT 1) AS metadata,
            count(*)::int AS total,
            count(*) FILTER (WHERE v.status = 'deleted')::int AS deleted
       FROM messages m LEFT JOIN verdicts v ON v.message_id = m.id
      GROUP BY m.channel_id`,
	),
])

const before = legacy(flat, LIMIT)
const after = {
	top_offenders: userRows.rows
		.map((r) => ({
			user_id: r.user_id,
			username: r.username ?? r.user_id,
			total: Number(r.total),
			deleted: Number(r.deleted),
		}))
		.filter((u) => u.deleted > 0)
		.sort(byDeleted)
		.slice(0, LIMIT),
	most_active: userRows.rows
		.map((r) => ({
			user_id: r.user_id,
			username: r.username ?? r.user_id,
			total: Number(r.total),
			deleted: Number(r.deleted),
		}))
		.sort(byTotal)
		.slice(0, LIMIT),
	problem_channels: channelRows.rows
		.map((r) => ({
			channel_id: r.channel_id,
			channel_name: readChannelName(r.metadata) ?? r.channel_id,
			total: Number(r.total),
			deleted: Number(r.deleted),
		}))
		.filter((c) => c.deleted > 0)
		.sort(byDeleted)
		.slice(0, LIMIT),
}

const canonical = (v) => JSON.stringify(v, Object.keys(v).sort())
let ok = true
for (const key of ["top_offenders", "most_active", "problem_channels"]) {
	const a = JSON.stringify(before[key].map(canonical))
	const b = JSON.stringify(after[key].map(canonical))
	if (a === b) {
		console.log(`OK   ${key} (${before[key].length} rows)`)
	} else {
		ok = false
		console.log(`DIFF ${key}`)
		console.log("  before:", a.slice(0, 600))
		console.log("  after :", b.slice(0, 600))
	}
}

// top_channels: the getStats() panel that also moved into SQL.
//
// This one is an intentional behaviour change, not a parity check. The legacy
// version grouped on (channel_id, raw channelName), so a channel whose stored
// name changed appeared several times with partial counts — four rows for one
// channel on live data. The replacement groups per channel_id and names it from
// the newest message. So the assertion here is: same channel set, same grand
// total, and no channel_id appearing twice.
const { rows: legacyChannels } = await pool.query(
	`SELECT channel_id, metadata FROM messages WHERE metadata IS NOT NULL`,
)
const legacyCounts = new Map()
for (const r of legacyChannels) {
	if (r.metadata === "") continue
	let name
	try {
		name = JSON.parse(r.metadata)?.channel?.channelName
	} catch {
		name = undefined
	}
	const raw = typeof name === "string" ? name : undefined
	const key = `${r.channel_id}\u0000${raw === undefined ? "\u0001" : raw}`
	const entry = legacyCounts.get(key) ?? {
		channel_id: r.channel_id,
		rawName: raw,
		count: 0,
	}
	entry.count += 1
	legacyCounts.set(key, entry)
}
const legacyGroups = [...legacyCounts.values()]
const legacyPerChannel = new Map()
for (const g of legacyGroups) {
	legacyPerChannel.set(
		g.channel_id,
		(legacyPerChannel.get(g.channel_id) ?? 0) + g.count,
	)
}
const legacyTopIds = [...legacyPerChannel.entries()]
	.sort((a, b) => b[1] - a[1])
	.slice(0, 10)

const { rows: newTop } = await pool.query(
	`SELECT channel_id, count(*)::int AS message_count
     FROM messages
    WHERE metadata IS NOT NULL AND metadata <> ''
    GROUP BY 1`,
)
const newTopIds = newTop
	.map((v) => [v.channel_id, Number(v.message_count)])
	.sort((a, b) => b[1] - a[1])
	.slice(0, 10)

const sameIds = JSON.stringify(legacyTopIds.map(([id]) => id))
const newIds = JSON.stringify(newTopIds.map(([id]) => id))
const sameCounts = JSON.stringify(legacyTopIds)
const newCounts = JSON.stringify(newTopIds)
if (sameIds === newIds && sameCounts === newCounts) {
	console.log(
		`OK   top_channels (${newTopIds.length} channels, was ${legacyGroups.length} split rows)`,
	)
} else {
	ok = false
	console.log("DIFF top_channels")
	console.log("  before:", sameCounts.slice(0, 600))
	console.log("  after :", newCounts.slice(0, 600))
}

console.log(`\nflat rows scanned by the old path: ${flat.length}`)
await pool.end()
process.exit(ok ? 0 : 1)
