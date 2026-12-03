import { ATTR_URL_QUERY } from '@opentelemetry/semantic-conventions';
import type { Breadcrumb, ErrorEvent, Event, Options, QueryParams, RequestEventData, TransactionEvent } from '@sentry/core';
import { isDevelopmentEnvironment } from './constants/environment';
import { REDACTED, redactedQuery, redactedUrl, URL_SPAN_ATTRIBUTE_KEYS } from './url-redaction';

/**
 * Spotlight and default PII are development-only so they never reach staging or production. Sentry starts before the
 * env is validated, so this fails closed: only an explicit `development` turns them on, unset or unknown turns them off.
 */
export function getDevOnlySentryOptions(environment: string | undefined) {
  const isDevelopment = isDevelopmentEnvironment(environment);
  return { spotlight: isDevelopment, sendDefaultPii: isDevelopment };
}

const REFERER_HEADER = 'referer';

/** Breadcrumb `data` keys that hold a URL: `url` on fetch/xhr breadcrumbs, `from` and `to` on navigation ones. */
const URL_BREADCRUMB_DATA_KEYS = ['url', 'from', 'to'] as const;

/** `url.query` holds a query string without its `?`, so its values are redacted as a query rather than as a URL. */
function redactedUrlValue(key: string, value: string): string {
  return key === ATTR_URL_QUERY ? redactedQuery(value) : redactedUrl(value);
}

/** `data` with each of `keys` that holds a string redacted as a URL or a query. Other values are left as they are. */
function withRedactedUrls<T extends Record<string, unknown>>(data: T, keys: readonly string[]): T {
  const redacted: Record<string, unknown> = { ...data };
  for (const key of keys) {
    const value = redacted[key];
    if (typeof value === 'string') redacted[key] = redactedUrlValue(key, value);
  }
  return redacted as T;
}

/** `query_string` with every parameter name kept and every non-empty value redacted, whichever form the SDK wrote. */
function redactedQueryParams(query: QueryParams): QueryParams {
  if (typeof query === 'string') return redactedQuery(query);
  if (Array.isArray(query)) return query.map(([name, value]) => [name, value ? REDACTED : value]);
  return Object.fromEntries(Object.entries(query).map(([name, value]) => [name, value ? REDACTED : value]));
}

/** `headers` with any `Referer`, whatever its casing, redacted like a URL. */
function redactedHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name, name.toLowerCase() === REFERER_HEADER ? redactedUrl(value) : value]),
  );
}

function redactedRequest(request: RequestEventData): RequestEventData {
  return {
    ...request,
    ...(request.url !== undefined && { url: redactedUrl(request.url) }),
    ...(request.query_string !== undefined && { query_string: redactedQueryParams(request.query_string) }),
    ...(request.headers !== undefined && { headers: redactedHeaders(request.headers) }),
  };
}

function withRedactedRequest<T extends Event>(event: T): T {
  return event.request ? { ...event, request: redactedRequest(event.request) } : event;
}

/**
 * A transaction redacted like an error event, plus the URL attributes in its root span (`contexts.trace.data`) and in
 * each child span's `data`, which development tracing fills with `url.full` and friends.
 */
function redactedTransaction(event: TransactionEvent): TransactionEvent {
  const redacted = withRedactedRequest(event);
  const trace = redacted.contexts?.trace;
  return {
    ...redacted,
    ...(trace?.data && { contexts: { ...redacted.contexts, trace: { ...trace, data: withRedactedUrls(trace.data, URL_SPAN_ATTRIBUTE_KEYS) } } }),
    ...(redacted.spans && { spans: redacted.spans.map((span) => ({ ...span, data: withRedactedUrls(span.data, URL_SPAN_ATTRIBUTE_KEYS) })) }),
  };
}

/**
 * Sentry hooks that keep a Token out of every event, breadcrumb and transaction: URLs go through {@link redactedUrl}
 * and query values are replaced with {@link REDACTED}. `sendDefaultPii` being off does not strip URLs, so every
 * `Sentry.init` (API, web server, browser) spreads these in.
 */
export function getUrlRedactionSentryOptions() {
  return {
    beforeSend: (event: ErrorEvent): ErrorEvent => withRedactedRequest(event),
    beforeBreadcrumb: (breadcrumb: Breadcrumb): Breadcrumb =>
      breadcrumb.data ? { ...breadcrumb, data: withRedactedUrls(breadcrumb.data, URL_BREADCRUMB_DATA_KEYS) } : breadcrumb,
    beforeSendTransaction: (event: TransactionEvent): TransactionEvent => redactedTransaction(event),
  } satisfies Pick<Options, 'beforeSend' | 'beforeBreadcrumb' | 'beforeSendTransaction'>;
}
