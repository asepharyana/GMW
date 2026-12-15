import { test, expect } from 'vitest';

/**
 * Regression coverage for the minimatch security bump (GHSA-c859-jr93-m5j4,
 * GHSA-g3hv-75wg-m249).
 *
 * nodemon watches files with `require('minimatch')` (see
 * node_modules/nodemon/lib/monitor/match.js) and pins `minimatch: ^10.2.1`.
 * The package.json `overrides` pin forces every tree to the patched release,
 * so this test locks in: (1) the resolved version matches that pin, and (2) the
 * CommonJS entry nodemon relies on still matches its watch/ignore patterns.
 */
test('minimatch resolves to the version pinned in package.json', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { version } = require('minimatch/package.json');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { overrides } = require('../package.json');
    expect(version).toBe(overrides.minimatch);
});

test('minimatch CommonJS entry works for nodemon watch patterns', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { minimatch } = require('minimatch');
    const opts = { dot: true };

    expect(minimatch('src/app.ts', 'src/**/*.ts', opts)).toBe(true);
    expect(minimatch('src/sub/deep.ts', 'src/**/*.ts', opts)).toBe(true);
    expect(minimatch('pages/Dashboard.tsx', '**/*.{ts,tsx}', opts)).toBe(true);
    expect(minimatch('.git/config', '!.git/**', opts)).toBe(false);
    expect(minimatch('node_modules/x/y', '!**/node_modules/**', opts)).toBe(false);
    expect(minimatch('db/migrations/001.sql', 'db/**/*', opts)).toBe(true);
});
