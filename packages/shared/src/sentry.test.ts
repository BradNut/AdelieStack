import type { Breadcrumb, ErrorEvent, QueryParams, TransactionEvent } from '@sentry/core';
import { describe, expect, it } from 'vitest';
import { getUrlRedactionSentryOptions } from './sentry';

const TOKEN = 'reset-token-secret';
const ORIGIN = 'https://adelie.example';
const RESET_PAGE = `/password/reset?token=${TOKEN}`;

const { beforeSend, beforeBreadcrumb, beforeSendTransaction } = getUrlRedactionSentryOptions();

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

    it('leaves an event without a Token unchanged', () => {
      const event: ErrorEvent = {
        type: undefined,
        message: 'Boom',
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

  describe('beforeSendTransaction', () => {
    /** A development-traced reset-page load whose proxied auth `fetch` span holds the Token in `url.full`. */
    function resetPageTransaction(): TransactionEvent {
      return {
        type: 'transaction',
        transaction: 'GET /password/reset',
        request: {
          url: `${ORIGIN}${RESET_PAGE}`,
          method: 'GET',
          query_string: [['token', TOKEN]],
          headers: { Referer: `${ORIGIN}${RESET_PAGE}` },
        },
        contexts: {
          trace: {
            trace_id: 'a'.repeat(32),
            span_id: 'b'.repeat(16),
            data: { 'url.full': `${ORIGIN}${RESET_PAGE}`, 'url.query': `token=${TOKEN}` },
          },
        },
        spans: [
          {
            span_id: 'c'.repeat(16),
            trace_id: 'a'.repeat(32),
            start_timestamp: 1,
            timestamp: 2,
            status: 'ok',
            op: 'http.client',
            // @sentry/core names an outgoing request's span `${method} ${url}`, the URL without its query but with its path.
            description: `GET ${ORIGIN}/api/auth/reset-password/${TOKEN}`,
            data: {
              'url.full': `${ORIGIN}/api/auth/reset-password/${TOKEN}`,
              'http.target': `/api/auth/reset-password/${TOKEN}`,
              'http.request.method': 'GET',
            },
          },
        ],
      };
    }

    it('leaves no Token anywhere in a reset-page transaction', () => {
      const transaction = beforeSendTransaction(resetPageTransaction());

      expect(JSON.stringify(transaction)).not.toContain(TOKEN);
      expect(transaction?.spans?.[0]?.description).toBe(`GET ${ORIGIN}/api/auth/reset-password/[REDACTED]`);
      expect(transaction?.spans?.[0]?.data).toEqual({
        'url.full': `${ORIGIN}/api/auth/reset-password/[REDACTED]`,
        'http.target': '/api/auth/reset-password/[REDACTED]',
        'http.request.method': 'GET',
      });
    });

    it('redacts a transaction named after its URL', () => {
      const transaction = beforeSendTransaction({ type: 'transaction', transaction: `GET /api/auth/reset-password/${TOKEN}` });

      expect(JSON.stringify(transaction)).not.toContain(TOKEN);
      expect(transaction?.transaction).toBe('GET /api/auth/reset-password/[REDACTED]');
    });

    it('leaves a transaction without a Token unchanged', () => {
      const transaction: TransactionEvent = {
        type: 'transaction',
        transaction: 'GET /profile',
        request: { url: `${ORIGIN}/profile`, method: 'GET' },
        contexts: { trace: { trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16), data: { 'url.full': `${ORIGIN}/profile` } } },
        spans: [
          { span_id: 'c'.repeat(16), trace_id: 'a'.repeat(32), start_timestamp: 1, status: 'ok', description: `GET ${ORIGIN}/api/me`, data: {} },
          { span_id: 'd'.repeat(16), trace_id: 'a'.repeat(32), start_timestamp: 1, status: 'ok', description: 'GET /users/[id]', data: {} },
          {
            span_id: 'e'.repeat(16),
            trace_id: 'a'.repeat(32),
            start_timestamp: 1,
            status: 'ok',
            description: 'SELECT * FROM users WHERE id = ?',
            data: {},
          },
          { span_id: 'f'.repeat(16), trace_id: 'a'.repeat(32), start_timestamp: 1, status: 'ok', description: 'resolve', data: {} },
        ],
      };

      expect(beforeSendTransaction(structuredClone(transaction))).toEqual(transaction);
    });
  });
});
