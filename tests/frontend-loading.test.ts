import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, expect, test } from 'vite-plus/test';

const root = resolve(import.meta.dirname, '..');
const template = readFileSync(resolve(root, 'resources/views/app.html'), 'utf8');
const manifest = JSON.parse(readFileSync(resolve(root, 'public/build/manifest.json'), 'utf8')) as Record<
    string,
    { file: string; css?: string[] }
>;
const entry = manifest['resources/js/app.tsx'];
let server: Server;
let browser: Browser;
let origin: string;
let page: Page;
let pageErrors: string[];

function deferred() {
    let release = () => {};
    const promise = new Promise<void>((done) => {
        release = done;
    });
    return { promise, release };
}

function message(id = 'message-1') {
    return {
        id,
        guild_id: 'guild-1',
        channel_id: 'channel-1',
        username: 'Reader',
        content: 'A readable message',
        edited_content: null,
        created_at: 1798848000000,
        deleted_at: null,
        ai_status: 'completed',
        verdict_status: 'clean',
        verdict_reason: 'Safe discussion',
        verdict_analysis: null,
        verdict_confidence: 1,
        verdict_action: 'none',
        verdict_categories: [],
    };
}

function inertiaPage(path: string) {
    const url = new URL(path, origin);
    const component =
        url.pathname === '/messages' ? 'Messages' : url.pathname === '/moderation' ? 'Moderation' : 'Dashboard';
    const props =
        component === 'Messages'
            ? {
                  channels: [{ id: 'channel-1', name: 'general', messageCount: 2 }],
                  messages: {
                      items: url.searchParams.has('empty')
                          ? []
                          : [
                                {
                                    ...message(),
                                    ...(url.searchParams.has('media')
                                        ? {
                                              extras: {
                                                  attachments: [
                                                      {
                                                          filename: 'picture.svg',
                                                          contentType: 'image/svg+xml',
                                                          url: origin + '/fixtures/image.svg',
                                                      },
                                                      {
                                                          filename: 'clip.mp4',
                                                          contentType: 'video/mp4',
                                                          url: origin + '/fixtures/clip.mp4',
                                                      },
                                                  ],
                                              },
                                          }
                                        : {}),
                                },
                            ],
                      nextCursor: 'older',
                  },
              }
            : component === 'Moderation'
              ? {
                    stats: { total: 0, deleted: 0, clean: 0, error: 0 },
                    queue: { pending: 0, claimed: 0, retryWait: 0, dead: 0, analyzed: 0 },
                    coverage: { total: 0, completed: 0, coverageRate: 0 },
                    verdicts: { items: [], nextCursor: null },
                    actions: { items: [] },
                }
              : {
                    stats: {
                        totalMessages: 2,
                        activeUsers: 1,
                        activeChannels: 1,
                        deletedVerdicts: 0,
                        cleanVerdicts: 1,
                        errorVerdicts: 0,
                    },
                    activity: [{ day: '2027-01-01', count: 2 }],
                    leaderboards: { topUsers: [], topChannels: [] },
                };
    return {
        component,
        url: path,
        version: 'loading-test',
        props: { ...props, errors: {}, head: [], locale: 'en', csrfToken: 'test-token' },
        rescuedProps: [],
    };
}

function html(path: string) {
    const data = JSON.stringify(inertiaPage(path)).replaceAll('<', '\u003c');
    return template.replace(/\{\{[\s\S]*?\}\}/g, (tag) => {
        if (tag.includes('page.props.locale or')) return 'en';
        if (tag.includes('vite_react_refresh') || tag.includes('inertia_head')) return '';
        if (tag.includes('vite('))
            return (
                (entry.css ?? []).map((file) => '<link rel="stylesheet" href="/build/' + file + '">').join('') +
                '<script type="module" src="/build/' +
                entry.file +
                '"></script>'
            );
        if (tag.trim() === '{{ inertia }}')
            return '<script data-page="app" type="application/json">' + data + '</script><div id="app"></div>';
        const translated = tag.match(/'([^']*)' if page.props.locale/);
        if (translated) return translated[1];
        throw new Error('Unhandled root template expression: ' + tag);
    });
}

