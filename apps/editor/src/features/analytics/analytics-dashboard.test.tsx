// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import AnalyticsDashboard from "./analytics-dashboard";
import { isAnalyticsPath } from "./analytics-route";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
const overview = {
  users: {
    total: 11,
    activeAccounts: 10,
    disabledAccounts: 1,
    admins: 2,
    newToday: 1,
    new7d: 4,
    new30d: 8,
    newInWindow: 8,
    prevNewInWindow: 5,
  },
  engagement: {
    dau: 2,
    wau: 6,
    mau: 8,
    stickiness: 0.25,
    activeSessions: 3,
    activeLastHour: 2,
  },
  assets: {
    totalProjects: 4,
    totalComponents: 1,
    avgProjectsPerUser: 0.36,
    actionsInWindow: 13,
    savesInWindow: 4,
  },
  retention: {
    d1Rate: 0.5,
    d1Eligible: 4,
    d1Retained: 2,
    d7Rate: null,
    d7Eligible: 0,
    d7Retained: 0,
  },
  funnel: { totalUsers: 11, openedEditor: 6, savedProject: 4, activeLast7d: 2 },
};
const action = {
  action: "mode.auto",
  category: "editor",
  okCount: 2,
  failedCount: 1,
  totalCount: 3,
  uniqueUsers: 2,
};
const extraActions = Array.from({ length: 11 }, (_, i) => ({
  action: `feature.op${String(i + 1).padStart(2, "0")}`,
  category: i % 2 === 0 ? "export" : "netlist",
  okCount: 10 + i,
  failedCount: i % 3,
  totalCount: 10 + i + (i % 3),
  uniqueUsers: i + 1,
}));
const sampleCohorts = Array.from({ length: 12 }, (_, i) => {
  const day = String(1 + i).padStart(2, "0");
  return {
    weekStart: `2026-01-${day}`,
    size: 5 + i,
    d1: { eligible: 5, retained: i % 5, rate: (i % 5) / 5 },
    d3: { eligible: 5, retained: 2, rate: 0.4 },
    d7: { eligible: 0, retained: 0, rate: null },
    d14: { eligible: 0, retained: 0, rate: null },
    d30: { eligible: 0, retained: 0, rate: null },
  };
});

