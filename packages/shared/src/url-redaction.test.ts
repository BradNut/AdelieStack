import { describe, expect, it } from 'vitest';
import {
  redactedQuery,
  redactedSpanAttribute,
  redactedSpanName,
  redactedUrl,
  redactedUrlAttributes,
  URL_SPAN_ATTRIBUTE_KEYS,
  urlWithoutOrigin,
} from './url-redaction';

const TOKEN = 'reset-token-secret';

describe('redactedUrl', () => {
  it('replaces a password-reset Token in the path', () => {
    const redacted = redactedUrl(`/api/auth/reset-password/${TOKEN}`);

    expect(redacted).toBe('/api/auth/reset-password/[REDACTED]');
    expect(redacted).not.toContain(TOKEN);
  });

  it.each([
    ['extra segments after the Token', `/api/auth/reset-password/${TOKEN}/extra`, '/api/auth/reset-password/[REDACTED]'],
    ['a different letter case', `/api/auth/RESET-PASSWORD/${TOKEN}`, '/api/auth/RESET-PASSWORD/[REDACTED]'],
    ['a doubled slash', `/api/auth//reset-password//${TOKEN}`, '/api/auth//reset-password//[REDACTED]'],
    ['a percent-encoded route name', `/api/auth/reset%2Dpassword/${TOKEN}`, '/api/auth/reset-password/[REDACTED]'],
    ['an encoded slash', `/api/auth/reset-password%2F${TOKEN}`, '/api/auth/reset-password/[REDACTED]'],
    ['a lower-case encoded slash', `/api/auth/reset-password%2f${TOKEN}`, '/api/auth/reset-password/[REDACTED]'],
    ['a double-encoded route name', `/api/auth/reset%252Dpassword/${TOKEN}`, '/api/auth/reset-password/[REDACTED]'],
    ['a triple-encoded slash', `/api/auth/reset-password%25252F${TOKEN}`, '/api/auth/reset-password/[REDACTED]'],
    ['encoded hex digits in an escape', `/api/auth/reset%%32%44password/${TOKEN}`, '/api/auth/reset-password/[REDACTED]'],
    ['an encoded query separator', `/api/auth/reset-password%3Ftoken=${TOKEN}`, '/api/auth/reset-password?[REDACTED]'],
    ['an encoded backslash', `/api/auth/reset-password%5C${TOKEN}`, '/api/auth/reset-password\\[REDACTED]'],
    ['encoding nested past the decode-pass limit', `/api/auth/reset%${'25'.repeat(12)}2Dpassword/${TOKEN}`, '[REDACTED]'],
    ['a trailing line feed', `/api/auth/reset-password/${TOKEN}%0A`, '/api/auth/reset-password/[REDACTED]'],
    ['an interior line feed', '/api/auth/reset-password/reset-token%0Asecret', '/api/auth/reset-password/[REDACTED]'],
    ['a trailing CRLF', `/api/auth/reset-password/${TOKEN}%0D%0A`, '/api/auth/reset-password/[REDACTED]'],
    ['a trailing paragraph separator', `/api/auth/reset-password/${TOKEN}%E2%80%A9`, '/api/auth/reset-password/[REDACTED]'],
    ['a leading line separator', `/api/auth/reset-password/%E2%80%A8${TOKEN}`, '/api/auth/reset-password/[REDACTED]'],
    ['a raw line feed', `/api/auth/reset-password/${TOKEN}\n`, '/api/auth/reset-password/[REDACTED]'],
  ])('redacts a reset Token with %s', (_case, url, expected) => {
    const redacted = redactedUrl(url);

    expect(redacted).toBe(expected);
    expect(redacted).not.toMatch(/token.?secret/);
  });

  it('withholds a path nested past the decode-pass limit but keeps the query parameter names', () => {
    expect(redactedUrl(`/api/users/a%${'25'.repeat(12)}20b?page=2`)).toBe('[REDACTED]?page=[REDACTED]');
  });

  it.each([
    ['a verification Token', '/api/auth/verify-email?token=verify-token-secret', '/api/auth/verify-email?token=[REDACTED]'],
    ['a reset Token', '/password/reset?token=reset-token-secret', '/password/reset?token=[REDACTED]'],
    [
      'an OAuth code and state',
      '/api/auth/callback/google?code=oauth-code-secret&state=oauth-state-secret',
      '/api/auth/callback/google?code=[REDACTED]&state=[REDACTED]',
    ],
    ['a repeated parameter', '/search?tag=one-secret&tag=two-secret', '/search?tag=[REDACTED]&tag=[REDACTED]'],
    ['a value holding `=`', '/api/auth/verify-email?token=abc=def-secret', '/api/auth/verify-email?token=[REDACTED]'],
    ['an encoded parameter value', '/x?callbackURL=%2Fsettings%3Fq%3Dlookup-secret', '/x?callbackURL=[REDACTED]'],
    [
      'a Token in both the path and the query',
      `/api/auth/reset-password/${TOKEN}?callbackURL=/reset-secret`,
      '/api/auth/reset-password/[REDACTED]?callbackURL=[REDACTED]',
    ],
  ])('keeps the parameter names but no values of a query with %s', (_case, url, expected) => {
    const redacted = redactedUrl(url);

    expect(redacted).toBe(expected);
    expect(redacted).not.toMatch(/secret/);
  });

  it.each([
    ['an empty value', '/search?q=&page=', '/search?q=&page='],
    ['a parameter without a value', '/search?debug', '/search?debug'],
    ['an empty query', '/search?', '/search?'],
    ['empty parameters', '/search?&&q=x', '/search?&&q=[REDACTED]'],
  ])('keeps %s as it is', (_case, url, expected) => {
    expect(redactedUrl(url)).toBe(expected);
  });

  it('redacts a full URL the same way as its path and query', () => {
    const path = `/api/auth/reset-password/${TOKEN}?callbackURL=%2Freset`;
    const redactedPath = '/api/auth/reset-password/[REDACTED]?callbackURL=[REDACTED]';

    expect(redactedUrl(path)).toBe(redactedPath);
    expect(redactedUrl(`https://app.example.com:8443${path}`)).toBe(`https://app.example.com:8443${redactedPath}`);
    expect(redactedUrl(`http://localhost:5173/password/reset?token=${TOKEN}`)).toBe('http://localhost:5173/password/reset?token=[REDACTED]');
  });

  it('does not mistake an origin for a reset route', () => {
    expect(redactedUrl(`https://reset-password.example.com/api/auth/reset-password/${TOKEN}`)).toBe(
      'https://reset-password.example.com/api/auth/reset-password/[REDACTED]',
    );
  });

  it('withholds a fragment, which can hold a Token in the browser', () => {
    expect(redactedUrl(`https://app.example.com/password/reset#token=${TOKEN}`)).toBe('https://app.example.com/password/reset#[REDACTED]');
  });

  it.each([
    ['the reset-password endpoint without a Token', '/api/auth/reset-password'],
    ['a route that only starts with the reset-password name', '/api/auth/reset-password-help/topic'],
    ['a route name continued by a letter', '/api/auth/reset-passwordx/topic'],
    ['a route name continued by an underscore', '/api/auth/reset-password_x/topic'],
    ['an ordinary route', '/api/users/me'],
    ['the reset-password endpoint with a trailing slash', '/api/auth/reset-password/'],
    ['an encoded look-alike of a longer route name', '/api/auth/reset-password%252Dhelp/topic'],
    ['an encoded slash on another route', '/api/users%2Fme'],
    ['a double-encoded character on another route', '/api/users/a%2520b'],
    ['a multi-byte escape', '/api/users/%E2%80%A8caf%C3%A9'],
    ['an invalid escape', '/api/users/100%'],
    ['an empty path', ''],
    ['a full URL with nothing to redact', 'https://app.example.com/settings/profile'],
    ['an empty fragment', 'https://app.example.com/settings#'],
  ])('returns %s byte-for-byte unchanged', (_case, url) => {
    expect(redactedUrl(url)).toBe(url);
  });
});

