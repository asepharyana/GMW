/** chatbot tool definitions: the schemas the model sees, no database import. */

/**
 * Static tool *definitions* for the chatbot LLM (OpenAI function-calling
 * format). Kept separate from the executor (tool-queries.ts) so the schema
 * the model depends on can be imported without pulling in the database /
 * config layer.
 *
 * The chatbot is a server-watcher agent: it can answer about ANY server
 * situation — activity, moderation queue, specific users, channels, voice
 * recordings, AI correction history, and trends over time — by calling these
 * tools, which the executor implements against real tables.
 */
export interface ToolDef {
	type: "function"
	function: {
		name: string
		description: string
		parameters: {
			type: "object"
			properties: Record<string, unknown>
			required?: string[]
		}
	}
}

// Parameter schemas shared by most tools.
const guildIdParam = { type: "string", description: "ID server (opsional)." }

const channelIdParam = { type: "string", description: "ID channel (opsional)." }

const userIdParam = { type: "string", description: "ID user (wajib)." }

export const tools: ToolDef[] = [
	{
		type: "function",
		function: {
			name: "get_server_stats",
			description:
				"Ambil statistik ringkas server/guild: total pesan, user aktif, jumlah pesan yang dihapus (deleted) dan yang clean. Panggil untuk jawab pertanyaan umum soal kondisi server. guildId/channelId otomatis ter-isi dari scope; kosongkan untuk semua data.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_top_channels",
			description:
				"Ambil daftar channel paling aktif (jumlah pesan terbanyak). Panggil untuk 'channel mana paling ramai' atau aktivitas per-channel.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					limit: {
						type: "number",
						description: "Jumlah channel teratas (default 5, max 10).",
					},
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_recent_activity",
			description:
				"Ambil pesan terbaru di server: siapa, di channel mana, jam berapa, isinya. Panggil untuk 'lagi ngapain' / aktivitas terbaru.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: {
						type: "number",
						description: "Jumlah pesan terakhir (default 5, max 20).",
					},
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_top_flagged",
			description:
				"Ambil pesan yang di-flag AI (beserta alasan, status keputusan, analysis). Panggil untuk bahas pesan bermasalah / kerjaan moderator.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: { type: "number", description: "Jumlah pesan (default 5)." },
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "search_users",
			description:
				"Cari akun anggota berdasarkan username yang tersimpan pada pesan server. WAJIB dipakai untuk pertanyaan 'siapa [nama]' atau mencari orang berdasarkan nama/username. Ini mencari identitas pengirim, bukan isi pesan. Hasil berisi user_id, username, jumlah pesan tersimpan, dan waktu terakhir terlihat.",
			parameters: {
				type: "object",
				properties: {
					query: {
						type: "string",
						description: "Nama atau username yang dicari (wajib).",
					},
					guildId: guildIdParam,
					limit: { type: "number", description: "Jumlah akun (default 5)." },
				},
				required: ["query"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "search_messages",
			description:
				"Cari pesan berdasarkan kata atau frasa di isi pesan (case-insensitive). Untuk beberapa kata kunci alternatif, pisahkan dengan koma. Untuk 'ada yang bahas X gak?' / temukan topik tertentu. Hindari kata terlalu umum.",
			parameters: {
				type: "object",
				properties: {
					query: {
						type: "string",
						description: "Kata kunci pencarian (wajib).",
					},
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: { type: "number", description: "Jumlah hasil (default 5)." },
				},
				required: ["query"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "search_similar_verdicts",
			description:
				"Cari kasus moderasi yang MIRIP secara makna, bukan kata kunci. Panggil untuk 'pernah ada kasus kayak gini?', 'ada preseden gak?', 'emang ini gak boleh?'. Hasilnya CAMPURAN: pesan yang dihapus DAN pesan yang dibiarkan (status clean) — keduanya preseden. Kalau semua hasil satu status, sebutkan itu keterbatasannya, jangan mengklaim pola. Kalau ada field unavailable=true, bank sedang tidak bisa dihubungi; itu BUKAN berarti tidak ada kasus serupa.",
			parameters: {
				type: "object",
				properties: {
					query: {
						type: "string",
						description:
							"Deskripsi kejadiannya dalam kalimat, bukan kata kunci (wajib). Contoh: 'penawaran jual akun discord di channel umum'.",
					},
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: { type: "number", description: "Jumlah hasil (default 5)." },
				},
				required: ["query"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_user_messages",
			description:
				"Ambil pesan terbaru dari satu user tertentu (user_id), opsional di-scope ke guild/channel. Untuk 'chat si A gimana akhir-akhir ini?' — butuh user_id.",
			parameters: {
				type: "object",
				properties: {
					userId: userIdParam,
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: { type: "number", description: "Jumlah pesan (default 10)." },
				},
				required: ["userId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_user_profile",
			description:
				"Ambil ringkasan profil AI dari seorang user (pola perilaku, gaya bicara) dari tabel user_profiles. Untuk 'siapa si A?' / konteks perilaku. Butuh user_id.",
			parameters: {
				type: "object",
				properties: {
					userId: userIdParam,
					guildId: guildIdParam,
				},
				required: ["userId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_user_reputation",
			description:
				"Cek status skor reputasi per-user. CATATAN: fitur trust score per-user telah dihapus dari sistem — tool ini menjawab 'unavailable' dan menyarankan rasio flag vs total sebagai pengganti.",
			parameters: {
				type: "object",
				properties: {
					userId: userIdParam,
					guildId: guildIdParam,
				},
				required: ["userId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_channel_culture",
			description:
				"Ambil ringkasan norma/slang channel dari tabel channel_cultures (AI-generated). Untuk 'norma channel ini gimana?' / konteks sebelum nge-flag. Butuh channel_id.",
			parameters: {
				type: "object",
				properties: {
					channelId: { type: "string", description: "ID channel (wajib)." },
				},
				required: ["channelId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_message_detail",
			description:
				"Ambil 1 pesan lengkap beserta hasil analisis AI-nya (status, flags, score, kategori, analysis, alasan penghapusan). Untuk jelasin keputusan moderasi pada pesan tertentu. Butuh message_id.",
			parameters: {
				type: "object",
				properties: {
					messageId: { type: "string", description: "ID pesan (wajib)." },
				},
				required: ["messageId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_message_reviews",
			description:
				"Ambil catatan review moderasi historis (message_reviews) berdasarkan status: pending/approved/rejected/escalated. Ini arsip, bukan antrean yang menghalangi moderasi otomatis. Untuk status pemulihan agent gunakan antrean analisis pesan. guildId otomatis ter-isi.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					status: {
						type: "string",
						description:
							"Status review: pending / approved / rejected / escalated (opsional, default semua).",
					},
					limit: { type: "number", description: "Jumlah (default 10)." },
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_moderation_timeline",
			description:
				"Ambil tren harian: per hari, jumlah total pesan vs yang dihapus (deleted) vs clean. Untuk 'minggu ini pelanggaran naik?' / lihat tren moderasi. guildId otomatis ter-isi.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					days: {
						type: "number",
						description: "Jumlah hari ke belakang (default 14, max 60).",
					},
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "search_attachments",
			description:
				"Cari file/gambar yang pernah dikirim berdasarkan nama file atau tipe (image, video, pdf). Untuk 'ada yang kirim gambar X gak?' / 'file apa aja yang dikirim'. Hasil berisi nama file, tipe, ukuran, dan pesan asalnya.",
			parameters: {
				type: "object",
				properties: {
					query: {
						type: "string",
						description: "Kata kunci nama file atau tipe MIME (opsional).",
					},
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: { type: "number", description: "Jumlah hasil (default 10)." },
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_message_context",
			description:
				"Ambil pesan-pesan di sekitar satu pesan (sebelum dan sesudahnya) dalam channel yang sama. WAJIB untuk 'kenapa pesan ini kena flag?' atau memahami konteks percakapan. Butuh message_id.",
			parameters: {
				type: "object",
				properties: {
					messageId: { type: "string", description: "ID pesan acuan (wajib)." },
					before: {
						type: "number",
						description: "Jumlah pesan sebelum (default 5, max 15).",
					},
					after: {
						type: "number",
						description: "Jumlah pesan sesudah (default 5, max 15).",
					},
				},
				required: ["messageId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_deleted_messages",
			description:
				"Ambil pesan yang sudah DIHAPUS (deleted) beserta alasan/kategori verdict-nya. Untuk 'apa aja yang dihapus minggu ini?' / audit tindakan moderasi. Beda dengan get_top_flagged yang mengurutkan skor.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					days: {
						type: "number",
						description: "Jumlah hari ke belakang (default 7, max 60).",
					},
					limit: { type: "number", description: "Jumlah pesan (default 10)." },
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_user_violations",
			description:
				"Rekap pelanggaran seorang user: berapa pesan yang deleted/clean, kategori apa yang paling sering, dan flag terbanyak. Untuk 'si A sering ngelanggar gak?'. Butuh user_id.",
			parameters: {
				type: "object",
				properties: {
					userId: userIdParam,
					guildId: guildIdParam,
				},
				required: ["userId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_flagged_by_category",
			description:
				"Rekap jumlah pesan ter-flag per kategori pelanggaran (sara_agama, vulgar, judi, dll) dalam rentang hari. Untuk 'pelanggaran yang paling sering apa?' / lihat komposisi masalah server.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					days: {
						type: "number",
						description: "Jumlah hari ke belakang (default 30, max 90).",
					},
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_moderation_actions",
			description:
				"Ambil daftar tindakan moderasi yang dieksekusi (hapus pesan, reset nickname) beserta status dan pelakunya. Untuk 'aksi apa aja yang udah dijalanin?' / cek antrean tindakan yang gagal.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					status: {
						type: "string",
						description:
							"Status: pending / executed / failed (opsional, default semua).",
					},
					actionType: {
						type: "string",
						description: "Jenis: delete_message / reset_nickname (opsional).",
					},
					limit: { type: "number", description: "Jumlah (default 10)." },
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_message_edits",
			description:
				"Ambil riwayat edit sebuah pesan: isi sebelum diedit dan waktunya. Untuk 'pesan ini tadi isinya apa sebelum diubah?' / bukti percobaan menghindari moderasi. Butuh message_id.",
			parameters: {
				type: "object",
				properties: {
					messageId: { type: "string", description: "ID pesan (wajib)." },
				},
				required: ["messageId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_message_reactions",
			description:
				"Ambil reaksi emoji pada sebuah pesan: siapa yang bereaksi, emoji apa. Untuk 'pesan ini direaksi apa aja?' / cek respons komunitas. Butuh message_id.",
			parameters: {
				type: "object",
				properties: {
					messageId: { type: "string", description: "ID pesan (wajib)." },
				},
				required: ["messageId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_top_reacted",
			description:
				"Ambil pesan yang paling banyak dapat reaksi. Untuk 'pesan paling rame/berkesan apa?' / cari konten yang paling ditanggapi komunitas.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					days: {
						type: "number",
						description: "Jumlah hari ke belakang (default 30, max 90).",
					},
					limit: { type: "number", description: "Jumlah pesan (default 5)." },
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_activity_heatmap",
			description:
				"Ambil distribusi aktivitas per jam (0-23) dalam rentang hari. Untuk 'jam berapa server paling rame?' / kapan waktu terbaik posting.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					days: {
						type: "number",
						description: "Jumlah hari ke belakang (default 14, max 60).",
					},
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_thread_messages",
			description:
				"Ambil pesan dalam satu thread tertentu. Untuk 'isi thread itu apa aja?'. Butuh thread_id.",
			parameters: {
				type: "object",
				properties: {
					threadId: { type: "string", description: "ID thread (wajib)." },
					limit: { type: "number", description: "Jumlah pesan (default 20)." },
				},
				required: ["threadId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_analysis_health",
			description:
				"Cek kesehatan pipeline moderasi: berapa analisis sukses/gagal, model apa yang dipakai, dan rata-rata durasinya. Untuk 'moderasi lagi jalan gak?' / 'kenapa ada pesan pending?'.",
			parameters: {
				type: "object",
				properties: {
					days: {
						type: "number",
						description: "Jumlah hari ke belakang (default 7, max 30).",
					},
				},
			},
		},
	},
]
