export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

export interface PaginationParams {
  limit: number;
  offset: number;
}

export interface PaginatedResult<T> {
  data: T[];
  pagination: {
    limit: number;
    offset: number;
    total?: number;
  };
}

/**
 * Parse and cap limit/offset query parameters.
 */
export function parsePagination(
  query: { limit?: string; offset?: string },
  defaults?: { limit?: number; maxLimit?: number },
): PaginationParams {
  const maxLimit = defaults?.maxLimit ?? MAX_PAGE_SIZE;
  const rawLimit = parseInt(query.limit ?? String(defaults?.limit ?? DEFAULT_PAGE_SIZE), 10);
  const limit = Number.isNaN(rawLimit)
    ? (defaults?.limit ?? DEFAULT_PAGE_SIZE)
    : Math.min(Math.max(rawLimit, 1), maxLimit);
  const rawOffset = parseInt(query.offset ?? '0', 10);
  const offset = Number.isNaN(rawOffset) ? 0 : Math.max(rawOffset, 0);
  return { limit, offset };
}
