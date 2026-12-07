import { existsSync, readdirSync, readFileSync } from "node:fs"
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
	/**
	 * A plugin is either one flat module (`monitor.ts`) or one directory with an
	 * `index.ts` public surface (`ai-moderation/index.ts`). The directory form
	 * exists because a 6.5k-line module is not reviewable; it is the same
	 * feature, split by responsibility, not a new layer.
	 */
	it("names every plugin module or directory in kebab-case", () => {
		const entries = readdirSync(join(sourceRoot, "plugins"), {
			withFileTypes: true,
		})
		expect(
			entries
				.filter((entry) => !/^[a-z][a-z0-9-]*(\.ts)?$/.test(entry.name))
				.map((entry) => entry.name),
		).toEqual([])
	})

	it("gives every plugin directory an index.ts public surface", () => {
		const directories = readdirSync(join(sourceRoot, "plugins"), {
			withFileTypes: true,
		}).filter((entry) => entry.isDirectory())
		expect(directories.length).toBeGreaterThan(0)
		expect(
			directories
				.filter(
					(entry) =>
						!existsSync(join(sourceRoot, "plugins", entry.name, "index.ts")),
				)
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
