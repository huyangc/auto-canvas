import { useCallback, type ReactNode } from "react";
import {
  ConversionFunnel,
  GrowthActivityChart,
  OperationsTrendChart,
} from "./analytics-charts";
import {
  fetchAnalyticsRetention,
  fetchAnalyticsTrends,
  type Overview,
} from "./analytics-client";
import { Resource } from "./analytics-resource";
import {
  SortableHeader,
  TablePagination,
  compareNullableNumbers,
  compareStrings,
  useClientTable,
  type SortOrder,
} from "./analytics-table-controls";

export const percent = (rate: number | null) =>
  rate === null ? "—" : Math.round(rate * 1000) / 10 + "%";

type CohortRow = Awaited<
  ReturnType<typeof fetchAnalyticsRetention>
>["cohorts"][number];
type CohortSortKey = "weekStart" | "size" | "d1" | "d3" | "d7" | "d14" | "d30";

const COHORT_COMPARATORS: Record<
  CohortSortKey,
  (a: CohortRow, b: CohortRow, order: SortOrder) => number
> = {
  weekStart: (a, b, order) => compareStrings(a.weekStart, b.weekStart, order),
  size: (a, b, order) =>
    compareNullableNumbers(a.size, b.size, order) ||
    compareStrings(a.weekStart, b.weekStart, "desc"),
  d1: (a, b, order) =>
    compareNullableNumbers(a.d1.rate, b.d1.rate, order) ||
    compareStrings(a.weekStart, b.weekStart, "desc"),
  d3: (a, b, order) =>
    compareNullableNumbers(a.d3.rate, b.d3.rate, order) ||
    compareStrings(a.weekStart, b.weekStart, "desc"),
  d7: (a, b, order) =>
    compareNullableNumbers(a.d7.rate, b.d7.rate, order) ||
    compareStrings(a.weekStart, b.weekStart, "desc"),
  d14: (a, b, order) =>
    compareNullableNumbers(a.d14.rate, b.d14.rate, order) ||
    compareStrings(a.weekStart, b.weekStart, "desc"),
  d30: (a, b, order) =>
    compareNullableNumbers(a.d30.rate, b.d30.rate, order) ||
    compareStrings(a.weekStart, b.weekStart, "desc"),
};

function RetentionCohortTable({
  cohorts,
  excludedUnknownFirstSeen,
}: {
  cohorts: CohortRow[];
  excludedUnknownFirstSeen: number;
}) {
  const table = useClientTable({
    rows: cohorts,
    comparators: COHORT_COMPARATORS,
    defaultSort: "weekStart",
    defaultOrder: "desc",
    defaultPageSize: 10,
  });

  return (
    <>
      {cohorts.length === 0 ? (
        <p className="analytics-empty-note">
          No retention cohorts in this window.
        </p>
      ) : (
        <div className="analytics-scroll">
          <table>
            <thead>
              <tr>
                <SortableHeader
                  label="Week (UTC)"
                  columnKey="weekStart"
                  activeSort={table.sort}
                  order={table.order}
                  onSort={table.toggleSort}
                />
                <SortableHeader
                  label="Users"
                  columnKey="size"
                  activeSort={table.sort}
                  order={table.order}
                  onSort={table.toggleSort}
                  align="right"
                />
                {(["d1", "d3", "d7", "d14", "d30"] as const).map((k) => (
                  <SortableHeader
                    key={k}
                    label={k.toUpperCase()}
                    columnKey={k}
                    activeSort={table.sort}
                    order={table.order}
                    onSort={table.toggleSort}
                    align="right"
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {table.pagedRows.map((c) => (
                <tr key={c.weekStart}>
                  <th scope="row">{c.weekStart}</th>
                  <td className="analytics-col-num">{c.size}</td>
                  {(["d1", "d3", "d7", "d14", "d30"] as const).map((k) => (
                    <td key={k} className="analytics-col-num">
                      {percent(c[k].rate)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <TablePagination
        total={table.total}
        page={table.page}
        pageSize={table.pageSize}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
        label="cohorts"
      />
      {excludedUnknownFirstSeen > 0 && (
        <p className="analytics-footnote">
          {excludedUnknownFirstSeen} excluded with unknown first seen date.
        </p>
      )}
    </>
  );
}

function Metric({
  title,
  value,
  children,
}: {
  title: string;
  value: ReactNode;
  children: ReactNode;
}) {
  return (
    <article>
      <h3>{title}</h3>
      <strong>{value}</strong>
      <p>{children}</p>
    </article>
  );
}

export function OverviewPanel({
  overview,
  accounts,
  days,
  revision,
}: {
  overview: Overview;
  accounts: boolean;
  days: number;
  revision: number;
}) {
  const { users: u, engagement: e, assets: a, retention: r } = overview;
  const trends = useCallback(() => fetchAnalyticsTrends(days), [days]);
  const retention = useCallback(() => fetchAnalyticsRetention(8), []);
  const delta = u.newInWindow - u.prevNewInWindow;
  return (
    <>
      <div className="analytics-metrics">
        <Metric title="Total users" value={u.total}>
          {accounts &&
            `${u.activeAccounts} active · ${u.disabledAccounts} disabled · `}
          {u.admins} admins
        </Metric>
        <Metric title="New users" value={u.newInWindow}>
          {u.newToday} today · {u.new7d} in 7d · {u.new30d} in 30d
          <br />
          {delta > 0 ? "+" : ""}
          {delta} vs previous {days}d
        </Metric>
        <Metric title="Active users" value={e.dau + " DAU"}>
          {e.wau} WAU · {e.mau} MAU · {percent(e.stickiness)} DAU/MAU
        </Metric>
        <Metric
          title="Recent activity"
          value={e.activeLastHour + " in the last hour"}
        >
          {accounts
            ? `${e.activeSessions} active sessions`
            : "Sessions managed by silicon-notebook"}
        </Metric>
        <Metric title="Retention" value={"D1 " + percent(r.d1Rate)}>
          D1 {r.d1Retained}/{r.d1Eligible} eligible · D7 {percent(r.d7Rate)} (
          {r.d7Retained}/{r.d7Eligible} eligible)
        </Metric>
        <Metric title="Cloud assets" value={a.totalProjects + " projects"}>
          {a.avgProjectsPerUser.toFixed(1)} projects/user · {a.totalComponents}{" "}
          published components
          <br />
          {a.actionsInWindow} actions · {a.savesInWindow} saves in {days}d
        </Metric>
      </div>
      <Resource load={trends} revision={revision}>
        {({ series }) => (
          <div className="analytics-chart-grid">
            <GrowthActivityChart series={series} />
            <OperationsTrendChart series={series} />
          </div>
        )}
      </Resource>
      <ConversionFunnel funnel={overview.funnel} />
      <section>
        <h2>Weekly retention cohorts</h2>
        <Resource load={retention} revision={revision}>
          {(data) => (
            <RetentionCohortTable
              cohorts={data.cohorts}
              excludedUnknownFirstSeen={data.excludedUnknownFirstSeen}
            />
          )}
        </Resource>
      </section>
    </>
  );
}
