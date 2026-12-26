import { API_BASE_PATH, AUTH_ROUTE, isDevelopmentEnvironment, MAX_REQUEST_BODY_BYTES, STORAGE_ROUTE } from '@adelie/shared';
import { inject, injectable } from '@needle-di/core';
import { contextStorage } from 'hono/context-storage';
import { AdminExampleController } from './admin/admin-example.controller';
import { AuthService } from './auth/auth.service';
import { authSession } from './auth/auth-session.middleware';
import { ConfigService } from './common/configs/config.service';
import { RootController } from './common/factories/controllers.factory';
import { requestBodyLimit } from './common/middleware/body-limit.middleware';
import { browserSessions } from './common/middleware/browser-session.middleware';
import { serveEmojiFavicon } from './common/middleware/emoji-favicon.middleware';
import { errorHandler } from './common/middleware/error-handler.middleware';
import { requestLocale } from './common/middleware/locale.middleware';
import { notFound } from './common/middleware/not-found.middleware';
import { otelInstrumentation } from './common/middleware/otel.middleware';
import { serverRequestId } from './common/middleware/request-id.middleware';
import { requestLogger } from './common/middleware/request-logger.middleware';
import { securityHeaders } from './common/middleware/security-headers.middleware';
import { LoggerService } from './common/services/logger.service';
import { createClientAddressResolver } from './common/utils/client-address-warning';
import { clientIpOptionsFromEnvs } from './common/utils/ip';
import { ConfigController } from './config/config.controller';
import configureOpenAPI from './configure-open-api';
import { StorageWebhookController } from './storage/storage-webhook.controller';
import { UsersController } from './users/users.controller';

@injectable()
export class ApplicationController extends RootController {
  constructor(
    private readonly authService = inject(AuthService),
    private readonly usersController = inject(UsersController),
    private readonly storageWebhookController = inject(StorageWebhookController),
    private readonly configController = inject(ConfigController),
    private readonly adminExampleController = inject(AdminExampleController),
    private readonly configService = inject(ConfigService),
    private readonly loggerService = inject(LoggerService),
  ) {
    super();
  }

  routes() {
    return this.controller
      .get('/', (c) => {
        return c.json({ status: 'ok' });
      })
      .get('/healthz', (c) => {
        // Public, so it answers only that the API is up; provider outages are found in the logs.
        return c.json({ status: 'ok' });
      });
  }

  registerControllers() {
    const api = this.controller
      .basePath(API_BASE_PATH)
      .use(otelInstrumentation())
      .use(securityHeaders(clientIpOptionsFromEnvs(this.configService.envs)))
      .use(serverRequestId())
      .use(contextStorage())
      .use(requestLocale)
      .use(browserSessions(this.configService.envs))
      .use(serveEmojiFavicon('📝', API_BASE_PATH))
      .use(requestLogger(this.loggerService.log))
      // Ahead of every route, Better Auth's and the storage webhook's included, so no handler buffers an oversized body.
      .use(requestBodyLimit(MAX_REQUEST_BODY_BYTES));

    // Better Auth owns /api/auth/* with its own request/response shapes. It is registered
    // before the session middleware and every other route, and kept out of the returned
    // chain so it stays outside the api-contract RPC types.
    // Better Auth's limiter keys on the client IP, and with none every client shares one bucket per path. Resolved here
    // only for that warning; with rate limiting off no bucket is shared, so there is nothing to resolve.
    const resolveClientAddress = this.configService.envs.DISABLE_RATE_LIMIT
      ? undefined
      : createClientAddressResolver(clientIpOptionsFromEnvs(this.configService.envs), () => this.loggerService.log);
    api.on(['GET', 'POST'], `${AUTH_ROUTE}/*`, (c) => {
      resolveClientAddress?.(c);
      return this.authService.auth.handler(c.req.raw);
    });

    const app = api
      .use(authSession(this.authService))
      .route('/', this.routes())
      .route('/config', this.configController.routes())
      .route('/users', this.usersController.routes())
      .route('/admin', this.adminExampleController.routes())
      .route(STORAGE_ROUTE, this.storageWebhookController.routes())
      .onError(errorHandler({ envs: this.configService.envs, logger: this.loggerService.log }))
      .notFound(notFound);

    // The reference and its document map the whole API surface, so only development serves them (#235).
    if (isDevelopmentEnvironment(this.configService.envs.ENVIRONMENT)) configureOpenAPI(app);
    return app;
  }
}