async function mount(
  mode: "accounts" | "notebook" = "accounts",
  isAdmin = true,
  canManageCanvasAdmins = false,
) {
  const member = {
    id: "member/id",
    username: "b12345678",
    displayName: "Member",
    role: "user",
    notebookAdmin: false,
    canvasAdmin: false,
    disabled: false,
    mustChangePassword: false,
    firstSeenAt: null,
    lastActiveAt: null,
    projectCount: 3,
    componentCount: 1,
    activeDaysInWindow: 1,
    actionsInWindow: 3,
  };
  const self = {
    ...member,
    id: "self",
    username: "a12345678",
    displayName: "My account",
    role: "admin",
    notebookAdmin: mode === "notebook" && canManageCanvasAdmins,
    canvasAdmin: mode === "notebook" && !canManageCanvasAdmins,
  };
  const peerNotebookAdmin = {
    ...member,
    id: "nb-admin-2",
    username: null,
    displayName: "Peer NB Admin",
    role: "admin",
    notebookAdmin: true,
    canvasAdmin: false,
  };
  const calls: { url: URL; method: string; body: unknown }[] = [];
  let deleted = false;
  const fetchLike = vi.fn(async (path: string, init: RequestInit) => {
    const url = new URL(path, location.origin);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });
    const prefix = "/api/admin/";
    const endpoint = url.pathname.slice(prefix.length);
    expect(url.pathname.startsWith(prefix)).toBe(true);
    let data: unknown;
    switch (endpoint) {
      case "analytics/overview":
        data = overview;
        break;
      case "analytics/trends":
        data = {
          series: [
            {
              day: "2026-01-01",
              newUsers: 1,
              dau: 2,
              totalActions: 4,
              netlistOps: 1,
              exports: 1,
              projectSaves: 1,
            },
          ],
        };
        break;
      case "analytics/retention":
        data = { cohorts: sampleCohorts, excludedUnknownFirstSeen: 1 };
        break;
      case "analytics/features":
        data = {
          features: [action, ...extraActions],
          modePreference: {
            autoUsers: 2,
            autoCount: 3,
            drawUsers: 0,
            drawCount: 0,
          },
        };
        break;
      case "analytics/users":
        data = {
          users: deleted
            ? [self]
            : mode === "notebook" && canManageCanvasAdmins
              ? [self, peerNotebookAdmin, member]
              : [self, member],
          total: 51,
        };
        break;
      case "analytics/users/member%2Fid":
        data = {
          user: member,
          daily: [{ day: "2026-01-01", okCount: 2, failedCount: 1 }],
          actions: [action],
        };
        break;
      case "canvas-admins":
        data = {
          user: {
            id: "u-new-canvas-admin",
            username: (body as { username: string }).username,
            displayName: "New Canvas Admin",
            role: "admin",
            notebookAdmin: false,
            canvasAdmin: true,
          },
        };
        break;
      case "canvas-admins/member%2Fid":
        member.canvasAdmin = Boolean(
          (body as { canvasAdmin?: boolean }).canvasAdmin,
        );
        member.role = member.canvasAdmin ? "admin" : "user";
        data = { user: member };
        break;
      case "users/member%2Fid":
        if (method === "DELETE") {
          deleted = true;
          data = { deleted: member.id };
        } else {
          Object.assign(member, body);
          data = { user: member };
        }
        break;
      case "users/member%2Fid/reset-password":
        member.mustChangePassword = true;
        data = { temporaryPassword: "abcdefghijklmnop" };
        break;
      default:
        throw Error("Unexpected URL " + url);
    }
    return Response.json(data);
  });
  vi.stubGlobal("fetch", fetchLike);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <AnalyticsDashboard
        mode={mode}
        username={self.username}
        currentUserId="self"
        isAdmin={isAdmin}
        canManageCanvasAdmins={canManageCanvasAdmins}
      />,
    ),
  );
  const button = (name: string, scope: ParentNode = host) =>
    [...scope.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === name,
    )!;
  const click = async (name: string, scope?: ParentNode) =>
    act(async () => button(name, scope).click());
  const set = async (
    control: HTMLInputElement | HTMLSelectElement,
    value: string,
  ) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(control),
        "value",
      )!.set!.call(control, value);
      control.dispatchEvent(
        new Event(control instanceof HTMLSelectElement ? "change" : "input", {
          bubbles: true,
        }),
      );
    });
  };
  return { host, calls, button, click, set, member, fetchLike };
}

it("matches only the deployment analytics route", () => {
  expect(
    [
      "/canvas/analytics",
      "/canvas/analytics/",
      "/analytics",
      "/canvas/analytics/users",
    ].map((p) => isAnalyticsPath(p, "/canvas/")),
  ).toEqual([true, true, false, false]);
});

it("styles Back to Editor consistently and supports sorting and pagination across Overview and Features tables", async () => {
  const { host, click, set, calls } = await mount();
  const backLink = host.querySelector<HTMLAnchorElement>(
    "a.analytics-btn.analytics-btn-back",
  );
  expect(backLink).not.toBeNull();
  expect(backLink!.textContent).toContain("Back to Editor");

  for (const label of [
    "Total users",
    "10 active · 1 disabled",
    "New users",
    "2 DAU",
    "3 active sessions",
    "D1 50%",
    "4 projects",
    "Growth and activity",
    "Daily operations",
    "Conversion funnel",
    "Weekly retention cohorts",
    "Showing 1–10 of 12 cohorts",
  ])
    expect(host.textContent).toContain(label);

  // Overview cohorts table supports column sorting and pagination.
  const cohortRows = () =>
    [...host.querySelectorAll("tbody tr th")].map((th) => th.textContent);
  expect(cohortRows()).toHaveLength(10);
  expect(cohortRows()[0]).toBe("2026-01-12");
  await click("Week (UTC)");
  expect(cohortRows()[0]).toBe("2026-01-01");
  await click("Next");
  expect(host.textContent).toContain("Showing 11–12 of 12 cohorts");
  expect(cohortRows()).toEqual(["2026-01-11", "2026-01-12"]);

  await set(host.querySelector("select")!, "7");
  expect(
    calls.some(
      (c) => c.url.search === "?days=7" && c.url.pathname.endsWith("trends"),
    ),
  ).toBe(true);

  // Features table supports column sorting and pagination.
  await click("Features");
  expect(host.textContent).toContain("Auto · 2 users · 3 actions");
  expect(host.textContent).toContain("Showing 1–10 of 12 actions");
  const actionRows = () =>
    [...host.querySelectorAll("tbody tr th")].map((th) => th.textContent);
  expect(actionRows()[0]).toBe("feature.op11");
  await click("Action");
  expect(actionRows()[0]).toBe("feature.op01");
  await click("Next");
  expect(host.textContent).toContain("Showing 11–12 of 12 actions");
  expect(actionRows()).toContain("mode.auto");
});

