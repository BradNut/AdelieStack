import { type Breadcrumb, createTransport, type ErrorEvent, initAndBind, type QueryParams, type StreamedSpanJSON, startSpan } from '@sentry/core';
import { ServerRuntimeClient } from '@sentry/core/server';
import { describe, expect, it } from 'vitest';
import { getUrlRedactionSentryOptions } from './sentry';

const TOKEN = 'reset-token-secret';
const ORIGIN = 'https://adelie.example';
const RESET_PAGE = `/password/reset?token=${TOKEN}`;

const { beforeSend, beforeBreadcrumb, beforeSendSpan } = getUrlRedactionSentryOptions();

/** An error raised on the reset page, as the SvelteKit server SDK reports it. */
function resetPageErrorEvent(): ErrorEvent {
  return {
    type: undefined,
    message: 'Reset failed',
    request: {
      url: `${ORIGIN}${RESET_PAGE}`,
      method: 'POST',
      query_string: `token=${TOKEN}`,
      headers: { referer: `${ORIGIN}${RESET_PAGE}`, accept: 'text/html' },
    },
  };
}

describe('getUrlRedactionSentryOptions', () => {
  describe('beforeSend', () => {
    it('leaves no Token anywhere in a reset-page error event', () => {
      const event = beforeSend(resetPageErrorEvent());

      expect(JSON.stringify(event)).not.toContain(TOKEN);
      expect(event?.request).toEqual({
        url: `${ORIGIN}/password/reset?token=[REDACTED]`,
        method: 'POST',
        query_string: 'token=[REDACTED]',
        headers: { referer: `${ORIGIN}/password/reset?token=[REDACTED]`, accept: 'text/html' },
      });
    });

    it.each<[string, QueryParams, QueryParams]>([
      ['key/value pairs', [['token', TOKEN]], [['token', '[REDACTED]']]],
      ['an object', { token: TOKEN }, { token: '[REDACTED]' }],
    ])('redacts query values written as %s', (_form, queryString, expected) => {
      const event = beforeSend({ type: undefined, request: { query_string: queryString } });

      expect(event?.request?.query_string).toEqual(expected);
    });

    it.each(['Referer', 'REFERER'])('redacts a %s header whatever its casing', (header) => {
      const event = beforeSend({ type: undefined, request: { headers: { [header]: `${ORIGIN}${RESET_PAGE}` } } });

      expect(event?.request?.headers).toEqual({ [header]: `${ORIGIN}/password/reset?token=[REDACTED]` });
    });

    it('redacts the Token in a transaction name that is the request path', () => {
      const event = beforeSend({ type: undefined, transaction: `GET /api/auth/reset-password/${TOKEN}` });

      expect(event.transaction).toBe('GET /api/auth/reset-password/[REDACTED]');
    });

    it('leaves an event without a Token unchanged', () => {
      const event: ErrorEvent = {
        type: undefined,
        message: 'Boom',
        transaction: 'GET /profile',
        request: { url: `${ORIGIN}/profile`, method: 'GET', headers: { referer: `${ORIGIN}/` } },
      };

      expect(beforeSend(structuredClone(event))).toEqual(event);
    });
  });

  describe('beforeBreadcrumb', () => {
    it('leaves no Token in a navigation breadcrumb', () => {
      const breadcrumb = beforeBreadcrumb({ category: 'navigation', data: { from: RESET_PAGE, to: `/password/reset?token=${TOKEN}&step=2` } });

      expect(JSON.stringify(breadcrumb)).not.toContain(TOKEN);
      expect(breadcrumb.data).toEqual({ from: '/password/reset?token=[REDACTED]', to: '/password/reset?token=[REDACTED]&step=[REDACTED]' });
    });

    it('leaves no Token in a fetch breadcrumb', () => {
      const breadcrumb = beforeBreadcrumb({
        category: 'fetch',
        type: 'http',
        data: { method: 'GET', url: `${ORIGIN}/api/auth/reset-password/${TOKEN}?callbackURL=%2Fpassword%2Freset`, status_code: 302 },
      });

      expect(JSON.stringify(breadcrumb)).not.toContain(TOKEN);
      expect(breadcrumb.data?.url).toBe(`${ORIGIN}/api/auth/reset-password/[REDACTED]?callbackURL=[REDACTED]`);
    });

    it('leaves a breadcrumb without a Token unchanged', () => {
      const breadcrumb: Breadcrumb = { category: 'navigation', message: 'Moved', data: { from: '/', to: '/profile' } };

      expect(beforeBreadcrumb(structuredClone(breadcrumb))).toEqual(breadcrumb);
    });
  });

  describe('beforeSendSpan', () => {
    function span(overrides: Partial<StreamedSpanJSON>): StreamedSpanJSON {
      return {
        trace_id: 'a'.repeat(32),
        span_id: 'b'.repeat(16),
        name: 'resolve',
        start_timestamp: 1,
        end_timestamp: 2,
        status: 'ok',
        is_segment: false,
        attributes: {},
        ...overrides,
      };
    }

    it('leaves no Token in the name or attributes of a span', () => {
      const redacted = beforeSendSpan(
        span({
          name: `GET ${ORIGIN}/api/auth/reset-password/${TOKEN}`,
          attributes: {
            'sentry.segment.name': `GET /api/auth/reset-password/${TOKEN}`,
            'url.full': `${ORIGIN}${RESET_PAGE}`,
            'url.path': `/api/auth/reset-password/${TOKEN}`,
            'url.query': `token=${TOKEN}`,
            'http.request.header.referer': [`${ORIGIN}${RESET_PAGE}`],
            'http.request.method': 'GET',
          },
        }),
      );

      expect(JSON.stringify(redacted)).not.toContain(TOKEN);
      expect(redacted.name).toBe(`GET ${ORIGIN}/api/auth/reset-password/[REDACTED]`);
      expect(redacted.attributes).toEqual({
        'sentry.segment.name': 'GET /api/auth/reset-password/[REDACTED]',
        'url.full': `${ORIGIN}/password/reset?token=[REDACTED]`,
        'url.path': '/api/auth/reset-password/[REDACTED]',
        'url.query': 'token=[REDACTED]',
        'http.request.header.referer': [`${ORIGIN}/password/reset?token=[REDACTED]`],
        'http.request.method': 'GET',
      });
    });

    it('redacts a Referer written as a single value', () => {
      const redacted = beforeSendSpan(span({ attributes: { 'http.request.header.referer': `${ORIGIN}${RESET_PAGE}` } }));

      expect(redacted.attributes['http.request.header.referer']).toBe(`${ORIGIN}/password/reset?token=[REDACTED]`);
    });

    it.each(['GET /users/[id]', 'SELECT * FROM users WHERE id = ?', 'resolve'])('leaves a span named "%s" without a Token unchanged', (name) => {
      const original = span({
        name,
        attributes: { 'sentry.segment.name': 'GET /profile', 'url.full': `${ORIGIN}/profile`, 'http.response.status_code': 200 },
      });

      expect(beforeSendSpan(structuredClone(original))).toEqual(original);
    });
  });

  // Runs the real SDK, so an upgrade that stops calling one of the hooks fails here.
  it('is applied by Sentry to the errors and spans it sends', async () => {
    const sent: string[] = [];
    const client = initAndBind(ServerRuntimeClient, {
      dsn: 'https://key@sentry.example/1',
      tracesSampleRate: 1,
      integrations: [],
      stackParser: () => [],
      transport: (options) =>
        createTransport(options, async ({ body }) => {
          sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
          return { statusCode: 200 };
        }),
      ...getUrlRedactionSentryOptions(),
    });

    // Marked as named after its URL, as Sentry's HTTP instrumentation does; that keeps the name out of the envelope header.
    startSpan(
      { name: `GET /api/auth/reset-password/${TOKEN}`, attributes: { 'sentry.segment.name.source': 'url', 'url.full': `${ORIGIN}${RESET_PAGE}` } },
      () => {
        client.captureEvent({ message: 'Reset failed', transaction: `GET /api/auth/reset-password/${TOKEN}` });
      },
    );
    await client.flush();
    await client.close();

    const envelopes = sent.join('\n');
    expect(envelopes).toContain('Reset failed');
    expect(envelopes).toContain('"url.full"');
    expect(envelopes).toContain('[REDACTED]');
    expect(envelopes).not.toContain(TOKEN);
  });
});