describe('redactedQuery', () => {
  it('redacts a query string given without its `?`, as `url.query` and Sentry hold it', () => {
    expect(redactedQuery('token=verify-token-secret&callbackURL=%2F')).toBe('token=[REDACTED]&callbackURL=[REDACTED]');
  });

  it('keeps an empty query string empty', () => {
    expect(redactedQuery('')).toBe('');
  });
});

describe('URL_SPAN_ATTRIBUTE_KEYS', () => {
  it('lists every span attribute key that carries a URL or part of one', () => {
    expect([...URL_SPAN_ATTRIBUTE_KEYS].sort()).toEqual(['http.target', 'http.url', 'url.fragment', 'url.full', 'url.path', 'url.query']);
  });
});

describe('redactedSpanAttribute', () => {
  it.each([
    [
      'url.full',
      'https://example.com/api/auth/reset-password/secret?next=%2F',
      'https://example.com/api/auth/reset-password/[REDACTED]?next=[REDACTED]',
    ],
    ['url.path', '/api/auth/reset-password/secret', '/api/auth/reset-password/[REDACTED]'],
    ['http.target', '/verify-email?token=secret', '/verify-email?token=[REDACTED]'],
    ['http.url', 'http://localhost/verify-email?token=secret', 'http://localhost/verify-email?token=[REDACTED]'],
    ['url.query', 'token=secret&code=abc', 'token=[REDACTED]&code=[REDACTED]'],
    ['url.query', '?token=secret', '?token=[REDACTED]'],
    ['url.fragment', 'token=secret', '[REDACTED]'],
  ])('redacts %s %j', (key, value, expected) => {
    expect(redactedSpanAttribute(key, value)).toBe(expected);
  });

  it('keeps a value with nothing to redact unchanged', () => {
    expect(redactedSpanAttribute('url.path', '/api/users/42')).toBe('/api/users/42');
    expect(redactedSpanAttribute('url.query', '')).toBe('');
    expect(redactedSpanAttribute('url.fragment', '')).toBe('');
  });
});

