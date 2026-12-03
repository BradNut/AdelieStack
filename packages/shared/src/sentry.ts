import type { Breadcrumb, ErrorEvent, Event, Options, QueryParams, RequestEventData, SpanJSON, TransactionEvent } from '@sentry/core';
import { isDevelopmentEnvironment } from './constants/environment';
import { REDACTED, redactedQuery, redactedSpanName, redactedUrl, redactedUrlAttributes } from './url-redaction';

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

/** A child span with its URL attributes redacted, and its name, which `@sentry/core` writes as `${method} ${url}`. */
function redactedSpan(span: SpanJSON): SpanJSON {
  return {
    ...span,
    ...(span.description !== undefined && { description: redactedSpanName(span.description) }),
    data: redactedUrlAttributes(span.data),
  };
}

/**
 * A transaction redacted like an error event, plus its name (a URL when no route matched), the URL attributes in its
 * root span (`contexts.trace.data`, which holds no name) and each child span's name and `data`, which development
 * tracing fills with `url.full` and friends.
 */
function redactedTransaction(event: TransactionEvent): TransactionEvent {
  const redacted = withRedactedRequest(event);
  const trace = redacted.contexts?.trace;
  return {
    ...redacted,
    ...(redacted.transaction !== undefined && { transaction: redactedSpanName(redacted.transaction) }),
    ...(trace?.data && { contexts: { ...redacted.contexts, trace: { ...trace, data: redactedUrlAttributes(trace.data) } } }),
    ...(redacted.spans && { spans: redacted.spans.map(redactedSpan) }),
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
      breadcrumb.data ? { ...breadcrumb, data: redactedUrlAttributes(breadcrumb.data, URL_BREADCRUMB_DATA_KEYS) } : breadcrumb,
    beforeSendTransaction: (event: TransactionEvent): TransactionEvent => redactedTransaction(event),
  } satisfies Pick<Options, 'beforeSend' | 'beforeBreadcrumb' | 'beforeSendTransaction'>;
}
