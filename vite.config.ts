import path from 'node:path';
import inertia from '@inertiajs/vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import laravel from 'laravel-vite-plugin';
import { defineConfig, lazyPlugins } from 'vite-plus';

export default defineConfig({
    lint: {
        ignorePatterns: ['public/**', 'storage/**', 'target/**'],
        options: { denyWarnings: true, typeAware: true, typeCheck: true },
    },
    fmt: {
        printWidth: 120,
        tabWidth: 4,
        singleQuote: true,
        // `public/**` is vendored third-party payload — Live2D models and the
        // Cubism runtime. Formatting them rewrote ~21k lines of generated JSON
        // and a minified vendor bundle, which is churn nobody can review and
        // risks breaking the model at load. Lint already excludes them; the
        // formatter must agree or `vp check` stays red on files no one authored.
        ignorePatterns: [
            '**/*.md',
            'resources/views/**',
            'public/**',
            'storage/**',
            'target/**',
            // Workflow and Dependabot YAML is synced verbatim from the ops
            // template; reformatting it here turns every sync into a diff of
            // whitespace the template does not carry.
            '.github/**',
            // Raw Discord REST fixtures are captured verbatim; keep their bytes
            // intact so the payload can be compared against live responses.
            'tests/fixtures/**',
        ],
    },
    plugins: lazyPlugins(() => [
        laravel({
            input: 'resources/js/app.tsx',
            refresh: ['resources/views/**'],
            detectTls: false,
        }),
        inertia(),
        react(),
        tailwindcss(),
    ]),
    resolve: {
        alias: {
            '@': path.resolve(import.meta.dirname, './resources/js'),
        },
    },
    server: {
        host: 'localhost',
        watch: { ignored: ['**/storage/**', '**/target/**'] },
    },
});
