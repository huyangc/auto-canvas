import { useCallback, useEffect, useRef, useState } from "react";
import {
  deleteAdminUser,
  fetchAnalyticsUsers,
  fetchAnalyticsUserDetail,
  grantCanvasAdminByUsername,
  resetAdminUserPassword,
  setCanvasAdmin,
  updateAdminUser,
  type AnalyticsUser,
  type UsersParams,
} from "./analytics-client";
import { ActionTable } from "./analytics-features";
import { UserDailyChart } from "./analytics-charts";
import { Resource } from "./analytics-resource";
import {
  SortableHeader,
  TablePagination,
  type SortOrder,
} from "./analytics-table-controls";

type UserSortKey =
  | "lastActive"
  | "firstSeen"
  | "projects"
  | "components"
  | "activeDays"
  | "actions"
  | "name"
  | "role"
  | "status";

const USER_SORT_LABELS: Record<UserSortKey, string> = {
  lastActive: "Last active",
  firstSeen: "First seen",
  projects: "Projects",
  components: "Components",
  activeDays: "Active days",
  actions: "Actions",
  name: "Name",
  role: "Role",
  status: "Status",
};

const USER_DEFAULT_DIRECTIONS: Partial<Record<UserSortKey, SortOrder>> = {
  name: "asc",
};

const time = (date: string | null) =>
  date ? new Date(date).toLocaleString() : "—";

const roleLabel = (u: AnalyticsUser, accounts: boolean) => {
  if (accounts) return u.role;
  if (u.notebookAdmin) return "Notebook Admin";
  if (u.canvasAdmin || u.role === "admin") return "Canvas Admin";
  return "User";
};

const roleBadgeVariant = (u: AnalyticsUser, accounts: boolean) => {
  if (accounts) return u.role === "admin" ? "canvas" : "user";
  if (u.notebookAdmin) return "notebook";
  if (u.canvasAdmin || u.role === "admin") return "canvas";
  return "user";
};

const statusLabel = (u: AnalyticsUser) =>
  [
    u.disabled ? "Disabled" : "Active",
    ...(u.mustChangePassword ? ["Password reset required"] : []),
  ].join(" · ");

const statusBadgeVariant = (u: AnalyticsUser) => {
  if (u.disabled) return "disabled";
  if (u.mustChangePassword) return "warning";
  return "active";
};

