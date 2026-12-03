import { redactedUrl, urlWithoutOrigin } from '@adelie/shared/url-redaction';
import type { Context, MiddlewareHandler } from 'hono';
import { type Env, pinoLogger } from 'hono-pino';
import type { Logger } from 'pino';

/** Fixed response messages: the library default on failure is `c.error.message`, free text that can hold anything. */
const REQUEST_COMPLETED_MESSAGE = 'Request completed';
const REQUEST_FAILED_MESSAGE = 'Request failed';

/**
 * The request's path and query as the client spelled them, without the origin, redacted as everywhere a URL leaves
 * the process. The raw URL rather than Hono's decoded `c.req.path`, so the log matches the span's `url.path`.
 */
function loggedUrl(c: Context<Env>): string {
  return redactedUrl(urlWithoutOrigin(c.req.url));
}

/**
 * Writes one entry per request holding only pino's standard fields (`level`, `time`, `pid`, `hostname`) and an
 * allow-list: request id, method, URL, status, duration and a fixed `msg`. The URL is the path and the query parameter
 * names, with a Token and every query value redacted. `level` is `error` when a handler threw and `info` otherwise.
 * `msg` is fixed so an error message, which is free text, cannot carry a secret into the log. Headers stay out
 * entirely, because a cookie, bearer token or webhook secret in a log lets its reader act as that caller.
 */
export function requestLogger(logger: Logger): MiddlewareHandler<Env> {
  return pinoLogger({
    pino: logger,
    http: {
      onReqBindings: (c) => ({ req: { method: c.req.method, url: loggedUrl(c) } }),
      onResBindings: (c) => ({ res: { status: c.res.status } }),
      onResMessage: (c) => (c.error ? REQUEST_FAILED_MESSAGE : REQUEST_COMPLETED_MESSAGE),
    },
  });
}
