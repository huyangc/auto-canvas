// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GroupProjectsPanel,
  resetBatchUploadStateForTests,
} from "./group-projects-panel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const GROUPS = [
  {
    id: "grp-private",
    name: "Analog Team",
    kind: "project",
    description: "",
    ownerId: "u-1",
    myRole: "member",
    isPublic: false,
    isAdmin: false,
    memberCount: 2,
    approvedProjectCount: 1,
    approvedComponentCount: 0,
  },
  {
    id: "grp-public",
    name: "公共电路库",
    kind: "domain",
    description: "全员可见",
    ownerId: "u-admin",
    myRole: "",
    isPublic: true,
    isAdmin: false,
    memberCount: 1,
    approvedProjectCount: 1,
    approvedComponentCount: 0,
  },
];

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  resetBatchUploadStateForTests();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function stubFetch() {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/notebook/groups?")) {
      return jsonResponse({ groups: GROUPS });
    }
    if (url.endsWith("/notebook/groups")) {
      return jsonResponse({ groups: GROUPS });
    }
    if (url.includes("/projects")) {
      return jsonResponse({ group: GROUPS[0], projects: [], pendingCount: 0 });
    }
    return jsonResponse({}, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("GroupProjectsPanel", () => {
  it("keeps explicit public scope open even when initialGroupId is a remembered private group", async () => {
    stubFetch();
    const mismatch = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    await act(async () =>
      root!.render(
        <GroupProjectsPanel
          groupVisibility="public"
          initialGroupId="grp-private"
          strictInitialGroup={false}
          onDeepLinkVisibilityMismatch={mismatch}
          onOpenGroupProject={vi.fn()}
        />,
      ),
    );

    expect(mismatch).not.toHaveBeenCalled();
    const select = host.querySelector<HTMLSelectElement>("select")!;
    expect(select.value).toBe("grp-public");
    expect(host.textContent).not.toContain("链接指定的群组不可访问");
  });

  it("leaves group unselected and shows an error when a deep-linked group is unavailable", async () => {
    stubFetch();
    const mismatch = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    await act(async () =>
      root!.render(
        <GroupProjectsPanel
          groupVisibility="private"
          initialGroupId="grp-deleted"
          strictInitialGroup={true}
          onDeepLinkVisibilityMismatch={mismatch}
          onOpenGroupProject={vi.fn()}
        />,
      ),
    );

    expect(mismatch).not.toHaveBeenCalled();
    const select = host.querySelector<HTMLSelectElement>("select")!;
    expect(select.value).toBe("");
    expect(host.textContent).toContain("链接指定的群组不可访问");
  });

  it("hands off a deep-linked public group to the public tab when mounted in private scope", async () => {
    stubFetch();
    const mismatch = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    await act(async () =>
      root!.render(
        <GroupProjectsPanel
          groupVisibility="private"
          initialGroupId="grp-public"
          strictInitialGroup={true}
          onDeepLinkVisibilityMismatch={mismatch}
          onOpenGroupProject={vi.fn()}
        />,
      ),
    );

    expect(mismatch).toHaveBeenCalledWith("public");
  });

  it("batch uploads multiple circuit files and reports successes and partial failures", async () => {
    const submitted: { name: string; projectText: string }[] = [];
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (
          url.endsWith("/notebook/groups") ||
          url.includes("/notebook/groups?")
        ) {
          return jsonResponse({
            groups: GROUPS.map((group) =>
              group.id === "grp-public" ? { ...group, isAdmin: true } : group,
            ),
          });
        }
        if (url.includes("/projects") && init?.method === "POST") {
          const payload = JSON.parse(String(init.body)) as {
            name: string;
            projectText: string;
          };
          submitted.push(payload);
          if (payload.name === "broken") {
            return jsonResponse({ error: "invalid-project" }, 400);
          }
          return jsonResponse(
            {
              project: {
                id: `gp-${submitted.length}`,
                groupId: "grp-public",
                name: payload.name,
                description: "",
                authorId: "u-admin",
                authorName: "Admin",
                status: "approved",
                reviewerId: "u-admin",
                reviewerName: "Admin",
                reviewNote: null,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            },
            201,
          );
        }
        if (url.includes("/projects")) {
          return jsonResponse({
            group: GROUPS[1],
            projects: [],
            pendingCount: 0,
          });
        }
        return jsonResponse({}, 404);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    await act(async () =>
      root!.render(
        <GroupProjectsPanel
          groupVisibility="public"
          onOpenGroupProject={vi.fn()}
        />,
      ),
    );

    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input).not.toBeNull();
    expect(input.multiple).toBe(true);

    const makeFile = (content: string, name: string) => {
      const file = new File([content], name, { type: "application/json" });
      Object.defineProperty(file, "text", {
        configurable: true,
        value: async () => content,
      });
      return file;
    };
    const fileA = makeFile(
      JSON.stringify({ name: "Bandgap Reference", schemaVersion: 1 }),
      "bg_v1.icproj.json",
    );
    const fileB = makeFile("not-json", "broken.icproj.json");
    const fileC = makeFile(
      JSON.stringify({ schemaVersion: 1 }),
      "LDO_Regulator.icproj.json",
    );

    await act(async () => {
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [fileA, fileB, fileC],
      });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(submitted.map((item) => item.name)).toEqual([
      "Bandgap Reference",
      "broken",
      "LDO_Regulator",
    ]);
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "成功 2 个（2 个已入库），失败 1 个",
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "broken.icproj.json",
    );

    // Unmounting and remounting (e.g., closing the dialog and reopening) keeps
    // the batch upload report visible until dismissed.
    await act(async () => root!.unmount());
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <GroupProjectsPanel
          groupVisibility="public"
          onOpenGroupProject={vi.fn()}
        />,
      ),
    );
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "成功 2 个（2 个已入库），失败 1 个",
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "broken.icproj.json",
    );
  });
});

