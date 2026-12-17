import { Hono } from 'hono';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { requestLogger } from '#lib/server/api/common/middleware/request-logger.middleware';

const TOKEN = 'reset-token-secret';

/** Sends one request through the request logger and returns the entries it wrote. */
async function logEntriesFor(url: string): Promise<Record<string, unknown>[]> {
  const entries: Record<string, unknown>[] = [];
  const logger = pino({}, { write: (line: string) => entries.push(JSON.parse(line)) });
  const app = new Hono().use(requestLogger(logger)).get('*', (c) => c.text('ok'));

  await app.request(url);

  return entries;
}

describe('requestLogger middleware', () => {
  it('logs the path and query without the origin, a Token or any query value', async () => {
    const entries = await logEntriesFor(`https://api.example.com/api/auth/reset-password/${TOKEN}?callbackURL=%2Fpassword%2Freset`);

    expect(JSON.stringify(entries)).not.toContain(TOKEN);
    expect(entries).toEqual([
      expect.objectContaining({
        msg: 'Request completed',
        req: { method: 'GET', url: '/api/auth/reset-password/[REDACTED]?callbackURL=[REDACTED]' },
        res: { status: 200 },
      }),
    ]);
  });

  it('logs the path as the client spelled it', async () => {
    const [entry] = await logEntriesFor('https://api.example.com/api/users/caf%C3%A9');

    expect(entry?.req).toEqual({ method: 'GET', url: '/api/users/caf%C3%A9' });
  });

  it('logs a URL with nothing to redact unchanged', async () => {
    const [entry] = await logEntriesFor('https://api.example.com/api/users/42');

    expect(entry?.req).toEqual({ method: 'GET', url: '/api/users/42' });
  });
});
