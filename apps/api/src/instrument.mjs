import 'dotenv/config';
import { getDevOnlySentryOptions, startOpenTelemetrySdk } from '@adelie/shared/otel';
import { getUrlRedactionSentryOptions } from '@adelie/shared/sentry';
import * as Sentry from '@sentry/node';

// Initialize OpenTelemetry SDK (no-op unless OTEL_ENABLED=true).
const sdk = startOpenTelemetrySdk({ serviceName: 'adelie-api' });
if (sdk) {
  console.log('OpenTelemetry SDK initialized for API');
}

/** Flushes and stops the OpenTelemetry SDK. Signals are handled by the application's shutdown sequence, which calls this last. */
export async function flushTelemetry() {
  await sdk?.shutdown();
}

// Initialize Sentry, before the env is validated. Spotlight and PII need ENVIRONMENT to be exactly development, and the
// tag has no fallback: an unset ENVIRONMENT must not be reported, or treated, as development.
Sentry.init({
  dsn: process.env.SENTRY_BACKEND_URL,
  environment: process.env.ENVIRONMENT,
  tracesSampleRate: 0,
  release: `adelie@${process.env.SITE_VERSION || '0.0.1'}`,
  ...getDevOnlySentryOptions(process.env.ENVIRONMENT),
  // URLs, query values and the Referer lose any Token before an event, breadcrumb or transaction leaves the process.
  ...getUrlRedactionSentryOptions(),
});
