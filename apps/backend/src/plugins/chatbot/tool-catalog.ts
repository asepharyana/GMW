/** chatbot tool catalog: the tool list rendered into the system prompt. */

import { tools } from "./definitions.js"

export function toolCatalog(): string {
	const lines = tools.map(
		(t) => `- ${t.function.name} → ${t.function.description}`,
	)
	return `TOOLS YANG TERSEDIA (panggil saat user tanya soal data server):\n${lines.join("\n")}`
}
