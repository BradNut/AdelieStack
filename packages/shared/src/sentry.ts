import type { Breadcrumb, ErrorEvent, Options, QueryParams, RequestEventData, StreamedSpanJSON } from '@sentry/core';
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

/** Streamed span attribute that repeats the name of the request, page load or navigation the span belongs to. */
const SEGMENT_NAME_ATTRIBUTE = 'sentry.segment.name';

/** Streamed span attribute that holds the request's `Referer`, as a list of values. */
const REFERER_ATTRIBUTE = `http.request.header.${REFERER_HEADER}`;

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

/** An error event with its request redacted, and its transaction name, which is the request's path when no route matched. */
function redactedErrorEvent(event: ErrorEvent): ErrorEvent {
  return {
    ...event,
    ...(event.request && { request: redactedRequest(event.request) }),
    ...(event.transaction !== undefined && { transaction: redactedSpanName(event.transaction) }),
  };
}

function redactedReferer(referer: unknown): unknown {
  if (Array.isArray(referer)) return referer.map(redactedReferer);
  return typeof referer === 'string' ? redactedUrl(referer) : referer;
}

/** A span with its name, its segment's name, its URL attributes and its `Referer` redacted. */
function redactedSpan(span: StreamedSpanJSON): StreamedSpanJSON {
  const attributes: StreamedSpanJSON['attributes'] = { ...redactedUrlAttributes(span.attributes) };
  const segmentName = attributes[SEGMENT_NAME_ATTRIBUTE];
  if (typeof segmentName === 'string') attributes[SEGMENT_NAME_ATTRIBUTE] = redactedSpanName(segmentName);
  if (REFERER_ATTRIBUTE in attributes) attributes[REFERER_ATTRIBUTE] = redactedReferer(attributes[REFERER_ATTRIBUTE]);
  return { ...span, name: redactedSpanName(span.name), attributes };
}

/**
 * Sentry hooks that keep a Token out of every error event, breadcrumb and trace span: URLs go through {@link redactedUrl}
 * and query values are replaced with {@link REDACTED}. `sendDefaultPii` being off does not strip URLs, so every
 * `Sentry.init` (API, web server, browser) spreads these in. Spans are covered by `beforeSendSpan` because Sentry
 * streams them one by one; it ignores `beforeSendTransaction` unless `traceLifecycle` is `static`.
 */
export function getUrlRedactionSentryOptions() {
  return {
    beforeSend: (event: ErrorEvent): ErrorEvent => redactedErrorEvent(event),
    beforeBreadcrumb: (breadcrumb: Breadcrumb): Breadcrumb =>
      breadcrumb.data ? { ...breadcrumb, data: redactedUrlAttributes(breadcrumb.data, URL_BREADCRUMB_DATA_KEYS) } : breadcrumb,
    beforeSendSpan: (span: StreamedSpanJSON): StreamedSpanJSON => redactedSpan(span),
  } satisfies Pick<Options, 'beforeSend' | 'beforeBreadcrumb' | 'beforeSendSpan'>;
}
