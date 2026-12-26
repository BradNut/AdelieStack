import { notFoundMessage, StatusCodes } from '@adelie/shared';
import type { NotFoundHandler } from 'hono';

/**
 * Answers a request no route matched with `{ message }` JSON and a 404. The message comes from {@link notFoundMessage},
 * so the web proxy's own refusals stay identical to the API's.
 */
export const notFound: NotFoundHandler = (c) => c.json({ message: notFoundMessage(c.req.path) }, StatusCodes.NOT_FOUND);
