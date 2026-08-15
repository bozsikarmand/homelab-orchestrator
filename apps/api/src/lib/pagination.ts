/**
 * Reusable pagination helper for Express list endpoints (F-P7-001).
 *
 * Reads `page`, `limit`, and `offset` query parameters, applies safe defaults
 * and a hard maximum, and returns Prisma-compatible `skip`/`take` values.
 */

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

export interface PaginationParams {
  page: number;
  limit: number;
  skip: number;
  take: number;
  offset: number;
}

export interface PaginationOptions {
  defaultLimit?: number;
  maxLimit?: number;
}

export function parsePagination(
  query: Record<string, unknown>,
  options: PaginationOptions = {}
): PaginationParams {
  const defaultLimit = options.defaultLimit ?? DEFAULT_PAGE_SIZE;
  const maxLimit = options.maxLimit ?? MAX_PAGE_SIZE;

  let page = typeof query.page === 'string' ? parseInt(query.page, 10) : 1;
  let limit = typeof query.limit === 'string' ? parseInt(query.limit, 10) : defaultLimit;
  let offset = typeof query.offset === 'string' ? parseInt(query.offset, 10) : undefined;

  if (!Number.isFinite(page) || page < 1) page = 1;
  if (!Number.isFinite(limit) || limit < 1) limit = defaultLimit;
  if (limit > maxLimit) limit = maxLimit;

  if (offset === undefined || !Number.isFinite(offset) || offset < 0) {
    offset = (page - 1) * limit;
  }

  return {
    page,
    limit,
    skip: offset,
    take: limit,
    offset,
  };
}
