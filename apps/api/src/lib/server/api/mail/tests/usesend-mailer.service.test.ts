import { StatusCodes } from '@adelie/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '#lib/server/api/common/configs/config.service';
import type { LoggerService } from '#lib/server/api/common/services/logger.service';
import type { EmailTemplate } from '#lib/server/api/mail/interfaces/email-template.interface';
import { UseSendMailerService } from '#lib/server/api/mail/usesend-mailer.service';
import { createConfigServiceMock } from '../../../../../test/mocks/config.mock';
import { createLoggerServiceMock } from '../../../../../test/mocks/logger.mock';

const BODY_HTML = '<p>secret-html-body</p>';
const BODY_TEXT = 'secret-text-body';
const API_KEY = 'us_secret_key';
const HOSTED_SEND_URL = 'https://app.usesend.com/api/v1/emails';
class WelcomeEmail implements EmailTemplate {
  subject = () => 'Welcome';
  html = () => BODY_HTML;
  text = () => BODY_TEXT;
}
const template = new WelcomeEmail();
const A = { email: 'a@example.com', userId: 'user-a' };
const B = { email: 'b@example.com', userId: 'user-b' };
const C = { email: 'c@example.com', userId: 'user-c' };

const json = (status: number, body: unknown, statusText = '') => new Response(JSON.stringify(body), { status, statusText });
const sent = () => json(StatusCodes.OK, { emailId: 'email-1' });
/** useSend's standard refusal body. */
const refused = (status: number, code: string, message: string) => json(status, { error: { code, message } });
const serverError = () => refused(StatusCodes.INTERNAL_SERVER_ERROR, 'INTERNAL_SERVER_ERROR', 'boom');
const forbidden = () => refused(StatusCodes.FORBIDDEN, 'FORBIDDEN', 'Invalid API token');

const fetchMock = vi.fn<typeof fetch>();

function buildService(envs: Parameters<typeof createConfigServiceMock>[0] = {}) {
  const logger = createLoggerServiceMock();
  const config = createConfigServiceMock({ USESEND_API_KEY: API_KEY, MAIL_FROM: 'noreply@example.com', ...envs });
  const service = new UseSendMailerService(config as unknown as ConfigService, logger as unknown as LoggerService);
  return { service, logger };
}

/** Runs a send to completion through every backoff; resolves with how it settled. */
async function settle(send: Promise<void>) {
  const settled = send.then(
    () => ({ rejected: undefined }),
    (rejected: unknown) => ({ rejected }),
  );
  await vi.runAllTimersAsync();
  return settled;
}

const requests = () => fetchMock.mock.calls.map(([url, init]) => ({ url, init: init as RequestInit }));
const bodies = () => requests().map(({ init }) => JSON.parse(String(init.body)));
const headersOf = (index: number) => new Headers(requests()[index].init.headers);
const idempotencyKeys = () => requests().map((_request, index) => headersOf(index).get('Idempotency-Key'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
  fetchMock.mockReset().mockImplementation(async () => sent());
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('UseSendMailerService request', () => {
  it('posts to the base url plus /api/v1/emails as JSON, with the key and an idempotency key', async () => {
    const { service } = buildService({ USESEND_BASE_URL: 'https://mail.example.com' });

    await service.send({ to: A, template });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [{ url, init }] = requests();
    expect(url).toBe('https://mail.example.com/api/v1/emails');
    expect(init.method).toBe('POST');
    expect(headersOf(0).get('Authorization')).toBe(`Bearer ${API_KEY}`);
    expect(headersOf(0).get('Content-Type')).toBe('application/json');
    expect(headersOf(0).get('Idempotency-Key')).toBeTruthy();
  });

  it('posts to the hosted useSend server when the base url is unset', async () => {
    const { service } = buildService({ USESEND_BASE_URL: undefined });

    await service.send({ to: A, template });

    expect(requests()[0].url).toBe(HOSTED_SEND_URL);
  });

  it('ignores USESEND_BASE_URL in process.env: only the validated config picks the server', async () => {
    vi.stubEnv('USESEND_BASE_URL', 'https://elsewhere.example.com');
    const { service } = buildService({ USESEND_BASE_URL: undefined });

    await service.send({ to: A, template });

    expect(requests()[0].url).toBe(HOSTED_SEND_URL);
    vi.unstubAllEnvs();
  });
});

describe('UseSendMailerService sending', () => {
  it('sends one email per recipient with from, to, subject, html and text', async () => {
    const { service } = buildService();

    await service.send({ to: [A, B], template });

    expect(bodies()).toEqual([
      { from: 'noreply@example.com', to: 'a@example.com', subject: 'Welcome', html: BODY_HTML, text: BODY_TEXT },
      { from: 'noreply@example.com', to: 'b@example.com', subject: 'Welcome', html: BODY_HTML, text: BODY_TEXT },
    ]);
  });

  it('accepts a single recipient that is not in a list', async () => {
    const { service } = buildService();

    await service.send({ to: A, template });

    expect(bodies().map(({ to }) => to)).toEqual(['a@example.com']);
  });

  it('still tries the later recipients after one exhausts its attempts, then re-throws', async () => {
    const failure = new TypeError('fetch failed');
    fetchMock.mockImplementation(async (_url, init) => {
      if (JSON.parse(String(init?.body)).to === A.email) throw failure;
      return sent();
    });
    const { service } = buildService();

    const { rejected } = await settle(service.send({ to: [A, B, C], template }));

    expect(bodies().map(({ to }) => to)).toEqual(['a@example.com', 'a@example.com', 'a@example.com', 'b@example.com', 'c@example.com']);
    expect(rejected).toBe(failure);
  });

  it('re-throws the first failure when several recipients fail', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      throw new TypeError(`failed for ${JSON.parse(String(init?.body)).to}`);
    });
    const { service } = buildService();

    const { rejected } = await settle(service.send({ to: [A, B], template }));

    expect(fetchMock).toHaveBeenCalledTimes(6);
    // The address in the message is the test's own: the service masks only what it logs and what it raises itself.
    expect((rejected as Error).message).toBe('failed for a@example.com');
  });

  it('makes no request and warns for an empty recipient list', async () => {
    const { service, logger } = buildService();

    await service.send({ to: [], template });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(logger.log.warn).toHaveBeenCalledTimes(1);
  });
});