it("queries users via filters, clickable column headers, page size, and opens user detail", async () => {
  const { host, click, button, set, calls } = await mount();
  await click("Users");
  const filterSelect = host.querySelector<HTMLSelectElement>(
    ".analytics-filter-bar select",
  )!;
  const sortSelect = host.querySelectorAll<HTMLSelectElement>(
    ".analytics-filter-bar select",
  )[1]!;
  await set(host.querySelector('input[type="search"]')!, "mem");
  await set(filterSelect, "admin");
  await set(sortSelect, "name");
  await click("Descending");
  await click("Next");
  expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toMatchObject({
    q: "mem",
    filter: "admin",
    sort: "name",
    order: "asc",
    offset: "50",
    limit: "50",
  });
  await click("Previous");
  expect(calls.at(-1)!.url.searchParams.get("offset")).toBe("0");

  // Click column headers to sort by new server-backed columns and preserve focus.
  const componentsBtn = button("Components");
  componentsBtn.focus();
  await click("Components");
  expect(document.activeElement).toBe(componentsBtn);
  expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toMatchObject({
    sort: "components",
    order: "desc",
    offset: "0",
  });
  await click("Components");
  expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toMatchObject({
    sort: "components",
    order: "asc",
  });
  await click("Role");
  expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toMatchObject({
    sort: "role",
    order: "desc",
  });

  // Change rows per page and jump directly to page 2.
  const pageSizeSelect = host.querySelector<HTMLSelectElement>(
    'select[aria-label="Rows per page for users"]',
  )!;
  await set(pageSizeSelect, "20");
  expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toMatchObject({
    limit: "20",
    offset: "0",
  });
  await click("2");
  expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toMatchObject({
    limit: "20",
    offset: "20",
  });

  await click("Member");
  expect(host.querySelector("aside")?.textContent).toContain(
    "Daily user activity",
  );
  expect(host.querySelector("aside")?.textContent).toContain("mode.auto");
  await click("Close");
  expect(host.querySelector("aside")).toBeNull();
});

it("protects the current account and confirms privileged/destructive mutations inline", async () => {
  const { host, calls, click, button, set, member } = await mount();
  await click("Users");
  const own = button("My account").closest("tr")!;
  expect(own.textContent).toContain("Current account");
  expect(button("Disable", own).matches(":disabled")).toBe(true);
  const row = () => button("Member").closest("tr")!;

  // Granting admin runs immediately; revoking admin asks inline confirmation.
  await click("Grant admin", row());
  await click("Revoke admin", row());
  expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
  await click("Confirm revoke", row());

  // Disabling asks inline confirmation; enabling runs immediately.
  await click("Disable", row());
  expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(2);
  await click("Confirm disable", row());
  await click("Enable", row());

  expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
    { role: "admin" },
    { role: "user" },
    { disabled: true },
    { disabled: false },
  ]);

  await click("Reset password", row());
  expect(calls.some((c) => c.method === "POST")).toBe(false);
  await click("Confirm reset", row());
  expect(host.textContent).toContain("abcdefghijklmnop");
  await click("Overview");
  expect(host.textContent).toContain("abcdefghijklmnop");
  await click("Users");
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await click("Copy");
  expect(writeText).toHaveBeenCalledWith("abcdefghijklmnop");
  await click("Dismiss");
  expect(host.textContent).not.toContain("abcdefghijklmnop");

  await click("Delete account", row());
  const input = row().querySelector("input")!;
  await set(input, member.username.toUpperCase());
  expect(button("Confirm delete").disabled).toBe(true);
  await set(input, member.username);
  await click("Confirm delete", row());
  expect(calls.find((c) => c.method === "DELETE")?.body).toEqual({
    username: member.username,
  });
  expect(button("Member")).toBeUndefined();
  expect(
    calls.filter((c) => c.url.pathname.endsWith("/overview")),
  ).toHaveLength(7);
});

