import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { redactedSpanAttribute, URL_SPAN_ATTRIBUTE_KEYS } from './url-redaction';

export { getDevOnlySentryOptions } from './sentry';

export const DEFAULT_OTLP_TRACES_ENDPOINT = 'http://localhost:4318/v1/traces' as const;
export const DEFAULT_SERVICE_VERSION = '0.0.1' as const;

export interface OtelOptions {
  serviceName: string;
  serviceVersion?: string;
  env?: Record<string, string | undefined>;
  /** Where spans go after redaction. Defaults to the OTLP exporter; tests pass an in-memory one. */
  traceExporter?: SpanExporter;
}

export function isOtelEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.OTEL_ENABLED === 'true';
}

export function createOtelResource(serviceName: string, serviceVersion: string = DEFAULT_SERVICE_VERSION) {
  return resourceFromAttributes({
    [ATTR_SERVICE_NAME]: serviceName,
    [ATTR_SERVICE_VERSION]: serviceVersion,
  });
}

type SpanAttributes = ReadableSpan['attributes'];

/** `attributes` with every URL attribute redacted, or the same object when nothing changed. */
function redactedUrlAttributes(attributes: SpanAttributes): SpanAttributes {
  let redacted: Record<string, SpanAttributes[string]> | undefined;
  for (const key of URL_SPAN_ATTRIBUTE_KEYS) {
    const value = attributes[key];
    if (typeof value !== 'string') continue;
    const redactedValue = redactedSpanAttribute(key, value);
    if (redactedValue === value) continue;
    redacted ??= { ...attributes };
    redacted[key] = redactedValue;
  }
  return redacted ?? attributes;
}

/** A copy of `span` carrying `attributes`. Ended spans are readonly, so the original is never changed. */
function spanWithAttributes(span: ReadableSpan, attributes: SpanAttributes): ReadableSpan {
  return {
    name: span.name,
    kind: span.kind,
    spanContext: () => span.spanContext(),
    parentSpanContext: span.parentSpanContext,
    startTime: span.startTime,
    endTime: span.endTime,
    status: span.status,
    attributes,
    links: span.links,
    events: span.events,
    duration: span.duration,
    ended: span.ended,
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    droppedAttributesCount: span.droppedAttributesCount,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
}

function redactedSpan(span: ReadableSpan): ReadableSpan {
  const attributes = redactedUrlAttributes(span.attributes);
  return attributes === span.attributes ? span : spanWithAttributes(span, attributes);
}

/**
 * The one choke point every span passes on its way out of the process: it rewrites the URL attributes listed in
 * {@link URL_SPAN_ATTRIBUTE_KEYS} with {@link redactedSpanAttribute}, then hands the spans to `exporter`. Wrapping the
 * exporter rather than adding a span processor covers every instrumentation, including ones added later.
 */
export class RedactingSpanExporter implements SpanExporter {
  readonly #exporter: SpanExporter;

  constructor(exporter: SpanExporter) {
    this.#exporter = exporter;
  }

  export(...[spans, resultCallback]: Parameters<SpanExporter['export']>): void {
    this.#exporter.export(spans.map(redactedSpan), resultCallback);
  }

  shutdown(): Promise<void> {
    return this.#exporter.shutdown();
  }

  async forceFlush(): Promise<void> {
    await this.#exporter.forceFlush?.();
  }
}

/**
 * Starts the NodeSDK when `OTEL_ENABLED` is `true`; returns `undefined` when telemetry is off. Spans are exported
 * through a {@link RedactingSpanExporter}, so no Token in a URL reaches the traces backend.
 */
export function startOpenTelemetrySdk({ serviceName, serviceVersion, env = process.env, traceExporter }: OtelOptions): NodeSDK | undefined {
  if (!isOtelEnabled(env)) return undefined;

  const sdk = new NodeSDK({
    resource: createOtelResource(serviceName, serviceVersion ?? env.SITE_VERSION),
    // Every span leaves through the redacting exporter, whichever instrumentation wrote it.
    traceExporter: new RedactingSpanExporter(
      traceExporter ??
        new OTLPTraceExporter({
          url: env.OTEL_EXPORTER_OTLP_ENDPOINT || DEFAULT_OTLP_TRACES_ENDPOINT,
        }),
    ),
    instrumentations: [
      getNodeAutoInstrumentations({
        // Disable heavy instrumentations to prevent OOM
        '@opentelemetry/instrumentation-fs': { enabled: false },
        '@opentelemetry/instrumentation-dns': { enabled: false },
        '@opentelemetry/instrumentation-net': { enabled: false },
      }),
    ],
  });
  sdk.start();
  return sdk;
}