describe('UseSendMailerService retries', () => {
  it.each([
    ['a server error', serverError],
    ['rate limiting', () => refused(StatusCodes.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'slow down')],
    ['a request timeout', () => refused(StatusCodes.REQUEST_TIMEOUT, 'TIMEOUT', 'too slow')],
    ['a non-JSON gateway error', () => new Response('<html>oops</html>', { status: StatusCodes.BAD_GATEWAY, statusText: 'Bad Gateway' })],
  ])('retries %s twice, then resolves', async (_name, failure) => {
    fetchMock.mockImplementationOnce(async () => failure()).mockImplementationOnce(async () => failure());
    const { service } = buildService();

    const { rejected } = await settle(service.send({ to: A, template }));

    expect(rejected).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries a request that fails twice, then resolves', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed')).mockRejectedValueOnce(new TypeError('fetch failed'));
    const { service } = buildService();

    const { rejected } = await settle(service.send({ to: A, template }));

    expect(rejected).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['a refused key', StatusCodes.UNAUTHORIZED],
    ['a forbidden sender', StatusCodes.FORBIDDEN],
    ['an invalid email', StatusCodes.BAD_REQUEST],
    ['an unprocessable email', StatusCodes.UNPROCESSABLE_ENTITY],
  ])('does not retry %s: it fails after one request', async (_name, status) => {
    fetchMock.mockImplementation(async () => refused(status, 'REFUSED', 'no'));
    const { service } = buildService();

    const { rejected } = await settle(service.send({ to: A, template }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((rejected as Error).message).toBe('REFUSED: no');
  });

  it('rejects after exactly 3 requests when every attempt is a server error', async () => {
    fetchMock.mockImplementation(async () => serverError());
    const { service } = buildService();

    const { rejected } = await settle(service.send({ to: A, template }));

    expect(rejected).toBeInstanceOf(Error);
    expect((rejected as Error).message).toBe('INTERNAL_SERVER_ERROR: boom');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('re-throws the last failed request after exactly 3 attempts', async () => {
    const last = new TypeError('fetch failed: third');
    fetchMock.mockRejectedValueOnce(new TypeError('first')).mockRejectedValueOnce(new TypeError('second')).mockRejectedValueOnce(last);
    const { service } = buildService();

    const { rejected } = await settle(service.send({ to: A, template }));

    expect(rejected).toBe(last);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('backs off 250 ms, then 500 ms', async () => {
    fetchMock.mockImplementationOnce(async () => serverError()).mockImplementationOnce(async () => serverError());
    const { service } = buildService();

    const sending = service.send({ to: A, template });

    await vi.advanceTimersByTimeAsync(249);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(499);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await sending;
  });

  it('does not wait after the last failure', async () => {
    fetchMock.mockImplementation(async () => serverError());
    const { service } = buildService();
    const startedAt = Date.now();

    await settle(service.send({ to: A, template }));

    expect(vi.getTimerCount()).toBe(0);
    expect(Date.now() - startedAt).toBe(750);
  });

  it('does not wait at all after a refusal it does not retry', async () => {
    fetchMock.mockImplementation(async () => forbidden());
    const { service } = buildService();
    const startedAt = Date.now();

    await settle(service.send({ to: A, template }));

    expect(Date.now() - startedAt).toBe(0);
  });
});

describe('UseSendMailerService idempotency keys', () => {
  it('uses the same key on every attempt for one message', async () => {
    fetchMock.mockImplementationOnce(async () => serverError()).mockRejectedValueOnce(new TypeError('fetch failed'));
    const { service } = buildService();

    await settle(service.send({ to: A, template }));

    const keys = idempotencyKeys();
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
  });

  it('gives different recipients different keys', async () => {
    const { service } = buildService();

    await service.send({ to: [A, B], template });

    const [first, second] = idempotencyKeys();
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
  });

  it('gives a new message to the same recipient a new key', async () => {
    const { service } = buildService();

    await service.send({ to: A, template });
    await service.send({ to: A, template });

    const [first, second] = idempotencyKeys();
    expect(first).not.toBe(second);
  });
});

describe('UseSendMailerService logs', () => {
  const entries = (logger: ReturnType<typeof createLoggerServiceMock>) =>
    [...logger.log.info.mock.calls, ...logger.log.warn.mock.calls, ...logger.log.error.mock.calls].map(([fields]) => fields);

  it('writes one entry per attempt with the user, template, attempt, and the status and error of a refusal', async () => {
    fetchMock.mockImplementationOnce(async () => serverError()).mockRejectedValueOnce(new TypeError('fetch failed'));
    const { service, logger } = buildService();

    await settle(service.send({ to: A, template }));

    expect(logger.log.warn.mock.calls.map(([fields]) => fields)).toEqual([
      { userId: 'user-a', template: 'WelcomeEmail', attempt: 1, status: 500, error: 'INTERNAL_SERVER_ERROR: boom' },
      { userId: 'user-a', template: 'WelcomeEmail', attempt: 2, error: 'fetch failed' },
    ]);
    expect(logger.log.info.mock.calls.map(([fields]) => fields)).toEqual([{ userId: 'user-a', template: 'WelcomeEmail', attempt: 3 }]);
  });

  it('gives each recipient their own user ID', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      if (JSON.parse(String(init?.body)).to === A.email) throw new TypeError('fetch failed');
      return sent();
    });
    const { service, logger } = buildService();

    await settle(service.send({ to: [A, B], template }));

    expect(logger.log.warn.mock.calls.map(([fields]) => fields.userId)).toEqual(['user-a', 'user-a', 'user-a']);
    expect(logger.log.info.mock.calls.map(([fields]) => fields.userId)).toEqual(['user-b']);
  });

  it('logs a recipient with no account as a null user ID', async () => {
    const { service, logger } = buildService();

    await service.send({ to: { email: 'invitee@example.com', userId: null }, template });

    expect(logger.log.info.mock.calls[0][0]).toEqual({ userId: null, template: 'WelcomeEmail', attempt: 1 });
    expect(bodies()[0].to).toBe('invitee@example.com');
  });

  it('never logs the address of a send that succeeds or fails, even when the error quotes it', async () => {
    const canary = { email: 'Leak.Canary@example.test', userId: 'user-canary' };
    fetchMock
      .mockImplementationOnce(async () => refused(StatusCodes.INTERNAL_SERVER_ERROR, 'VALIDATION', `Refused ${canary.email}`))
      .mockRejectedValueOnce(new TypeError(`Timed out for ${canary.email}`));
    const { service, logger } = buildService();

    await settle(service.send({ to: canary, template }));

    expect(entries(logger)).toHaveLength(3);
    const logged = JSON.stringify([logger.log.info.mock.calls, logger.log.warn.mock.calls, logger.log.error.mock.calls]).toLowerCase();
    expect(logged).not.toContain('leak.canary');
  });

  it.each([
    ['a flat error', { code: 'INTERNAL_SERVER_ERROR', message: 'Bad Gateway' }, 'INTERNAL_SERVER_ERROR: Bad Gateway'],
    ['a nested message without a code', { error: { message: 'nope' } }, 'nope'],
    ['a message without a code', { message: 'nope' }, 'nope'],
    ['a bare string', { error: 'Rate limited' }, 'Rate limited'],
    ['an unreadable shape, by its status text', { status: 500 }, 'Server Trouble'],
  ])('reads %s', async (_name, body, expected) => {
    fetchMock.mockImplementationOnce(async () => json(StatusCodes.INTERNAL_SERVER_ERROR, body, 'Server Trouble'));
    const { service, logger } = buildService();

    await settle(service.send({ to: A, template }));

    expect(logger.log.warn.mock.calls[0][0].error).toBe(expected);
  });

  it('reads a non-JSON body by its status text, and falls back when there is none', async () => {
    fetchMock
      .mockImplementationOnce(async () => new Response('<html>oops</html>', { status: StatusCodes.BAD_GATEWAY, statusText: 'Bad Gateway' }))
      .mockImplementationOnce(async () => new Response(null, { status: StatusCodes.SERVICE_UNAVAILABLE }));
    const { service, logger } = buildService();

    await settle(service.send({ to: A, template }));

    expect(logger.log.warn.mock.calls.map(([fields]) => fields.error)).toEqual(['Bad Gateway', 'unknown useSend error']);
  });

  describe('error text that quotes an address', () => {
    const refusedWith = (message: string) => refused(StatusCodes.UNPROCESSABLE_ENTITY, 'VALIDATION', message);
    const warned = (logger: ReturnType<typeof createLoggerServiceMock>) => logger.log.warn.mock.calls[0][0].error;

    it.each([
      ['as given', 'Cannot send to a@example.com today', 'VALIDATION: Cannot send to [email] today'],
      ['in another case', 'Cannot send to A@Example.COM today', 'VALIDATION: Cannot send to [email] today'],
      ['in angle brackets', 'Rejected <a@example.com>', 'VALIDATION: Rejected <[email]>'],
      ['URL-encoded', 'POST /suppress/a%40example.com failed', 'VALIDATION: POST [email] failed'],
      ['with URL characters before the @', 'Bounced first/last&a=b@example.com', 'VALIDATION: Bounced [email]'],
      ['with an apostrophe', "Bounced o'brien@example.com", 'VALIDATION: Bounced [email]'],
      ['among others', 'a@example.com and other@corp.example.org', 'VALIDATION: [email] and [email]'],
    ])('masks it %s in the log entry', async (_name, message, expected) => {
      fetchMock.mockImplementationOnce(async () => refusedWith(message));
      const { service, logger } = buildService();

      await settle(service.send({ to: A, template }));

      expect(warned(logger)).toBe(expected);
    });

    it('masks an address in a failed request', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('connect failed for a@example.com'));
      const { service, logger } = buildService();

      await settle(service.send({ to: A, template }));

      expect(warned(logger)).toBe('connect failed for [email]');
    });

    it('masks a thrown value that is not an Error', async () => {
      fetchMock.mockRejectedValueOnce('refused a@example.com');
      const { service, logger } = buildService();

      await settle(service.send({ to: A, template }));

      expect(warned(logger)).toBe('refused [email]');
    });

    it('leaves text with no address alone', async () => {
      fetchMock.mockImplementationOnce(async () => forbidden());
      const { service, logger } = buildService();

      await settle(service.send({ to: A, template }));

      expect(warned(logger)).toBe('FORBIDDEN: Invalid API token');
    });

    it('masks the error handed to the caller for a refusal', async () => {
      fetchMock.mockImplementation(async () => refusedWith('Cannot send to a@example.com'));
      const { service } = buildService();

      const { rejected } = await settle(service.send({ to: A, template }));

      expect((rejected as Error).message).toBe('VALIDATION: Cannot send to [email]');
    });
  });

  it('never logs the email body or the API key', async () => {
    fetchMock.mockImplementationOnce(async () => serverError());
    const { service, logger } = buildService();

    await settle(service.send({ to: A, template }));

    const logged = JSON.stringify([logger.log.info.mock.calls, logger.log.warn.mock.calls, logger.log.error.mock.calls]);
    expect(logged).not.toContain(BODY_HTML);
    expect(logged).not.toContain(BODY_TEXT);
    expect(logged).not.toContain(API_KEY);
    expect(entries(logger)).toHaveLength(2);
  });
});