it("uses notebook activity and inherited roles without account controls", async () => {
  const { host, click } = await mount("notebook");
  expect(host.textContent).toContain("Notebook");
  expect(host.textContent).toContain("2 in the last hour");
  expect(host.textContent).not.toContain("3 active sessions");
  await click("Users");
  expect(host.textContent).toContain("managed by silicon-notebook");
  expect(host.textContent).toContain("Canvas Admin");
  expect(host.querySelector("fieldset")).toBeNull();
  expect(host.querySelector('option[value="disabled"]')).toBeNull();
});

it("lets Notebook admins grant and confirm-revoke Canvas-only admins while keeping Notebook admins immutable", async () => {
  const { host, calls, click, button, set } = await mount(
    "notebook",
    true,
    true,
  );
  await click("Users");
  const peerRow = button("Peer NB Admin").closest("tr")!;
  expect(peerRow.textContent).toContain("Notebook Admin");
  expect(peerRow.textContent).toContain("Notebook admin (immutable)");
  expect(peerRow.querySelector("fieldset")).toBeNull();

  const memberRow = () => button("Member").closest("tr")!;
  await click("Grant Canvas admin", memberRow());
  expect(memberRow().textContent).toContain("Canvas Admin");
  await click("Revoke Canvas admin", memberRow());
  // Revoking waits for inline confirmation.
  expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
  await click("Confirm revoke", memberRow());
  expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
    { canvasAdmin: true },
    { canvasAdmin: false },
  ]);

  const usernameInput = host.querySelector<HTMLInputElement>(
    'input[placeholder="Silicon Notebook username"]',
  )!;
  await set(usernameInput, "alice");
  await click("Add Canvas admin");
  expect(
    calls.find(
      (c) => c.method === "POST" && c.url.pathname.endsWith("/canvas-admins"),
    )?.body,
  ).toEqual({ username: "alice" });
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "Granted Canvas admin to alice",
  );
});

it("denies non-admin access with styled Back to Editor button and zero analytics requests", async () => {
  const { host, calls } = await mount("notebook", false);
  expect(host.textContent).toContain("Administrator access required");
  expect(
    host.querySelector("a.analytics-btn.analytics-btn-back"),
  ).not.toBeNull();
  expect(calls).toEqual([]);
});

it("shows a refused mutation inline and keeps the account available", async () => {
  const { host, click, button, fetchLike } = await mount();
  await click("Users");
  fetchLike.mockResolvedValueOnce(
    Response.json({ error: "forbidden" }, { status: 403 }),
  );
  await click("Disable", button("Member").closest("tr")!);
  await click("Confirm disable", button("Member").closest("tr")!);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "forbidden",
  );
  expect(
    button("Disable", button("Member").closest("tr")!).matches(":disabled"),
  ).toBe(false);
});

it("hides stale rows and management buttons when a follow-up Users query fails", async () => {
  const { host, click, button, fetchLike } = await mount();
  await click("Users");
  expect(button("Member")).toBeDefined();
  fetchLike.mockResolvedValueOnce(
    Response.json({ error: "db-timeout" }, { status: 500 }),
  );
  await click("Next");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "db-timeout",
  );
  expect(button("Member")).toBeUndefined();
  expect(host.querySelector("fieldset")).toBeNull();
  expect(host.textContent).toContain("Unable to load users for this query.");
  expect(host.querySelector('button[data-sort-column="name"]')).not.toBeNull();
  expect(button("Previous")).toBeDefined();
});