function ShieldIcon() {
  return (
    <svg
      className="analytics-btn-icon"
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.8 13 3.7v4c0 3.1-2.1 5.4-5 6.5-2.9-1.1-5-3.4-5-6.5v-4L8 1.8Z" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg
      className="analytics-btn-icon"
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

function UserDetail({
  id,
  days,
  revision,
  close,
  accounts,
}: {
  id: string;
  days: number;
  revision: number;
  close: () => void;
  accounts: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [id]);
  const load = useCallback(
    () => fetchAnalyticsUserDetail(id, days),
    [id, days],
  );
  return (
    <aside className="analytics-detail-drawer" aria-label="User Detail">
      <header className="analytics-detail-header">
        <h2 tabIndex={-1} ref={heading}>
          User Detail
        </h2>
        <button
          type="button"
          className="analytics-btn analytics-btn-sm"
          onClick={close}
        >
          Close
        </button>
      </header>
      <Resource load={load} revision={revision}>
        {({ user: u, actions, daily }) => (
          <>
            <div className="analytics-detail-summary">
              <h3>{u.displayName}</h3>
              <p>
                {u.username && u.username + " · "}
                <span
                  className={`analytics-badge analytics-role-badge--${roleBadgeVariant(u, accounts)}`}
                >
                  {roleLabel(u, accounts)}
                </span>
                {accounts && (
                  <>
                    {" "}
                    <span
                      className={`analytics-badge analytics-status-badge--${statusBadgeVariant(u)}`}
                    >
                      {statusLabel(u)}
                    </span>
                  </>
                )}
              </p>
              <p>
                First seen {time(u.firstSeenAt)} · Last active{" "}
                {time(u.lastActiveAt)}
              </p>
              <p>
                {u.projectCount} projects · {u.componentCount} components ·{" "}
                {u.activeDaysInWindow} active days · {u.actionsInWindow} actions
              </p>
            </div>
            <UserDailyChart daily={daily} />
            <h3>Actions</h3>
            <ActionTable actions={actions} />
          </>
        )}
      </Resource>
    </aside>
  );
}

type Operation = (
  job: () => Promise<unknown>,
  message: string,
) => Promise<void>;

function CanvasAdminControl({
  user: u,
  busy,
  stale = false,
  run,
}: {
  user: AnalyticsUser;
  busy: boolean;
  stale?: boolean;
  run: Operation;
}) {
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  useEffect(() => {
    if (!u.canvasAdmin || stale) setConfirmRevoke(false);
  }, [u.canvasAdmin, stale]);

  return (
    <fieldset
      className="analytics-manage-fieldset"
      disabled={busy || stale}
      aria-label={"Manage " + u.displayName}
    >
      <div className="analytics-manage-actions">
        {u.canvasAdmin ? (
          <button
            type="button"
            className="analytics-btn analytics-btn-sm analytics-btn-danger-outline"
            onClick={() => setConfirmRevoke((open) => !open)}
          >
            <ShieldIcon />
            <span>Revoke Canvas admin</span>
          </button>
        ) : (
          <button
            type="button"
            className="analytics-btn analytics-btn-sm analytics-btn-grant"
            onClick={() =>
              void run(() => setCanvasAdmin(u.id, true), "Canvas admin granted")
            }
          >
            <ShieldIcon />
            <span>Grant Canvas admin</span>
          </button>
        )}
      </div>
      {confirmRevoke && u.canvasAdmin && (
        <div className="analytics-inline-confirm" role="group">
          <p>Revoke Canvas admin for {u.displayName}?</p>
          <div className="analytics-inline-confirm-actions">
            <button
              type="button"
              className="analytics-btn analytics-btn-sm analytics-btn-danger"
              onClick={() =>
                void run(async () => {
                  await setCanvasAdmin(u.id, false);
                  setConfirmRevoke(false);
                }, "Canvas admin revoked")
              }
            >
              Confirm revoke
            </button>
            <button
              type="button"
              className="analytics-btn analytics-btn-sm"
              onClick={() => setConfirmRevoke(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </fieldset>
  );
}

function Management({
  user: u,
  own,
  busy,
  stale = false,
  run,
  onPassword,
  onDelete,
}: {
  user: AnalyticsUser;
  own: boolean;
  busy: boolean;
  stale?: boolean;
  run: Operation;
  onPassword: (password: string) => void;
  onDelete: () => void;
}) {
  const [confirm, setConfirm] = useState<
    "revoke-admin" | "disable" | "reset" | "delete" | null
  >(null);
  const [name, setName] = useState("");
  const admin = u.role === "admin";

  useEffect(() => {
    if (stale) {
      setConfirm(null);
      setName("");
    }
  }, [stale]);

  return (
    <fieldset
      className="analytics-manage-fieldset"
      disabled={own || busy || stale}
      aria-label={"Manage " + u.displayName}
    >
      {own && (
        <span className="analytics-pill analytics-pill-muted">
          Current account
        </span>
      )}
      <div className="analytics-manage-actions">
        {admin ? (
          <button
            type="button"
            className="analytics-btn analytics-btn-sm analytics-btn-warning-outline"
            onClick={() => setConfirm("revoke-admin")}
          >
            <ShieldIcon />
            <span>Revoke admin</span>
          </button>
        ) : (
          <button
            type="button"
            className="analytics-btn analytics-btn-sm analytics-btn-grant"
            onClick={() =>
              void run(
                () => updateAdminUser(u.id, { role: "admin" }),
                "Role updated",
              )
            }
          >
            <ShieldIcon />
            <span>Grant admin</span>
          </button>
        )}
        {u.disabled ? (
          <button
            type="button"
            className="analytics-btn analytics-btn-sm analytics-btn-success-outline"
            onClick={() =>
              void run(
                () => updateAdminUser(u.id, { disabled: false }),
                "Account enabled",
              )
            }
          >
            Enable
          </button>
        ) : (
          <button
            type="button"
            className="analytics-btn analytics-btn-sm analytics-btn-warning-outline"
            onClick={() => setConfirm("disable")}
          >
            Disable
          </button>
        )}
        <button
          type="button"
          className="analytics-btn analytics-btn-sm"
          onClick={() => setConfirm("reset")}
        >
          Reset password
        </button>
        <button
          type="button"
          className="analytics-btn analytics-btn-sm analytics-btn-danger-outline"
          onClick={() => {
            setName("");
            setConfirm("delete");
          }}
        >
          Delete account
        </button>
      </div>
      {confirm === "revoke-admin" && (
        <div className="analytics-inline-confirm" role="group">
          <p>Revoke administrator access for {u.displayName}?</p>
          <div className="analytics-inline-confirm-actions">
            <button
              type="button"
              className="analytics-btn analytics-btn-sm analytics-btn-danger"
              onClick={() =>
                void run(async () => {
                  await updateAdminUser(u.id, { role: "user" });
                  setConfirm(null);
                }, "Role updated")
              }
            >
              Confirm revoke
            </button>
            <button
              type="button"
              className="analytics-btn analytics-btn-sm"
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {confirm === "disable" && (
        <div className="analytics-inline-confirm" role="group">
          <p>Disable account {u.username ?? u.displayName}?</p>
          <div className="analytics-inline-confirm-actions">
            <button
              type="button"
              className="analytics-btn analytics-btn-sm analytics-btn-danger"
              onClick={() =>
                void run(async () => {
                  await updateAdminUser(u.id, { disabled: true });
                  setConfirm(null);
                }, "Account disabled")
              }
            >
              Confirm disable
            </button>
            <button
              type="button"
              className="analytics-btn analytics-btn-sm"
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {confirm === "reset" && (
        <div className="analytics-inline-confirm" role="group">
          <p>Reset the password for {u.username}?</p>
          <div className="analytics-inline-confirm-actions">
            <button
              type="button"
              className="analytics-btn analytics-btn-sm analytics-btn-primary"
              onClick={() =>
                void run(async () => {
                  const result = await resetAdminUserPassword(u.id);
                  onPassword(result.temporaryPassword);
                  setConfirm(null);
                }, "Password reset")
              }
            >
              Confirm reset
            </button>
            <button
              type="button"
              className="analytics-btn analytics-btn-sm"
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {confirm === "delete" && (
        <div className="analytics-inline-confirm" role="group">
          <label>
            Type {u.username} to delete this account and its projects
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="analytics-inline-confirm-actions">
            <button
              type="button"
              className="analytics-btn analytics-btn-sm analytics-btn-danger"
              disabled={!u.username || name !== u.username}
              onClick={() =>
                void run(async () => {
                  await deleteAdminUser(u.id, name);
                  setConfirm(null);
                  onDelete();
                }, "Account deleted")
              }
            >
              Confirm delete
            </button>
            <button
              type="button"
              className="analytics-btn analytics-btn-sm"
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </fieldset>
  );
}

const DEFAULT_USERS_PAGE_SIZE = 50;
const USERS_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

export function UsersPanel({
  accounts,
  canManageCanvasAdmins = false,
  currentUserId,
  days,
  revision,
  refresh,
  onTemporaryPassword,
}: {
  accounts: boolean;
  canManageCanvasAdmins?: boolean;
  currentUserId: string;
  days: number;
  revision: number;
  refresh: () => void;
  onTemporaryPassword: (
    next: { name: string; password: string } | null,
  ) => void;
}) {
  const [query, setQuery] = useState<
    Omit<UsersParams, "days" | "sort"> & { sort: UserSortKey }
  >({
    q: "",
    filter: "all",
    sort: "lastActive",
    order: "desc",
    offset: 0,
    limit: DEFAULT_USERS_PAGE_SIZE,
  });
  const change = (fields: Partial<typeof query>) =>
    setQuery((prev) => ({ ...prev, offset: 0, ...fields }));

  const toggleSort = (column: UserSortKey) => {
    setQuery((prev) => ({
      ...prev,
      offset: 0,
      sort: column,
      order:
        prev.sort === column
          ? prev.order === "asc"
            ? "desc"
            : "asc"
          : (USER_DEFAULT_DIRECTIONS[column] ?? "desc"),
    }));
  };

  const [detail, setDetail] = useState<string | null>(null);
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [grantUsername, setGrantUsername] = useState("");
  const [listState, setListState] = useState<{
    data: { users: AnalyticsUser[]; total: number } | null;
    loadedQuery: typeof query | null;
    loadedRevision: number | null;
    loading: boolean;
    error: string;
  }>({
    data: null,
    loadedQuery: null,
    loadedRevision: null,
    loading: true,
    error: "",
  });
  useEffect(() => {
    let active = true;
    setListState((prev) => ({ ...prev, loading: true, error: "" }));
    void fetchAnalyticsUsers({ ...query, days }).then(
      (data) => {
        if (!active) return;
        if (data.total > 0 && data.users.length === 0 && query.offset > 0) {
          const clamped =
            Math.floor((data.total - 1) / query.limit) * query.limit;
          setQuery((prev) =>
            prev.offset === query.offset &&
            prev.limit === query.limit &&
            prev.q === query.q &&
            prev.filter === query.filter &&
            prev.sort === query.sort &&
            prev.order === query.order
              ? { ...prev, offset: clamped }
              : prev,
          );
        }
        setListState({
          data,
          loadedQuery: query,
          loadedRevision: revision,
          loading: false,
          error: "",
        });
      },
      (err: unknown) => {
        if (!active) return;
        setListState((prev) => ({
          ...prev,
          loading: false,
          error: String(err),
        }));
      },
    );
    return () => {
      active = false;
    };
  }, [query, days, revision]);
  const matchesCurrentQuery =
    listState.loadedQuery !== null &&
    listState.loadedRevision === revision &&
    listState.loadedQuery.q === query.q &&
    listState.loadedQuery.filter === query.filter &&
    listState.loadedQuery.sort === query.sort &&
    listState.loadedQuery.order === query.order &&
    listState.loadedQuery.offset === query.offset &&
    listState.loadedQuery.limit === query.limit;
  const rowsStale =
    listState.loading || Boolean(listState.error) || !matchesCurrentQuery;
  const showFailedEmpty = Boolean(listState.error) && !listState.loading;
  const run: Operation = async (job, success) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await job();
      setMessage(success);
      refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const currentPage = Math.floor(query.offset / query.limit) + 1;
  const sortOptions = (
    Object.entries(USER_SORT_LABELS) as [UserSortKey, string][]
  ).filter(([key]) => accounts || key !== "status");

  return (
    <section>
      <h2>Users</h2>
      {!accounts && (
        <p className="analytics-section-note">
          {canManageCanvasAdmins
            ? "Silicon Notebook administrators are always Canvas administrators and cannot be modified here. You can grant or revoke Canvas-only administrator access for other Silicon Notebook users below."
            : "Accounts and admin roles are inherited from and managed by silicon-notebook. Only Silicon Notebook administrators can configure Canvas-only administrators."}
        </p>
      )}
      {!accounts && canManageCanvasAdmins && (
        <div className="analytics-admin-grant-card">
          <div className="analytics-admin-grant-copy">
            <h3>Grant Canvas Administrator</h3>
            <p>
              Pre-authorize a Silicon Notebook user as a Canvas administrator by
              username, even before their first Canvas visit.
            </p>
          </div>
          <form
            className="analytics-admin-grant-form"
            onSubmit={(event) => {
              event.preventDefault();
              const trimmed = grantUsername.trim();
              if (!trimmed) return;
              void run(async () => {
                await grantCanvasAdminByUsername(trimmed);
                setGrantUsername("");
              }, `Granted Canvas admin to ${trimmed}`);
            }}
          >
            <label className="analytics-grant-field">
              <span>Add Canvas admin by Silicon Notebook username</span>
              <input
                type="text"
                placeholder="Silicon Notebook username"
                value={grantUsername}
                maxLength={128}
                disabled={busy}
                onChange={(e) => setGrantUsername(e.target.value)}
              />
            </label>
            <button
              type="submit"
              className="analytics-btn analytics-btn-primary"
              disabled={busy || !grantUsername.trim()}
            >
              <ShieldIcon />
              <span>Add Canvas admin</span>
            </button>
          </form>
        </div>
      )}
      <div className="analytics-tools analytics-filter-bar">
        <label className="analytics-filter-search">
          Search users
          <input
            type="search"
            placeholder="Name, username, or ID…"
            value={query.q}
            maxLength={100}
            onChange={(e) => change({ q: e.target.value })}
          />
        </label>
        <label>
          Filter
          <select
            value={query.filter}
            onChange={(e) => change({ filter: e.target.value })}
          >
            {Object.entries({
              all: "All users",
              active7d: "Active in 7d",
              dormant30d: "Dormant for 30d",
              admin: "Admins",
              ...(accounts ? { disabled: "Disabled" } : {}),
            }).map(([v, s]) => (
              <option key={v} value={v}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          Sort by
          <select
            value={query.sort}
            onChange={(e) => change({ sort: e.target.value as UserSortKey })}
          >
            {sortOptions.map(([v, s]) => (
              <option key={v} value={v}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="analytics-btn analytics-order-toggle"
          onClick={() =>
            change({ order: query.order === "asc" ? "desc" : "asc" })
          }
        >
          {query.order === "asc" ? "Ascending" : "Descending"}
        </button>
      </div>
      {message && (
        <p className="analytics-feedback analytics-feedback--ok" role="status">
          {message}
        </p>
      )}
      {error && (
        <p
          className="analytics-feedback analytics-feedback--error"
          role="alert"
        >
          {error}
        </p>
      )}
      {listState.error && (
        <p
          className="analytics-feedback analytics-feedback--error"
          role="alert"
        >
          {listState.error}
        </p>
      )}
      {listState.data === null ? (
        listState.loading ? (
          <p role="status">Loading…</p>
        ) : null
      ) : (
        <>
          <p className="analytics-table-meta">
            {showFailedEmpty
              ? "Unable to load matching users"
              : `${listState.data.total} matching users${listState.loading ? " · Updating…" : ""}`}
          </p>
          <div className="analytics-scroll" aria-busy={listState.loading}>
            <table>
              <thead>
                <tr>
                  <SortableHeader
                    label="User"
                    columnKey="name"
                    activeSort={query.sort}
                    order={query.order}
                    onSort={toggleSort}
                  />
                  <SortableHeader
                    label="Role"
                    columnKey="role"
                    activeSort={query.sort}
                    order={query.order}
                    onSort={toggleSort}
                  />
                  {accounts && (
                    <SortableHeader
                      label="Status"
                      columnKey="status"
                      activeSort={query.sort}
                      order={query.order}
                      onSort={toggleSort}
                    />
                  )}
                  <SortableHeader
                    label="First seen"
                    columnKey="firstSeen"
                    activeSort={query.sort}
                    order={query.order}
                    onSort={toggleSort}
                  />
                  <SortableHeader
                    label="Last active"
                    columnKey="lastActive"
                    activeSort={query.sort}
                    order={query.order}
                    onSort={toggleSort}
                  />
                  <SortableHeader
                    label="Projects"
                    columnKey="projects"
                    activeSort={query.sort}
                    order={query.order}
                    onSort={toggleSort}
                    align="right"
                  />
                  <SortableHeader
                    label="Components"
                    columnKey="components"
                    activeSort={query.sort}
                    order={query.order}
                    onSort={toggleSort}
                    align="right"
                  />
                  <SortableHeader
                    label="Active days"
                    columnKey="activeDays"
                    activeSort={query.sort}
                    order={query.order}
                    onSort={toggleSort}
                    align="right"
                  />
                  <SortableHeader
                    label="Actions"
                    columnKey="actions"
                    activeSort={query.sort}
                    order={query.order}
                    onSort={toggleSort}
                    align="right"
                  />
                  {(accounts || canManageCanvasAdmins) && (
                    <th scope="col">Manage</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {showFailedEmpty ? (
                  <tr>
                    <td
                      colSpan={
                        8 +
                        (accounts ? 1 : 0) +
                        (accounts || canManageCanvasAdmins ? 1 : 0)
                      }
                      className="analytics-empty-cell"
                    >
                      Unable to load users for this query.
                    </td>
                  </tr>
                ) : listState.data.users.length === 0 ? (
                  <tr>
                    <td
                      colSpan={
                        8 +
                        (accounts ? 1 : 0) +
                        (accounts || canManageCanvasAdmins ? 1 : 0)
                      }
                      className="analytics-empty-cell"
                    >
                      No matching users found.
                    </td>
                  </tr>
                ) : (
                  listState.data.users.map((u) => (
                    <tr key={u.id}>
                      <th scope="row">
                        <button
                          type="button"
                          className="analytics-user-link"
                          onClick={() => setDetail(u.id)}
                        >
                          {u.displayName}
                        </button>
                        {u.username && u.username !== u.displayName && (
                          <small>{u.username}</small>
                        )}
                      </th>
                      <td>
                        <span
                          className={`analytics-badge analytics-role-badge--${roleBadgeVariant(u, accounts)}`}
                        >
                          {roleLabel(u, accounts)}
                        </span>
                      </td>
                      {accounts && (
                        <td>
                          <span
                            className={`analytics-badge analytics-status-badge--${statusBadgeVariant(u)}`}
                          >
                            {statusLabel(u)}
                          </span>
                        </td>
                      )}
                      <td>{time(u.firstSeenAt)}</td>
                      <td>{time(u.lastActiveAt)}</td>
                      <td className="analytics-col-num">{u.projectCount}</td>
                      <td className="analytics-col-num">{u.componentCount}</td>
                      <td className="analytics-col-num">
                        {u.activeDaysInWindow}
                      </td>
                      <td className="analytics-col-num">{u.actionsInWindow}</td>
                      {accounts && (
                        <td>
                          <Management
                            user={u}
                            own={currentUserId === u.id}
                            busy={busy}
                            stale={rowsStale}
                            run={run}
                            onPassword={(password) =>
                              onTemporaryPassword({
                                name: u.username ?? u.displayName,
                                password,
                              })
                            }
                            onDelete={() => {
                              if (detail === u.id) setDetail(null);
                            }}
                          />
                        </td>
                      )}
                      {!accounts && canManageCanvasAdmins && (
                        <td>
                          {currentUserId === u.id ? (
                            <span className="analytics-pill analytics-pill-muted">
                              Current account
                            </span>
                          ) : u.notebookAdmin ? (
                            <span className="analytics-pill analytics-pill-locked">
                              <LockIcon />
                              <span>Notebook admin (immutable)</span>
                            </span>
                          ) : (
                            <CanvasAdminControl
                              user={u}
                              busy={busy}
                              stale={rowsStale}
                              run={run}
                            />
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <TablePagination
            total={listState.data.total}
            page={currentPage}
            pageSize={query.limit}
            pageSizeOptions={USERS_PAGE_SIZE_OPTIONS}
            summaryText={showFailedEmpty ? "Unable to load users" : undefined}
            onPageChange={(nextPage) =>
              setQuery((prev) => ({
                ...prev,
                offset: (nextPage - 1) * prev.limit,
              }))
            }
            onPageSizeChange={(nextLimit) =>
              setQuery((prev) => ({
                ...prev,
                limit: nextLimit,
                offset: 0,
              }))
            }
            label="users"
          />
        </>
      )}
      {detail && (
        <UserDetail
          id={detail}
          accounts={accounts}
          days={days}
          revision={revision}
          close={() => setDetail(null)}
        />
      )}
    </section>
  );
}
