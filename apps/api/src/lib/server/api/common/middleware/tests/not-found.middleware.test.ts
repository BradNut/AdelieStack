import { notFoundMessage, StatusCodes } from '@adelie/shared';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { notFound } from '#lib/server/api/common/middleware/not-found.middleware';

function buildApp() {
  return new Hono()
    .basePath('/api')
    .get('/known', (c) => c.json({ ok: true }))
    .notFound(notFound);
}

describe('notFound', () => {
  it('answers an unmatched path with a 404 and notFoundMessage JSON naming the full path', async () => {
    const res = await buildApp().request('/api/missing?token=x');

    expect(res.status).toBe(StatusCodes.NOT_FOUND);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ message: notFoundMessage('/api/missing') });
  });

  it('answers an unmatched method on a known path the same way', async () => {
    const res = await buildApp().request('/api/known', { method: 'DELETE' });

    expect(res.status).toBe(StatusCodes.NOT_FOUND);
    expect(await res.json()).toEqual({ message: notFoundMessage('/api/known') });
  });

  it('leaves matched routes alone', async () => {
    const res = await buildApp().request('/api/known');

    expect(res.status).toBe(StatusCodes.OK);
    expect(await res.json()).toEqual({ ok: true });
  });
});
