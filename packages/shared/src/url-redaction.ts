import {
  ATTR_URL_FRAGMENT,
  ATTR_URL_FULL,
  ATTR_URL_PATH,
  ATTR_URL_QUERY,
  SEMATTRS_HTTP_TARGET,
  SEMATTRS_HTTP_URL,
} from '@opentelemetry/semantic-conventions';
import { RESET_PASSWORD_PATH } from './constants/auth-paths';

/** What stands in for a secret outside the process: a Token in a URL, a password or query parameters in an error's text. */
export const REDACTED = '[REDACTED]';

/**
 * Span attribute keys that hold a URL or part of one, written by `@hono/otel` (`url.full`), the HTTP server
 * instrumentation (`url.path`, `url.query`, and the older `http.target`, `http.url`), undici `fetch` (`url.full`) and
 * Sentry's HTTP spans (`url.fragment` too). Each value goes through {@link redactedSpanAttribute} before it leaves the
 * process.
 */
export const URL_SPAN_ATTRIBUTE_KEYS = [
  ATTR_URL_FULL,
  ATTR_URL_PATH,
  ATTR_URL_QUERY,
  ATTR_URL_FRAGMENT,
  // Deprecated keys, kept on purpose: older instrumentation still emits them.
  SEMATTRS_HTTP_TARGET,
  SEMATTRS_HTTP_URL,
] as const;

/**
 * Better Auth's emailed password-reset link is the one route that carries a Token in its path.
 * Any separator counts, so a route name followed by an encoded `/`, `?` or `\` is still a Token, while
 * `-`, `_` and letters continue a different route name.
 */
const RESET_PASSWORD_TOKEN_PATTERN = new RegExp(`(${RESET_PASSWORD_PATH}(?:/+|[^\\w/-])).+$`, 'is');

/** Only ASCII escapes can spell the route name or a separator. Multi-byte ones stay encoded and never throw. */
const ASCII_PERCENT_ESCAPE_PATTERN = /%([0-7][0-9a-f])/gi;

/** Deeper than any real client or proxy re-encodes, and small enough that a crafted path costs next to nothing to decode. */
const MAX_PERCENT_DECODE_PASSES = 5;

