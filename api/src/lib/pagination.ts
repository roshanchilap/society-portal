import type { Context } from "hono";

export interface PaginationParams {
  page: number;
  limit: number;
  offset: number;
  explicit: boolean;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

/**
 * Parses ?page & ?limit query params safely.
 * When neither is provided, uses `fallbackLimit` (typically higher for backward compatibility)
 * while still bounding D1 reads.
 */
export function parsePagination(
  c: Context,
  defaultLimit = 20,
  maxLimit = 100,
  fallbackLimit = 100,
): PaginationParams {
  const rawPage = c.req.query("page");
  const rawLimit = c.req.query("limit");
  const explicit = rawPage !== undefined || rawLimit !== undefined;

  const page = Math.max(1, Number.parseInt(rawPage ?? "1", 10) || 1);
  const requestedLimit = rawLimit
    ? Number.parseInt(rawLimit, 10) || defaultLimit
    : explicit
      ? defaultLimit
      : fallbackLimit;
  const limit = Math.min(Math.max(1, requestedLimit), maxLimit);
  const offset = (page - 1) * limit;

  return { page, limit, offset, explicit };
}

export function buildPaginationMeta(
  page: number,
  limit: number,
  total: number,
): PaginationMeta {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    page,
    limit,
    total,
    totalPages,
    hasMore: page < totalPages,
  };
}
