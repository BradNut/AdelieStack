import { ExportResultCode } from '@opentelemetry/core';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RESET_PASSWORD_PATH } from './constants/auth-paths';
import { startOpenTelemetrySdk } from './otel';
import { REDACTED } from './url-redaction';

const TOKEN = 'tok3n-SECRET-value';
const RESET_PASSWORD_ROUTE = `/api/auth${RESET_PASSWORD_PATH}`;
const VERIFY_EMAIL_PATH = '/verify-email';
const ORDINARY_PATH = '/api/users/42';

const HTTP_SCOPE = '@opentelemetry/instrumentation-http';
const UNDICI_SCOPE = '@opentelemetry/instrumentation-undici';

/** Stands in for the OTLP collector: keeps every span the SDK exports. */
function recordingExporter(): SpanExporter & { spans: ReadableSpan[] } {
  const spans: ReadableSpan[] = [];
  return {
    spans,
    export: (batch, resultCallback) => {
      spans.push(...batch);
      resultCallback({ code: ExportResultCode.SUCCESS });
    },
    shutdown: async () => {},
  };
}

/** Every attribute value in `attributes` as a string, arrays flattened, so an unexpected writer is scanned too. */
function attributeValues(attributes: ReadableSpan['attributes']): string[] {
  return Object.values(attributes)
    .flat()
    .map((value) => String(value));
}

/** Everything of `span` that leaves the process as text: its name, its attributes, and each event's name and attributes. */
function exportedText(span: ReadableSpan): string[] {
  return [
    span.name,
    ...attributeValues(span.attributes),
    ...span.events.flatMap((event) => [event.name, ...attributeValues(event.attributes ?? {})]),
  ];
}

function spanFor(spans: ReadableSpan[], scope: string, path: string): ReadableSpan | undefined {
  return spans.find((span) => span.instrumentationScope.name === scope && span.attributes['url.path'] === path);
}

describe('spans exported by startOpenTelemetrySdk', () => {
  const exporter = recordingExporter();
  let origin = '';

  beforeAll(async () => {
    // NodeSDK reads its metrics exporter from the process environment; without a collector its shutdown waits out the export timeout.
    vi.stubEnv('OTEL_METRICS_EXPORTER', 'none');
    const sdk = startOpenTelemetrySdk({ serviceName: 'adelie-test', env: { OTEL_ENABLED: 'true' }, traceExporter: exporter });
    // Loaded after the SDK starts so the HTTP instrumentation can patch it; undici `fetch` is traced through diagnostics channels.
    const http = process.getBuiltinModule('node:http');
    const server = http.createServer((_request, response) => response.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('server is not listening on a TCP port');
    origin = `http://127.0.0.1:${address.port}`;

    try {
      for (const path of [`${RESET_PASSWORD_ROUTE}/${TOKEN}`, `${VERIFY_EMAIL_PATH}?token=${TOKEN}`, ORDINARY_PATH]) {
        await (await fetch(`${origin}${path}`)).arrayBuffer();
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await sdk?.shutdown();
    }
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it.each([HTTP_SCOPE, UNDICI_SCOPE])('include a %s span for every request', (scope) => {
    expect(exporter.spans.filter((span) => span.instrumentationScope.name === scope)).toHaveLength(3);
  });

  it('carry the Token in no name, attribute or event', () => {
    expect(exporter.spans).not.toHaveLength(0);
    for (const span of exporter.spans) {
      for (const text of exportedText(span)) expect(text).not.toContain(TOKEN);
    }
  });

  it('keep the shape of a redacted URL', () => {
    const redactedResetPath = `${RESET_PASSWORD_ROUTE}/${REDACTED}`;
    expect(spanFor(exporter.spans, HTTP_SCOPE, redactedResetPath)).toBeDefined();
    expect(spanFor(exporter.spans, UNDICI_SCOPE, redactedResetPath)?.attributes['url.full']).toBe(`${origin}${redactedResetPath}`);
    expect(spanFor(exporter.spans, HTTP_SCOPE, VERIFY_EMAIL_PATH)?.attributes['url.query']).toBe(`token=${REDACTED}`);
    expect(spanFor(exporter.spans, UNDICI_SCOPE, VERIFY_EMAIL_PATH)?.attributes['url.full']).toBe(`${origin}${VERIFY_EMAIL_PATH}?token=${REDACTED}`);
  });

  it("pass an ordinary URL's attributes through unchanged", () => {
    const serverSpan = spanFor(exporter.spans, HTTP_SCOPE, ORDINARY_PATH);
    const clientSpan = spanFor(exporter.spans, UNDICI_SCOPE, ORDINARY_PATH);

    expect(serverSpan?.attributes).toMatchObject({ 'url.path': ORDINARY_PATH, 'url.scheme': 'http' });
    expect(serverSpan?.attributes).not.toHaveProperty('url.query');
    expect(clientSpan?.attributes).toMatchObject({ 'url.full': `${origin}${ORDINARY_PATH}`, 'url.path': ORDINARY_PATH });
    // instrumentation-undici records `url.query` only when the URL has a query string.
    expect(clientSpan?.attributes).not.toHaveProperty('url.query');
  });
});
