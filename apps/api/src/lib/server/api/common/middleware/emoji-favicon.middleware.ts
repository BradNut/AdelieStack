import type { MiddlewareHandler } from 'hono';

/** The file browsers request a site icon from when the page names none. */
export const FAVICON_FILE = '/favicon.ico';

const SVG_CONTENT_TYPE = 'image/svg+xml';

/** An SVG icon that draws `emoji`, so a browser opening an API URL directly gets an icon instead of a 404. */
function emojiSvg(emoji: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" x="-0.1em" font-size="90">${emoji}</text></svg>`;
}

/**
 * Answers `GET {basePath}/favicon.ico` with an SVG of `emoji`; any other request passes through. `c.req.path` is the
 * full request path, base path included, so the base path is passed in rather than assumed to be `/`.
 */
export function serveEmojiFavicon(emoji: string, basePath = ''): MiddlewareHandler {
  const svg = emojiSvg(emoji);
  const faviconPath = `${basePath}${FAVICON_FILE}`;
  return async (c, next) => {
    if (c.req.method !== 'GET' || c.req.path !== faviconPath) return next();
    c.header('Content-Type', SVG_CONTENT_TYPE);
    return c.body(svg);
  };
}