/** An optional `scheme://authority`, then the path, an optional `?query` and an optional `#fragment`. Always matches. */
const URL_PARTS_PATTERN = /^([a-z][a-z\d+.-]*:\/\/[^/?#]*)?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/is;

/**
 * A span or transaction name that is a URL: an optional upper-case HTTP method and a space, then a path or a full
 * URL, as `@sentry/core` names HTTP spans (`GET https://host/path`) and URL-sourced transactions (`GET /path`).
 */
const URL_SPAN_NAME_PATTERN = /^([A-Z]+ )?((?:[a-zA-Z][a-zA-Z\d+.-]*:\/\/|\/).*)$/s;

const QUERY_PARAMETER_SEPARATOR = '&';
const QUERY_VALUE_SEPARATOR = '=';

/** `path` with its ASCII escapes decoded to a fixed point, or null if it is still changing after the pass limit. */
function percentDecodedAscii(path: string): string | null {
  let current = path;
  for (let pass = 0; pass < MAX_PERCENT_DECODE_PASSES; pass++) {
    const next = current.replace(ASCII_PERCENT_ESCAPE_PATTERN, (_escape, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    if (next === current) return current;
    current = next;
  }
  return null;
}

/**
 * `path` without a password-reset Token. Servers decode the path once at most and leave `%2F` and `%25` encoded,
 * so matching runs on a fully decoded copy. A path without a Token keeps its original spelling; a path nested past
 * the pass limit is withheld entirely.
 */
function redactedPath(path: string): string {
  const decoded = percentDecodedAscii(path);
  if (decoded === null) return REDACTED;

  const redacted = decoded.replace(RESET_PASSWORD_TOKEN_PATTERN, `$1${REDACTED}`);
  return redacted === decoded ? path : redacted;
}

/**
 * A query string (without its leading `?`) with every parameter name kept and every non-empty value replaced with
 * {@link REDACTED}. Any value may be a secret (a verification Token, an OAuth `code` or `state`), so none is kept.
 */
export function redactedQuery(query: string): string {
  return query
    .split(QUERY_PARAMETER_SEPARATOR)
    .map((parameter) => {
      const valueStart = parameter.indexOf(QUERY_VALUE_SEPARATOR) + 1;
      if (valueStart === 0 || valueStart === parameter.length) return parameter;
      return `${parameter.slice(0, valueStart)}${REDACTED}`;
    })
    .join(QUERY_PARAMETER_SEPARATOR);
}

/** A fragment (without its leading `#`) withheld whole when it holds anything, since a browser keeps a Token there. */
function redactedFragment(fragment: string): string {
  return fragment ? REDACTED : fragment;
}

/** `url` without its `scheme://authority`, if it has one: the path, query and fragment, spelled as given. */
export function urlWithoutOrigin(url: string): string {
  const [, origin = ''] = URL_PARTS_PATTERN.exec(url) ?? [];
  return url.slice(origin.length);
}

/**
 * How a URL is shown outside the process (logs, spans, error reports). Accepts a full URL or a path with an optional
 * query. A password-reset Token in the path becomes {@link REDACTED}; every query parameter keeps its name and loses
 * its value; a fragment, which a browser never sends but may hold a Token, is withheld. A URL with nothing to redact
 * comes back byte-for-byte unchanged.
 */
export function redactedUrl(url: string): string {
  const [, origin = '', path = '', query, fragment] = URL_PARTS_PATTERN.exec(url) ?? [];
  const redactedQueryPart = query === undefined ? '' : `?${redactedQuery(query)}`;
  const redactedFragmentPart = fragment === undefined ? '' : `#${redactedFragment(fragment)}`;
  return `${origin}${redactedPath(path)}${redactedQueryPart}${redactedFragmentPart}`;
}

/**
 * How a span or transaction name is shown outside the process. A name that is a URL, with or without a leading HTTP
 * method, goes through {@link redactedUrl}; any other name (a function, a database statement) and a URL with nothing
 * to redact, such as a route id like `GET /password/reset`, comes back byte-for-byte unchanged.
 */
export function redactedSpanName(name: string): string {
  const match = URL_SPAN_NAME_PATTERN.exec(name);
  if (!match) return name;
  const [, method = '', url = ''] = match;
  return `${method}${redactedUrl(url)}`;
}

/**
 * How the value of a span attribute listed in {@link URL_SPAN_ATTRIBUTE_KEYS} is shown outside the process.
 * `url.query` and `url.fragment` hold their part without its leading `?` or `#`, so {@link redactedUrl} would take
 * them for a path and keep them; they are redacted as the query or fragment of a URL instead. Every other key holds a
 * full URL or a path.
 */
export function redactedSpanAttribute(key: string, value: string): string {
  if (key === ATTR_URL_QUERY) return redactedQuery(value);
  if (key === ATTR_URL_FRAGMENT) return redactedFragment(value);
  return redactedUrl(value);
}

/**
 * `attributes` with each of `keys` that holds a string redacted by {@link redactedSpanAttribute}: the attributes of a
 * span, or any other record that holds URLs. Returns the same object when nothing changed, otherwise a copy; the
 * original is never changed.
 */
export function redactedUrlAttributes<T extends Record<string, unknown>>(attributes: T, keys: readonly string[] = URL_SPAN_ATTRIBUTE_KEYS): T {
  let redacted: Record<string, unknown> | undefined;
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value !== 'string') continue;
    const redactedValue = redactedSpanAttribute(key, value);
    if (redactedValue === value) continue;
    redacted ??= { ...attributes };
    redacted[key] = redactedValue;
  }
  return (redacted as T | undefined) ?? attributes;
}
