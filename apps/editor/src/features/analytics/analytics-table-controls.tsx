import { useMemo, useState } from "react";

export type SortOrder = "asc" | "desc";

export function compareNullableNumbers(
  a: number | null | undefined,
  b: number | null | undefined,
  order: SortOrder,
): number {
  const aMissing = a === null || a === undefined || Number.isNaN(a);
  const bMissing = b === null || b === undefined || Number.isNaN(b);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return order === "asc" ? a - b : b - a;
}

export function compareStrings(a: string, b: string, order: SortOrder): number {
  const delta = a.localeCompare(b, undefined, { sensitivity: "base" });
  return order === "asc" ? delta : -delta;
}

export function SortableHeader<K extends string>({
  label,
  columnKey,
  activeSort,
  order,
  onSort,
  align = "left",
}: {
  label: string;
  columnKey: K;
  activeSort: K;
  order: SortOrder;
  onSort: (key: K) => void;
  align?: "left" | "right";
}) {
  const active = activeSort === columnKey;
  const ariaSort = active
    ? order === "asc"
      ? "ascending"
      : "descending"
    : "none";
  return (
    <th
      scope="col"
      aria-sort={ariaSort}
      className={align === "right" ? "analytics-col-num" : undefined}
    >
      <button
        type="button"
        className="analytics-sort-btn"
        data-active={active ? "true" : "false"}
        data-sort-column={columnKey}
        onClick={() => onSort(columnKey)}
      >
        <span>{label}</span>
        <svg
          className="analytics-sort-icon"
          viewBox="0 0 12 12"
          width="12"
          height="12"
          aria-hidden="true"
        >
          <path
            d="M6 1.5 9 5H3Z"
            className={
              active && order === "asc"
                ? "analytics-sort-arrow-active"
                : "analytics-sort-arrow"
            }
          />
          <path
            d="M6 10.5 3 7h6Z"
            className={
              active && order === "desc"
                ? "analytics-sort-arrow-active"
                : "analytics-sort-arrow"
            }
          />
        </svg>
      </button>
    </th>
  );
}

function visiblePages(current: number, total: number): (number | "ellipsis")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: (number | "ellipsis")[] = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("ellipsis");
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < total - 1) pages.push("ellipsis");
  pages.push(total);
  return pages;
}

export function TablePagination({
  total,
  page,
  pageSize,
  pageSizeOptions = [10, 20, 50],
  onPageChange,
  onPageSizeChange,
  label,
  summaryText,
}: {
  total: number;
  page: number;
  pageSize: number;
  pageSizeOptions?: readonly number[];
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  label: string;
  summaryText?: string | undefined;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(total, safePage * pageSize);
  const pages = visiblePages(safePage, totalPages);

  return (
    <footer className="analytics-pagination" aria-label={`${label} pagination`}>
      <span className="analytics-pagination-summary">
        {summaryText ??
          (total === 0
            ? `0 ${label}`
            : `Showing ${start}–${end} of ${total} ${label}`)}
      </span>
      <div className="analytics-pagination-controls">
        <label className="analytics-inline-field analytics-page-size">
          <span>Rows</span>
          <select
            aria-label={`Rows per page for ${label}`}
            value={pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
          >
            {pageSizeOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <div className="analytics-pagination-pages">
          <button
            type="button"
            className="analytics-btn analytics-btn-sm"
            disabled={safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
          >
            Previous
          </button>
          {pages.map((entry, index) =>
            entry === "ellipsis" ? (
              <span
                key={`ellipsis-${index}`}
                className="analytics-pagination-ellipsis"
                aria-hidden="true"
              >
                …
              </span>
            ) : (
              <button
                key={entry}
                type="button"
                className="analytics-btn analytics-btn-sm analytics-page-num"
                aria-current={entry === safePage ? "page" : undefined}
                onClick={() => onPageChange(entry)}
              >
                {entry}
              </button>
            ),
          )}
          <button
            type="button"
            className="analytics-btn analytics-btn-sm"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(safePage + 1)}
          >
            Next
          </button>
        </div>
      </div>
    </footer>
  );
}

export function useClientTable<T, K extends string>({
  rows,
  comparators,
  defaultSort,
  defaultOrder = "desc",
  defaultDirections,
  defaultPageSize = 10,
}: {
  rows: readonly T[];
  comparators: Record<K, (a: T, b: T, order: SortOrder) => number>;
  defaultSort: NoInfer<K>;
  defaultOrder?: SortOrder;
  defaultDirections?: Partial<Record<NoInfer<K>, SortOrder>>;
  defaultPageSize?: number;
}) {
  const [sort, setSort] = useState<K>(defaultSort);
  const [order, setOrder] = useState<SortOrder>(defaultOrder);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(defaultPageSize);

  const sortedRows = useMemo(() => {
    const compare = comparators[sort];
    return [...rows].sort((a, b) => compare(a, b, order));
  }, [rows, comparators, sort, order]);

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const safePage = Math.min(page, totalPages);

  const pagedRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sortedRows.slice(start, start + pageSize);
  }, [sortedRows, safePage, pageSize]);

  const toggleSort = (column: K) => {
    setPage(1);
    if (column === sort) {
      setOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSort(column);
      setOrder(defaultDirections?.[column] ?? "desc");
    }
  };

  const setPageSize = (nextSize: number) => {
    setPageSizeState(nextSize);
    setPage(1);
  };

  return {
    sort,
    order,
    page: safePage,
    pageSize,
    total: sortedRows.length,
    pagedRows,
    toggleSort,
    setPage,
    setPageSize,
  };
}