describe("pending review controls", () => {
  async function mount(
    notebook: boolean,
    isAdmin = true,
    initialPending: string[] = ["A", "B", "C"],
    batchReviewOverride?: (
      body: Record<string, unknown>,
    ) => Response | Promise<Response>,
  ) {
    const host = document.createElement("div");
    root = createRoot(host);
    const scope = { id: "g1", name: "Group", isAdmin };
    const path = notebook
      ? "/notebook/notebooks/n1/projects"
      : "/notebook/groups/g1/projects";
    let pending = [...initialPending];
    const posts: { url: string; body: unknown }[] = [];
    const listUrls: string[] = [];
    let groupReads = 0;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/notebook/groups")) {
          groupReads++;
          return Response.json({ groups: [scope] });
        }
        if (url.endsWith(path + "/batch-review")) {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          posts.push({ url, body });
          if (batchReviewOverride) return batchReviewOverride(body);
          if (body.allPending === true) {
            const count = pending.length;
            pending = [];
            return Response.json({
              projects: [],
              reviewedCount: count,
              skippedIds: [],
            });
          }
          const ids = body.ids as string[];
          pending = pending.filter((id) => !ids.includes(id));
          return Response.json({
            projects: [{ id: "A" }],
            reviewedCount: 1,
            skippedIds: notebook ? [] : ["B"],
          });
        }
        if (url.endsWith("/review")) {
          posts.push({ url, body: JSON.parse(String(init?.body)) });
          pending = pending.filter((id) => !url.endsWith("/" + id + "/review"));
          return Response.json({ project: {} });
        }
        if (url.includes(path + "?status=")) {
          listUrls.push(url);
          const parsed = new URL(url, "http://canvas.test");
          const statusParam = parsed.searchParams.get("status");
          const limit = Number(parsed.searchParams.get("limit") ?? 24);
          const offset = Number(parsed.searchParams.get("offset") ?? 0);
          const allNames = statusParam === "pending" ? pending : ["Other"];
          const slice = allNames.slice(offset, offset + limit);
          return Response.json({
            group: scope,
            notebook: scope,
            pendingCount: pending.length,
            totalCount: allNames.length,
            hasMore: offset + slice.length < allNames.length,
            projects: slice.map((id) => ({
              id,
              name: id,
              updatedAt: "2026-11-01",
              status: statusParam === "pending" ? "pending" : "approved",
            })),
          });
        }
        return new Response(null, { status: 404 });
      },
    );
    await act(async () =>
      root!.render(
        <GroupProjectsPanel
          notebookId={notebook ? "n1" : null}
          onOpenGroupProject={vi.fn()}
        />,
      ),
    );
    const click = async (el: HTMLElement) => act(async () => el.click());
    const button = (name: string) =>
      Array.from(host.querySelectorAll("button")).find((el) =>
        el.textContent?.startsWith(name),
      )!;
    const checkbox = (label: string) =>
      host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
    return {
      host,
      click,
      button,
      checkbox,
      posts,
      listUrls,
      path,
      groupReads: () => groupReads,
    };
  }

  it.each([false, true])(
    "selects and approves pending items (notebook=%s)",
    async (notebook) => {
      const { host, click, button, checkbox, posts, path, groupReads } =
        await mount(notebook);
      expect(host.querySelector('input[type="checkbox"]')).toBeNull();
      await click(button("我的提交"));
      expect(host.querySelector(".group-lib-batch-bar")).toBeNull();
      await click(button("待审核"));
      const all = checkbox("全选待审核电路工程");
      expect(button("批量通过入库").disabled).toBe(true);
      await click(checkbox("选择 B"));
      expect(all.indeterminate).toBe(true);
      await click(all);
      expect(all.checked).toBe(true);
      expect(all.indeterminate).toBe(false);
      await click(all);
      expect(host.textContent).toContain("已选 0 / 3");
      if (!notebook) await click(checkbox("选择 B"));
      await click(checkbox("选择 A"));
      const note = checkbox("批量审核备注");
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(note, "  checked  ");
        note.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const before = groupReads();
      await click(button("批量通过入库"));
      expect(posts).toEqual([
        {
          url: expect.stringContaining(path + "/batch-review"),
          body: {
            ids: notebook ? ["A"] : ["A", "B"],
            decision: "approve",
            note: "checked",
          },
        },
      ]);
      expect(host.textContent).toContain(
        notebook
          ? "已批量审核通过 1 个电路工程并入库。"
          : "已批量审核通过 1 个电路工程并入库，另有 1 个已被处理或已撤回。",
      );
      expect(host.textContent).toContain(
        notebook ? "已选 0 / 2" : "已选 0 / 1",
      );
      expect(checkbox("批量审核备注").value).toBe("");
      expect(button("待审核").textContent).toContain(notebook ? "2" : "1");
      if (!notebook) expect(groupReads()).toBeGreaterThan(before);
    },
  );

  it("hides pending reviews from members", async () => {
    const { host, button } = await mount(false, false);
    expect(button("待审核")).toBeUndefined();
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  });
  it.each([
    ["通过入库", "approve"],
    ["驳回", "reject"],
  ])("keeps the individual %s action", async (label, decision) => {
    const { click, button, posts, path, checkbox, host } = await mount(false);
    await click(button("待审核"));
    await click(checkbox("全选待审核电路工程"));
    await click(button(label));
    expect(host.textContent).toContain("已选 2 / 2");
    expect(posts).toEqual([
      {
        url: expect.stringContaining(path + "/A/review"),
        body: { decision, note: "" },
      },
    ]);
  });

  it("paginates large pending queues and supports one-shot approve-all", async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `P${i + 1}`);
    const { host, click, button, checkbox, posts, listUrls, path } =
      await mount(false, true, fifty);
    await click(button("待审核"));

    // Only one page (24 cards) is mounted in the DOM, never all 50.
    expect(host.querySelectorAll("article.group-lib-card")).toHaveLength(24);
    expect(host.textContent).toContain("第 1 / 3 页（共 50 项）");
    expect(host.textContent).toContain("全选本页");
    expect(host.textContent).toContain("待审核共 50 个");

    // Navigate to page 2 -> fetches offset=24.
    await click(button("下一页"));
    expect(listUrls.at(-1)).toContain("status=pending&limit=24&offset=24");
    expect(host.textContent).toContain("第 2 / 3 页（共 50 项）");
    expect(host.querySelectorAll("article.group-lib-card")).toHaveLength(24);

    // Clicking "全部通过入库 (50)" requires inline confirmation before sending one allPending request.
    const note = checkbox("批量审核备注");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(note, "  batch ok  ");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("全部通过入库"));
    expect(posts).toHaveLength(0);
    expect(host.textContent).toContain(
      "确认将全部 50 个待审核电路工程一次性通过入库？",
    );

    const listReadsBefore = listUrls.length;
    await click(button("确认全部通过"));
    expect(posts).toEqual([
      {
        url: expect.stringContaining(path + "/batch-review"),
        body: {
          allPending: true,
          decision: "approve",
          note: "batch ok",
        },
      },
    ]);
    expect(host.textContent).toContain(
      "已一次性审核通过全部 50 个电路工程并入库。",
    );
    expect(host.querySelectorAll("article.group-lib-card")).toHaveLength(0);
    // Refreshing group counts after approval does not cause a duplicate list fetch.
    expect(listUrls.length - listReadsBefore).toBe(1);
  });

  it("shows actionable diagnostics when batch-review returns 404 Not found", async () => {
    const { host, click, button, checkbox } = await mount(
      false,
      true,
      ["A"],
      () => Response.json({ error: "Not found" }, { status: 404 }),
    );
    await click(button("待审核"));
    await click(checkbox("选择 A"));
    await click(button("批量通过入库"));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "404 Not found",
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "重启画布服务",
    );
  });
});
