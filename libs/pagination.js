/**
 * Parses optional ?page=&limit= query params.
 * When neither is supplied, pagination is disabled to preserve legacy unpaginated callers.
 */
export const parsePagination = (query = {}, { defaultLimit = 50, maxLimit = 200 } = {}) => {
  const hasPage = query.page !== undefined && query.page !== '';
  const hasLimit = query.limit !== undefined && query.limit !== '';

  if (!hasPage && !hasLimit) {
    return { enabled: false, page: 1, limit: 0, skip: 0 };
  }

  const parsedPage = parseInt(query.page, 10);
  const parsedLimit = parseInt(query.limit, 10);

  const page = Number.isNaN(parsedPage) || parsedPage < 1 ? 1 : parsedPage;
  const limit = Number.isNaN(parsedLimit) || parsedLimit < 1
    ? defaultLimit
    : Math.min(parsedLimit, maxLimit);

  return {
    enabled: true,
    page,
    limit,
    skip: (page - 1) * limit
  };
};

export const buildPaginationMeta = (total, page, limit) => ({
  page,
  limit,
  total,
  totalPages: limit > 0 ? Math.ceil(total / limit) : 1
});
