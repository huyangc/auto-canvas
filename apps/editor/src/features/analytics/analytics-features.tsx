import { useCallback } from "react";
import { fetchAnalyticsFeatures, type Action } from "./analytics-client";
import { Resource } from "./analytics-resource";
import { percent } from "./analytics-overview";
import {
  SortableHeader,
  TablePagination,
  compareNullableNumbers,
  compareStrings,
  useClientTable,
  type SortOrder,
} from "./analytics-table-controls";

type ActionRow = Action & { uniqueUsers?: number };
type ActionSortKey =
  | "action"
  | "category"
  | "okCount"
  | "failedCount"
  | "totalCount"
  | "uniqueUsers"
  | "successRate";

const successRate = (row: ActionRow): number | null =>
  row.totalCount > 0 ? row.okCount / row.totalCount : null;

const ACTION_COMPARATORS: Record<
  ActionSortKey,
  (a: ActionRow, b: ActionRow, order: SortOrder) => number
> = {
  action: (a, b, order) => compareStrings(a.action, b.action, order),
  category: (a, b, order) =>
    compareStrings(a.category, b.category, order) ||
    compareStrings(a.action, b.action, "asc"),
  okCount: (a, b, order) =>
    compareNullableNumbers(a.okCount, b.okCount, order) ||
    compareStrings(a.action, b.action, "asc"),
  failedCount: (a, b, order) =>
    compareNullableNumbers(a.failedCount, b.failedCount, order) ||
    compareStrings(a.action, b.action, "asc"),
  totalCount: (a, b, order) =>
    compareNullableNumbers(a.totalCount, b.totalCount, order) ||
    compareStrings(a.action, b.action, "asc"),
  uniqueUsers: (a, b, order) =>
    compareNullableNumbers(
      a.uniqueUsers ?? null,
      b.uniqueUsers ?? null,
      order,
    ) || compareStrings(a.action, b.action, "asc"),
  successRate: (a, b, order) =>
    compareNullableNumbers(successRate(a), successRate(b), order) ||
    compareStrings(a.action, b.action, "asc"),
};

const ACTION_DEFAULT_DIRECTIONS: Partial<Record<ActionSortKey, SortOrder>> = {
  action: "asc",
  category: "asc",
};

export function ActionTable({
  actions,
  adoption = false,
}: {
  actions: ActionRow[];
  adoption?: boolean;
}) {
  const table = useClientTable({
    rows: actions,
    comparators: ACTION_COMPARATORS,
    defaultSort: "totalCount",
    defaultOrder: "desc",
    defaultDirections: ACTION_DEFAULT_DIRECTIONS,
    defaultPageSize: 10,
  });

  if (actions.length === 0) {
    return (
      <p className="analytics-empty-note">
        No recorded actions in this window.
      </p>
    );
  }

  return (
    <>
      <div className="analytics-scroll">
        <table>
          <thead>
            <tr>
              <SortableHeader
                label="Action"
                columnKey="action"
                activeSort={table.sort}
                order={table.order}
                onSort={table.toggleSort}
              />
              <SortableHeader
                label="Category"
                columnKey="category"
                activeSort={table.sort}
                order={table.order}
                onSort={table.toggleSort}
              />
              <SortableHeader
                label="OK"
                columnKey="okCount"
                activeSort={table.sort}
                order={table.order}
                onSort={table.toggleSort}
                align="right"
              />
              <SortableHeader
                label="Failed"
                columnKey="failedCount"
                activeSort={table.sort}
                order={table.order}
                onSort={table.toggleSort}
                align="right"
              />
              <SortableHeader
                label="Total"
                columnKey="totalCount"
                activeSort={table.sort}
                order={table.order}
                onSort={table.toggleSort}
                align="right"
              />
              {adoption && (
                <SortableHeader
                  label="Unique users"
                  columnKey="uniqueUsers"
                  activeSort={table.sort}
                  order={table.order}
                  onSort={table.toggleSort}
                  align="right"
                />
              )}
              <SortableHeader
                label="Success rate"
                columnKey="successRate"
                activeSort={table.sort}
                order={table.order}
                onSort={table.toggleSort}
              />
            </tr>
          </thead>
          <tbody>
            {table.pagedRows.map((a) => (
              <tr key={a.action}>
                <th scope="row">
                  <code className="analytics-action-code">{a.action}</code>
                </th>
                <td>
                  <span className="analytics-badge">{a.category}</span>
                </td>
                <td className="analytics-col-num">{a.okCount}</td>
                <td className="analytics-col-num">{a.failedCount}</td>
                <td className="analytics-col-num">{a.totalCount}</td>
                {adoption && (
                  <td className="analytics-col-num">{a.uniqueUsers}</td>
                )}
                <td>
                  <div className="analytics-rate-cell">
                    <progress
                      aria-label="Success rate"
                      value={a.okCount}
                      max={a.totalCount || 1}
                    />
                    <span>{percent(successRate(a))}</span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <TablePagination
        total={table.total}
        page={table.page}
        pageSize={table.pageSize}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
        label="actions"
      />
    </>
  );
}

export function FeaturesPanel({
  days,
  revision,
}: {
  days: number;
  revision: number;
}) {
  const load = useCallback(() => fetchAnalyticsFeatures(days), [days]);
  return (
    <Resource load={load} revision={revision}>
      {({ features, modePreference: m }) => (
        <>
          <section>
            <h2>Mode preference</h2>
            <div className="analytics-mode-pref">
              <div className="analytics-mode-card">
                <span className="analytics-badge">Auto</span>
                <p>
                  Auto · {m.autoUsers} users · {m.autoCount} actions
                </p>
              </div>
              <div className="analytics-mode-card">
                <span className="analytics-badge">Draw</span>
                <p>
                  Draw · {m.drawUsers} users · {m.drawCount} actions
                </p>
              </div>
            </div>
          </section>
          <section>
            <h2>Feature adoption</h2>
            <ActionTable actions={features} adoption />
          </section>
        </>
      )}
    </Resource>
  );
}
