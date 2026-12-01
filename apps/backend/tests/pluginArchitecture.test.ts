import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url))

function sourceFiles(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name)
		return entry.isDirectory()
			? sourceFiles(path)
			: entry.name.endsWith(".ts")
				? [path]
				: []
	})
}

function dependencies(file: string): string[] {
	const source = readFileSync(file, "utf8")
	const imports = /\b(?:from\s+|import\s*(?:\(\s*)?)["']([^"']+)["']/g
	return [...source.matchAll(imports)].flatMap((match) => {
		const specifier = match[1]
		if (specifier.startsWith("@/")) {
			return [relative(sourceRoot, resolve(sourceRoot, specifier.slice(2)))]
		}
		if (specifier.startsWith(".")) {
			return [relative(sourceRoot, resolve(dirname(file), specifier))]
		}
		return []
	})
}

describe("core and feature boundaries", () => {
	it("stores every plugin in one flat TypeScript module", () => {
		const entries = readdirSync(join(sourceRoot, "plugins"), {
			withFileTypes: true,
		})
		expect(entries.filter((entry) => entry.isDirectory())).toEqual([])
		expect(
			entries
				.filter((entry) => !/^[a-z][a-z0-9-]*\.ts$/.test(entry.name))
				.map((entry) => entry.name),
		).toEqual([])
	})

	it("keeps core independent of application wiring and feature implementations", () => {
		const violations = sourceFiles(join(sourceRoot, "core")).flatMap((file) =>
			dependencies(file)
				.filter((dependency) => !dependency.startsWith("core/"))
				.map((dependency) => `${relative(sourceRoot, file)} -> ${dependency}`),
		)
		expect(violations).toEqual([])
	})

	it("keeps plugins independent of application composition", () => {
		const violations = sourceFiles(join(sourceRoot, "plugins")).flatMap(
			(file) =>
				dependencies(file)
					.filter((dependency) => dependency.startsWith("app/"))
					.map(
						(dependency) => `${relative(sourceRoot, file)} -> ${dependency}`,
					),
		)
		expect(violations).toEqual([])
	})
})