describe('redactedUrlAttributes', () => {
  it('redacts each URL attribute by its key and keeps every other attribute', () => {
    const attributes = {
      'url.full': `https://example.com/api/auth/reset-password/${TOKEN}?next=%2F`,
      'url.query': `token=${TOKEN}`,
      'url.fragment': `token=${TOKEN}`,
      'http.request.method': 'GET',
      'http.response.status_code': 200,
    };

    expect(redactedUrlAttributes(attributes)).toEqual({
      'url.full': 'https://example.com/api/auth/reset-password/[REDACTED]?next=[REDACTED]',
      'url.query': 'token=[REDACTED]',
      'url.fragment': '[REDACTED]',
      'http.request.method': 'GET',
      'http.response.status_code': 200,
    });
    expect(attributes['url.query']).toBe(`token=${TOKEN}`);
  });

  it('returns the same object when nothing needs redacting', () => {
    const attributes = { 'url.full': 'https://example.com/api/users/42', 'url.query': '', 'url.path': ['not', 'a', 'string'] };

    expect(redactedUrlAttributes(attributes)).toBe(attributes);
  });

  it('redacts only the keys it is given', () => {
    const data = { to: `/password/reset?token=${TOKEN}`, 'url.full': `/verify-email?token=${TOKEN}` };

    expect(redactedUrlAttributes(data, ['to'])).toEqual({ to: '/password/reset?token=[REDACTED]', 'url.full': `/verify-email?token=${TOKEN}` });
  });
});

describe('redactedSpanName', () => {
  it.each([
    [
      'a method and a full URL',
      `GET https://example.com/api/auth/reset-password/${TOKEN}`,
      'GET https://example.com/api/auth/reset-password/[REDACTED]',
    ],
    ['a method and a path with a query', `POST /verify-email?token=${TOKEN}`, 'POST /verify-email?token=[REDACTED]'],
    ['a bare path', `/api/auth/reset-password/${TOKEN}`, '/api/auth/reset-password/[REDACTED]'],
    ['a bare full URL', `https://example.com/password/reset#token=${TOKEN}`, 'https://example.com/password/reset#[REDACTED]'],
  ])('redacts a name made of %s', (_case, name, expected) => {
    expect(redactedSpanName(name)).toBe(expected);
  });

  it.each([
    ['a route id', 'GET /password/reset'],
    ['a parameterised route id', 'GET /users/[id]'],
    ['a method alone', 'GET'],
    ['a database statement', 'SELECT * FROM users WHERE token = ?'],
    ['a function name', 'resolve'],
    ['an empty name', ''],
  ])('returns %s byte-for-byte unchanged', (_case, name) => {
    expect(redactedSpanName(name)).toBe(name);
  });
});

describe('urlWithoutOrigin', () => {
  it.each([
    ['a full URL', 'https://api.example.com/api/users/caf%C3%A9?x=1#top', '/api/users/caf%C3%A9?x=1#top'],
    ['a URL with only an origin', 'https://api.example.com', ''],
    ['a path with a query', '/api/users?x=1', '/api/users?x=1'],
  ])('keeps everything after the origin of %s', (_case, url, expected) => {
    expect(urlWithoutOrigin(url)).toBe(expected);
  });
});
