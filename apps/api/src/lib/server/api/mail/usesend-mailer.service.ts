import { StatusCodes } from '@adelie/shared';
import { inject, injectable } from '@needle-di/core';
import { ConfigService } from '#lib/server/api/common/configs/config.service';
import { LoggerService } from '#lib/server/api/common/services/logger.service';
import { publicId } from '#lib/server/api/common/utils/crypto';
import { isRecord } from '#lib/server/api/common/utils/is-record';
import type { Mailer, SendProps } from './interfaces/mailer.interface';

const MAX_SEND_ATTEMPTS = 3;
const BASE_RETRY_DELAY_MS = 250;
const UNKNOWN_SEND_ERROR = 'unknown useSend error';
const MASKED_EMAIL = '[email]';
/**
 * Anything shaped like an address, plain or URL-encoded. Deliberately loose: over-matching only blurs a message, while
 * a miss writes an address to the logs. The lengths are the limits of an address, and keep matching linear on long text.
 */
const EMAIL_SHAPED = /[^\s<>()[\]",;:@]{1,64}(?:@|%40)[^\s<>()[\]",;:@/=?&#']{1,255}/g;
/** The hosted useSend server, used when `USESEND_BASE_URL` is unset. */
const USESEND_DEFAULT_BASE_URL = 'https://app.usesend.com';
/** useSend's send-email endpoint, below the server's address. */
const USESEND_SEND_PATH = '/api/v1/emails';
/** Statuses worth another attempt: the request may succeed later. Any other refusal fails at once. */
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([StatusCodes.REQUEST_TIMEOUT, StatusCodes.TOO_MANY_REQUESTS]);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Provider error text can quote the recipient, so it is masked before it is logged or put in an error raised here. */
const maskEmails = (text: string) => text.replace(EMAIL_SHAPED, MASKED_EMAIL);

/** The body of one send: useSend's `POST /api/v1/emails`. */
interface UseSendEmail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** A response useSend refused. `retryable` is false for a refusal that would be refused again (bad key, bad sender, ...). */
class UseSendRefusedError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'UseSendRefusedError';
  }
}

const isRetryableStatus = (status: number) => status >= StatusCodes.INTERNAL_SERVER_ERROR || RETRYABLE_STATUSES.has(status);

/**
 * `code: message` from a refusal's body. useSend's standard body is `{ error: { code, message } }`; a proxy or another
 * server in front of it can answer `{ code, message }`, `{ error: '...' }` or something that is not JSON at all.
 */
function describeRefusal(body: unknown, statusText: string): string {
  const error = isRecord(body) && 'error' in body ? body.error : body;
  if (typeof error === 'string' && error) return error;
  if (isRecord(error)) {
    const described = [error.code, error.message].filter((part) => typeof part === 'string').join(': ');
    if (described) return described;
  }
  return statusText || UNKNOWN_SEND_ERROR;
}

/** The response body as JSON, or `undefined` when it is empty or not JSON. */
async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * Sends through useSend's HTTP API, one email per recipient. The env schema requires the key and sender whenever this
 * transport is selected; they are read on send, so another transport never reads them.
 */
@injectable()
export class UseSendMailerService implements Mailer {
  constructor(
    private readonly configService = inject(ConfigService),
    private readonly logger = inject(LoggerService),
  ) {}

  async send({ to, template }: SendProps): Promise<void> {
    const recipients = Array.isArray(to) ? to : [to];
    if (recipients.length === 0) {
      this.logger.log.warn('Skipping useSend email: no recipients');
      return;
    }

    const from = this.configService.envs.MAIL_FROM as string;
    const content = { from, subject: template.subject(), html: template.html(), text: template.text() };
    // One recipient's failure must not cost the others their email; each failure is already logged per attempt.
    const failures: unknown[] = [];
    for (const recipient of recipients) {
      try {
        await this.sendWithRetry({ ...content, to: recipient.email }, { userId: recipient.userId, template: template.constructor.name });
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  /**
   * Retries a failed request, a timeout, rate limiting and server errors; any other refusal fails at once, since it
   * would be refused again. The idempotency key stops a retry from sending a second copy.
   */
  private async sendWithRetry(email: UseSendEmail, logFields: { userId: string | null; template: string }) {
    const idempotencyKey = publicId();
    for (let attempt = 1; ; attempt++) {
      try {
        await this.post(email, idempotencyKey);
        this.logger.log.info({ ...logFields, attempt }, 'useSend email sent');
        return;
      } catch (err) {
        const status = err instanceof UseSendRefusedError ? { status: err.status } : {};
        this.logger.log.warn(
          { ...logFields, attempt, ...status, error: maskEmails(err instanceof Error ? err.message : String(err)) },
          'useSend email failed',
        );
        const retryable = !(err instanceof UseSendRefusedError) || err.retryable;
        if (!retryable || attempt === MAX_SEND_ATTEMPTS) throw err;
        await wait(BASE_RETRY_DELAY_MS * 2 ** (attempt - 1));
      }
    }
  }

  /** One `POST /api/v1/emails`. Resolves when useSend accepts the email; rejects with the refusal, or when the request fails. */
  private async post(email: UseSendEmail, idempotencyKey: string): Promise<void> {
    const { USESEND_API_KEY, USESEND_BASE_URL } = this.configService.envs;
    const response = await fetch(`${USESEND_BASE_URL ?? USESEND_DEFAULT_BASE_URL}${USESEND_SEND_PATH}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${USESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(email),
    });
    if (response.ok) {
      // The created email's id is not needed; drain the body so the connection can be reused.
      await response.body?.cancel();
      return;
    }
    const message = maskEmails(describeRefusal(await readJson(response), response.statusText));
    throw new UseSendRefusedError(message, response.status, isRetryableStatus(response.status));
  }
}
