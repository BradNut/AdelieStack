import { API_BASE_PATH, StatusCodes } from '@adelie/shared';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { FAVICON_FILE, serveEmojiFavicon } from '#lib/server/api/common/middleware/emoji-favicon.middleware';

const EMOJI = '📝';
const FALLTHROUGH = 'next handler';

/** Mounted under the API base path like the real app, with a catch-all to show which requests pass through. */
function buildApp(basePath = API_BASE_PATH) {
  return new Hono()
    .basePath(basePath)
    .use(serveEmojiFavicon(EMOJI, basePath))
    .all('*', (c) => c.text(FALLTHROUGH));
}

describe('serveEmojiFavicon', () => {
  it('answers GET for the favicon under the base path with an SVG of the emoji', async () => {
    const res = await buildApp().request(`${API_BASE_PATH}${FAVICON_FILE}`);

    expect(res.status).toBe(StatusCodes.OK);
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    const svg = await res.text();
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain(EMOJI);
  });

  it('serves at the root when no base path is given', async () => {
    const app = new Hono().use(serveEmojiFavicon(EMOJI)).all('*', (c) => c.text(FALLTHROUGH));

    expect(await (await app.request(FAVICON_FILE)).text()).toContain(EMOJI);
  });

  it.each([
    ['another path', 'GET', `${API_BASE_PATH}/healthz`],
    ['the favicon file without the base path', 'GET', FAVICON_FILE],
    ['the favicon file nested deeper', 'GET', `${API_BASE_PATH}/users${FAVICON_FILE}`],
    ['a non-GET request for the favicon', 'POST', `${API_BASE_PATH}${FAVICON_FILE}`],
  ])('passes %s through', async (_case, method, path) => {
    const app = new Hono().use(serveEmojiFavicon(EMOJI, API_BASE_PATH)).all('*', (c) => c.text(FALLTHROUGH));

    expect(await (await app.request(path, { method })).text()).toBe(FALLTHROUGH);
  });
});