beforeAll(async () => {
    server = createServer((request, response) => {
        const path = request.url ?? '/dashboard';
        if (path.startsWith('/build/') || path.startsWith('/images/')) {
            const file = resolve(root, 'public', path.slice(1));
            if (!file.startsWith(resolve(root, 'public') + '/') || !existsSync(file)) {
                response.writeHead(404).end();
                return;
            }
            const type = file.endsWith('.js')
                ? 'text/javascript'
                : file.endsWith('.css')
                  ? 'text/css'
                  : 'application/octet-stream';
            response.writeHead(200, { 'Content-Type': type }).end(readFileSync(file));
            return;
        }
        if (path.startsWith('/api/')) {
            const moderation = inertiaPage('/moderation').props;
            const dashboard = inertiaPage('/dashboard').props;
            const payload = path.includes('/messages/channels')
                ? inertiaPage('/messages').props.channels
                : path.includes('/dashboard/stats')
                  ? dashboard.stats
                  : path.includes('/dashboard/activity')
                    ? dashboard.activity
                    : path.includes('/dashboard/leaderboards')
                      ? dashboard.leaderboards
                      : path.includes('/moderation/stats')
                        ? moderation.stats
                        : path.includes('/moderation/queue')
                          ? moderation.queue
                          : path.includes('/moderation/coverage')
                            ? moderation.coverage
                            : { items: [], nextCursor: null };
            response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
            return;
        }
        if (request.headers['x-inertia']) {
            response
                .writeHead(200, { 'Content-Type': 'application/json', 'X-Inertia': 'true' })
                .end(JSON.stringify(inertiaPage(path)));
        } else {
            response.writeHead(200, { 'Content-Type': 'text/html' }).end(html(path));
        }
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing browser test server address');
    origin = 'http://127.0.0.1:' + address.port;
    // Set CHROMIUM_PATH on machines without a system Chromium, or install it with playwright-core install chromium.
    const executablePath =
        process.env.CHROMIUM_PATH ??
        ['/usr/bin/chromium', '/usr/sbin/chromium', '/usr/bin/google-chrome'].find(existsSync);
    browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
}, 20000);

afterEach(async () => {
    await page?.close();
    expect(pageErrors).toEqual([]);
});
afterAll(async () => {
    await browser?.close();
    await new Promise<void>((done) => server?.close(() => done()));
});

async function open(path: string, reducedMotion: 'reduce' | 'no-preference' = 'reduce', width = 1280) {
    pageErrors = [];
    page = await browser.newPage({ reducedMotion, viewport: { width, height: 900 } });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.locator('h1').count(), { timeout: 5000 }).toBe(1);
}

async function settled() {
    await expect.poll(() => page.locator('.loading-status').count()).toBe(0);
}

test('dashboard shows skeletons during initial fetch and retry feedback after failure', async () => {
    const gate = deferred();
    await open('/dashboard');
    await settled();
    await page.route('**/api/v1/moderation/verdicts?limit=5', async (route) => {
        await gate.promise;
        await route.fulfill({ status: 500, body: '{}' });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.locator('.overview-analysis-list .loading-skeleton-list').count()).toBe(1);
    expect(await page.locator('.overview-analysis-panel').textContent()).toContain('Loading');
    gate.release();
    await expect.poll(() => page.getByRole('button', { name: 'Try again' }).count()).toBe(1);
    expect(await page.locator('.loading-skeleton-list').count()).toBe(0);
    await page.unroute('**/api/v1/moderation/verdicts?limit=5');
    await page.getByRole('button', { name: 'Try again' }).click();
    await settled();
    expect(await page.locator('.error-banner').count()).toBe(0);
});

test('empty messages show skeletons during refresh and keep the button busy until channels finish', async () => {
    await open('/messages?empty=1');
    const feed = deferred();
    const channels = deferred();
    await page.route('**/api/v1/messages?*', async (route) => {
        await feed.promise;
        await route.fulfill({ json: { items: [], nextCursor: null } });
    });
    await page.route('**/api/v1/messages/channels', async (route) => {
        await channels.promise;
        await route.fulfill({ json: [] });
    });
    const refresh = page.locator('.heading-actions button');
    await refresh.click();
    await expect.poll(() => page.locator('.record-list .loading-skeleton-list').count()).toBe(1);
    expect(await page.locator('.record-list .empty-state').count()).toBe(0);
    feed.release();
    await expect.poll(() => page.locator('.record-list .loading-skeleton-list').count()).toBe(0);
    expect(await refresh.isDisabled()).toBe(true);
    channels.release();
    await expect.poll(() => refresh.isEnabled()).toBe(true);
    expect(await page.locator('.record-list .empty-state').count()).toBe(1);
});

test('pagination preserves readable rows, identifies its loading button, and appends results', async () => {
    await open('/messages');
    const gate = deferred();
    await page.route('**/api/v1/messages?cursor=older', async (route) => {
        await gate.promise;
        await route.fulfill({ json: { items: [message('message-2')], nextCursor: null } });
    });
    await page.getByRole('button', { name: /Load older/ }).click();
    await expect.poll(() => page.locator('.pagination-footer button[aria-busy="true"]').count()).toBe(1);
    expect(await page.locator('.record-row').count()).toBe(1);
    gate.release();
    await expect.poll(() => page.locator('.record-row').count()).toBe(2);
    await settled();
});

test('search and navigation show pending feedback and clear it after navigation', async () => {
    await open('/messages');
    const gate = deferred();
    await page.route(origin + '/messages?search=hello', async (route) => {
        await gate.promise;
        await route.fulfill({ json: inertiaPage('/messages?search=hello'), headers: { 'X-Inertia': 'true' } });
    });
    await page.getByRole('searchbox').fill('hello');
    await page.locator('.filter-search-form button').click();
    await expect.poll(() => page.locator('.navigation-feedback').count()).toBe(1);
    expect(await page.locator('.filter-search-form button').isDisabled()).toBe(true);
    gate.release();
    await expect.poll(() => page.locator('.navigation-feedback').count()).toBe(0);
    await settled();
    const next = deferred();
    await page.route('**/moderation', async (route) => {
        await next.promise;
        await route.fulfill({ json: inertiaPage('/moderation'), headers: { 'X-Inertia': 'true' } });
    });
    await page.locator('a[href="/moderation"]').first().click();
    await expect.poll(() => page.locator('.navigation-feedback').count()).toBe(1);
    next.release();
    await expect.poll(() => page.locator('.moderation-page').count()).toBe(1);
    await expect.poll(() => page.locator('.navigation-feedback').count()).toBe(0);
});

test('moderation refresh remains busy until summary and action requests finish', async () => {
    await open('/moderation');
    const actions = deferred();
    await page.route('**/api/v1/moderation/actions?limit=25', async (route) => {
        await actions.promise;
        await route.fulfill({ json: { items: [] } });
    });
    const refresh = page.locator('.heading-actions button');
    await refresh.click();
    await expect.poll(() => page.locator('.action-list[aria-busy="true"]').count()).toBe(1);
    expect(await refresh.isDisabled()).toBe(true);
    expect(await page.locator('.action-list .empty-state').count()).toBe(0);
    actions.release();
    await expect.poll(() => refresh.isEnabled()).toBe(true);
});

test('images show loading, success, and error states; idle media do not spin forever on mobile', async () => {
    const gate = deferred();
    pageErrors = [];
    page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.route('**/fixtures/image.svg', async (route) => {
        await gate.promise;
        await route.fulfill({
            contentType: 'image/svg+xml',
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="120"/>',
        });
    });
    await page.goto(origin + '/messages?media=1', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.locator('.msg-attachment-image .media-state-loading').count()).toBe(1);
    const duration = await page
        .locator('.media-loading .loading-spinner')
        .evaluate((node) => getComputedStyle(node).animationDuration);
    expect(parseFloat(duration)).toBeLessThan(0.01);
    expect(await page.locator('.media-player[aria-busy="true"]').count()).toBe(0);
    gate.release();
    await expect.poll(() => page.locator('.msg-attachment-image .media-state-ready').count()).toBe(1);
    await page.unroute('**/fixtures/image.svg');
    await page.route('**/fixtures/image.svg', (route) => route.fulfill({ status: 404, body: '' }));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.locator('.msg-attachment-image .media-state-error').count()).toBe(1);
    expect(await page.locator('.msg-attachment-image .media-loading').count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('assistant hides its empty state during history loading and prevents duplicate sends', async () => {
    await open('/dashboard');
    const history = deferred();
    const send = deferred();
    let sends = 0;
    await page.route('**/api/v1/chatbot/history?*', async (route) => {
        await history.promise;
        await route.fulfill({ json: { items: [] } });
    });
    await page.route('**/api/v1/chatbot/send', async (route) => {
        sends += 1;
        await send.promise;
        await route.fulfill({ json: { reply: 'Done' } });
    });
    await page.locator('.assistant-trigger').click();
    await expect.poll(() => page.locator('.assistant-loading').count()).toBe(1);
    expect(await page.locator('.assistant-empty').count()).toBe(0);
    history.release();
    await expect.poll(() => page.locator('.assistant-loading').count()).toBe(0);
    await page.locator('.assistant-compose input').fill('Explain the queue');
    await page.locator('.assistant-compose button').click();
    await expect.poll(() => sends).toBe(1);
    expect(await page.locator('.assistant-compose button').isDisabled()).toBe(true);
    expect(await page.locator('.assistant-compose button[aria-busy="true"] .loading-spinner').count()).toBe(1);
    send.release();
    await expect.poll(() => page.locator('.assistant-loading').count()).toBe(0);
    expect(await page.locator('.assistant-body').textContent()).toContain('Done');
});

test('boot feedback is visible before the entry loads and clears after mounting', async () => {
    pageErrors = [];
    page = await browser.newPage({ reducedMotion: 'no-preference' });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const gate = deferred();
    await page.route(origin + '/build/' + entry.file, async (route) => {
        await gate.promise;
        await route.continue();
    });
    const navigation = page.goto(origin + '/dashboard', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.locator('#app-boot').isVisible()).toBe(true);
    expect(await page.locator('#app-boot').textContent()).toContain('Loading page');
    const spinner = await page.locator('.boot-spinner').evaluate((node) => getComputedStyle(node).animationName);
    expect(spinner).toBe('boot-spin');
    gate.release();
    await navigation;
    await expect.poll(() => page.locator('#app-boot').count()).toBe(0);
});

test('analysis shows skeleton feedback until details fail and offers a working retry', async () => {
    await open('/messages');
    const gate = deferred();
    await page.route('**/api/v1/messages/message-1', async (route) => {
        await gate.promise;
        await route.fulfill({ status: 500, body: '{}' });
    });
    await page.getByRole('button', { name: 'See reasoning chain, evidence & history' }).click();
    await expect.poll(() => page.locator('.analysis-details .loading-skeleton-list').count()).toBe(1);
    expect(await page.locator('.analysis-expand .loading-spinner').count()).toBe(1);
    gate.release();
    await expect.poll(() => page.locator('.analysis-detail-error').count()).toBe(1);
    expect(await page.locator('.analysis-details .loading-skeleton-list').count()).toBe(0);
    await page.unroute('**/api/v1/messages/message-1');
    await page.route('**/api/v1/messages/message-1', (route) =>
        route.fulfill({ json: { ...message(), verdict_categories: [], evidence: [], runs: [], edits: [] } }),
    );
    await page.locator('.analysis-detail-error button').click();
    await expect.poll(() => page.locator('.analysis-detail-error').count()).toBe(0);
    await settled();
});

test('locale form keeps its payload and indicates pending document navigation', async () => {
    await open('/messages');
    const gate = deferred();
    let payload = '';
    await page.route(origin + '/locale', async (route) => {
        payload = route.request().postData() ?? '';
        await gate.promise;
        await route.fulfill({ status: 303, headers: { Location: '/messages' }, body: '' });
    });
    await page.locator('#gmw-locale').selectOption('id');
    await page.locator('.language-submit').click({ noWaitAfter: true });
    await expect.poll(() => page.locator('.language-switcher[aria-busy="true"]').count()).toBe(1);
    expect(await page.locator('.language-submit').isDisabled()).toBe(true);
    await expect.poll(() => payload).toContain('locale=id');
    expect(payload).toContain('_token=test-token');
    const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded' });
    gate.release();
    await navigation;
    await expect.poll(() => page.locator('.language-submit').isEnabled()).toBe(true);
});
