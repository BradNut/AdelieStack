import { type ExportResult, ExportResultCode } from '@opentelemetry/core';
import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { describe, expect, it, vi } from 'vitest';
import { RedactingSpanExporter } from './otel';

const TOKEN = 'tok3n-SECRET-value';

function spanWith(attributes: ReadableSpan['attributes']): ReadableSpan {
  return {
    name: 'GET',
    kind: 1,
    spanContext: () => ({ traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331', traceFlags: 1 }),
    startTime: [1, 0],
    endTime: [2, 0],
    status: { code: 0 },
    attributes,
    links: [],
    events: [],
    duration: [1, 0],
    ended: true,
    resource: undefined as unknown as ReadableSpan['resource'],
    instrumentationScope: { name: 'test' },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

function exportThrough(spans: ReadableSpan[]) {
  const inner = new InMemorySpanExporter();
  const results: unknown[] = [];
  new RedactingSpanExporter(inner).export(spans, (result) => results.push(result));
  return { exported: inner.getFinishedSpans(), results };
}

describe('RedactingSpanExporter', () => {
  it('redacts every URL attribute before delegating', () => {
    const { exported } = exportThrough([
      spanWith({
        'url.full': `https://example.com/api/auth/reset-password/${TOKEN}?callbackURL=/x`,
        'url.path': `/api/auth/reset-password/${TOKEN}`,
        'url.query': `token=${TOKEN}&next=/home`,
        'http.target': `/verify-email?token=${TOKEN}`,
        'http.url': `http://localhost/verify-email?token=${TOKEN}`,
        'http.request.method': 'GET',
      }),
    ]);

    expect(exported).toHaveLength(1);
    expect(exported[0]?.attributes).toEqual({
      'url.full': 'https://example.com/api/auth/reset-password/[REDACTED]?callbackURL=[REDACTED]',
      'url.path': '/api/auth/reset-password/[REDACTED]',
      'url.query': 'token=[REDACTED]&next=[REDACTED]',
      'http.target': '/verify-email?token=[REDACTED]',
      'http.url': 'http://localhost/verify-email?token=[REDACTED]',
      'http.request.method': 'GET',
    });
  });

  it('passes a span with nothing to redact through as the same object', () => {
    const span = spanWith({ 'url.full': 'https://example.com/api/users/42', 'url.path': '/api/users/42', 'http.response.status_code': 200 });
    const { exported } = exportThrough([span]);
    expect(exported).toEqual([span]);
    expect(exported[0]).toBe(span);
  });

  it('leaves non-string URL attributes and the original span untouched', () => {
    const span = spanWith({ 'url.full': ['not', 'a', 'string'], 'url.path': `/api/auth/reset-password/${TOKEN}` });
    const { exported } = exportThrough([span]);
    expect(exported[0]?.attributes).toEqual({ 'url.full': ['not', 'a', 'string'], 'url.path': '/api/auth/reset-password/[REDACTED]' });
    expect(span.attributes['url.path']).toBe(`/api/auth/reset-password/${TOKEN}`);
  });

  it('keeps every other field of a redacted span', () => {
    const span = spanWith({ 'url.query': `token=${TOKEN}` });
    const [exported] = exportThrough([span]).exported;
    expect(exported?.spanContext()).toEqual(span.spanContext());
    expect({ ...exported, spanContext: undefined, attributes: undefined }).toEqual({ ...span, spanContext: undefined, attributes: undefined });
  });

  it.each([
    ['success', { code: ExportResultCode.SUCCESS }],
    ['failure', { code: ExportResultCode.FAILED, error: new Error('collector unreachable') }],
  ])("reports the inner exporter's %s to the caller", (_name, result) => {
    const inner = { export: vi.fn((_spans, done: (result: ExportResult) => void) => done(result)), shutdown: vi.fn(async () => {}) };
    const resultCallback = vi.fn();

    new RedactingSpanExporter(inner).export([spanWith({})], resultCallback);

    expect(resultCallback).toHaveBeenCalledExactlyOnceWith(result);
  });

  it('passes shutdown and forceFlush through to the inner exporter', async () => {
    const inner = { export: vi.fn(), shutdown: vi.fn(async () => {}), forceFlush: vi.fn(async () => {}) };
    const exporter = new RedactingSpanExporter(inner);

    await exporter.forceFlush();
    await exporter.shutdown();

    expect(inner.forceFlush).toHaveBeenCalledOnce();
    expect(inner.shutdown).toHaveBeenCalledOnce();
  });

  it('flushes an inner exporter without forceFlush as a no-op', async () => {
    const exporter = new RedactingSpanExporter({ export: vi.fn(), shutdown: vi.fn(async () => {}) });
    await expect(exporter.forceFlush()).resolves.toBeUndefined();
  });
});
