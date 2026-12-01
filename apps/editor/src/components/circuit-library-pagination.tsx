import type {
  CircuitLibraryPageMetadata,
  CircuitLibraryQueryParams,
} from "./circuit-library-query";
export function CircuitLibraryPagination({
  metadata,
  query,
  onChange,
}: {
  metadata: CircuitLibraryPageMetadata;
  query: CircuitLibraryQueryParams;
  onChange: (patch: CircuitLibraryQueryParams) => void;
}) {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 24;
  const total = metadata.total ?? metadata.totalCount;
  const pages =
    metadata.totalPages ??
    (total !== undefined
      ? Math.max(1, Math.ceil(total / pageSize))
      : page + Number(!!metadata.hasMore));
  const hasMultiplePages = pages > 1 || page > 1 || !!metadata.hasMore;
  const showSizeControl = pageSize !== 24 || (total ?? 0) > 12;
  if (!hasMultiplePages && !showSizeControl) return null;
  const buttons = [...new Set([1, page - 1, page, page + 1, pages])]
    .filter((n) => n >= 1 && n <= pages)
    .sort((a, b) => a - b);
  return (
    <nav aria-label="分页" className="library-pagination">
      {hasMultiplePages && (
        <>
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => onChange({ page: page - 1 })}
          >
            上一页
          </button>
          {buttons.map((n, i) => (
            <span key={n}>
              {n - (buttons[i - 1] ?? 0) > 1 && "…"}
              <button
                type="button"
                aria-current={page === n ? "page" : undefined}
                onClick={() => onChange({ page: n })}
              >
                {n}
              </button>
            </span>
          ))}
          <button
            type="button"
            disabled={!metadata.hasMore && page >= pages}
            onClick={() => onChange({ page: page + 1 })}
          >
            下一页
          </button>
          <span>
            第 {page} / {pages} 页
            {total !== undefined ? ` · 共 ${total} 条` : ""}
          </span>
        </>
      )}
      <select
        aria-label="每页条数"
        value={pageSize}
        onChange={(e) =>
          onChange({ page: 1, pageSize: Number(e.target.value) })
        }
      >
        {[12, 24, 48].map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </nav>
  );
}
