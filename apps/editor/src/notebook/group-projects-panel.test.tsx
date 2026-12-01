// @vitest-environment jsdom
import { createEmptyProject } from "@icm/model";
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
          const pageSize = Number(
            parsed.searchParams.get("pageSize") ??
              parsed.searchParams.get("limit") ??
              24,
          );
          const page = Number(parsed.searchParams.get("page") ?? 1);
          const offset = parsed.searchParams.has("offset")
            ? Number(parsed.searchParams.get("offset"))
            : (page - 1) * pageSize;
          const allNames = statusParam === "pending" ? pending : ["Other"];
          const slice = allNames.slice(offset, offset + pageSize);
          return Response.json({
            group: scope,
            notebook: scope,
            pendingCount: pending.length,
            total: allNames.length,
            totalCount: allNames.length,
            totalPages: Math.max(1, Math.ceil(allNames.length / pageSize)),
            page,
            pageSize,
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
    expect(host.textContent).toContain("第 1 / 3 页 · 共 50 条");
    expect(host.textContent).toContain("全选本页");
    expect(host.textContent).toContain("待审核共 50 个");

    // Navigate to page 2 -> fetches page=2&pageSize=24.
    await click(button("下一页"));
    expect(listUrls.at(-1)).toContain("status=pending");
    expect(listUrls.at(-1)).toContain("page=2");
    expect(listUrls.at(-1)).toContain("pageSize=24");
    expect(host.textContent).toContain("第 2 / 3 页 · 共 50 条");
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

describe("circuit library search and filtering", () => {
  it.each(["notebook", "private", "public"] as const)(
    "paginates global matches, resets facets and refreshes edited tags in the %s scope",
    async (scope) => {
      const base =
        scope === "notebook"
          ? "/api/notebook/notebooks/n/projects"
          : `/api/notebook/groups/grp-${scope}/projects`;
      const pages: Record<string, string>[] = [];
      let savedTags = ["buffer"];
      const writes: { method: string; tags: string[] }[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (input, init) => {
          const url = new URL(String(input), "http://localhost");
          if (url.pathname === "/api/notebook/groups")
            return Response.json({
              groups: GROUPS.map((g) => ({ ...g, isAdmin: true })),
            });
          const params = Object.fromEntries(url.searchParams);
          const project = {
            id: "matching",
            name: params.page === "2" ? "Second result" : "First result",
            authorName: "Ada",
            status: "approved",
            updatedAt: "2026-11-20",
            revision: 1,
            schemaVersion: 1,
            tags: savedTags,
            componentCount: 8,
            netlistable: true,
          };
          if (init?.method === "PATCH" || init?.method === "POST") {
            expect(url.pathname).toBe(
              init.method === "PATCH" ? base + "/matching/tags" : base,
            );
            savedTags = JSON.parse(String(init.body)).tags;
            writes.push({ method: init.method, tags: savedTags });
            return Response.json({ project: { ...project, tags: savedTags } });
          }
          if (!url.pathname.endsWith("/projects"))
            return new Response("", { status: 404 });
          expect(url.pathname).toBe(base);
          pages.push(params);
          return Response.json({
            ...(scope === "notebook"
              ? { notebook: { id: "n", name: "Library", isAdmin: true } }
              : {
                  group: GROUPS.find(
                    (g) => g.isPublic === (scope === "public"),
                  ),
                }),
            projects: [project],
            total: 30,
            totalAll: 79,
            limit: 100,
            totalPages: 2,
            authors: [{ authorName: "Ada", authorId: "a", count: 30 }],
            filterCounts: {
              componentRanges: { "6-10": 30 },
              netlistable: 30,
              withoutNetlist: 0,
            },
            tags: [{ tag: "buffer", count: 30, group: "Buffers" }],
            tagGroups: [{ group: "Buffers", count: 30 }],
          });
        }),
      );
      const host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      await act(async () =>
        root!.render(
          <GroupProjectsPanel
            {...(scope === "notebook"
              ? { notebookId: "n" }
              : { groupVisibility: scope })}
            currentProject={createEmptyProject("p", "Upload")}
            onOpenGroupProject={vi.fn()}
          />,
        ),
      );

      async function type(label: string, value: string) {
        const input = host.querySelector<HTMLInputElement>(
          `input[aria-label="${label}"]`,
        )!;
        await act(() => {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )!.set!.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await act(() => {
          input.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
        });
      }
      async function click(text: string) {
        const button = [...host.querySelectorAll("button")].find(
          (b) => b.textContent?.trim() === text,
        );
        expect(button, text).toBeDefined();
        await act(async () => button!.click());
      }
      async function select(label: string, value: string) {
        const field = host.querySelector<HTMLSelectElement>(
          `select[aria-label="${label}"]`,
        )!;
        await act(async () => {
          field.value = value;
          field.dispatchEvent(new Event("change", { bubbles: true }));
        });
      }
      await click("下一页");
      await type("搜索电路", "keyword");

      expect(pages.at(-1)).toMatchObject({ q: "keyword", page: "1" });
      await click("下一页");
      await click("6–10 (30)");
      expect(pages.at(-1)).toMatchObject({ parts: "6-10", page: "1" });
      await click("下一页");
      await click("可导出网表 (30)");
      expect(pages.at(-1)).toMatchObject({ netlistable: "1", page: "1" });
      await click("下一页");
      await click("buffer (30)");
      expect(pages.at(-1)).toMatchObject({ tags: "buffer", page: "1" });
      await click("下一页");
      await select("作者", "a");
      expect(pages.at(-1)).toMatchObject({ author: "a", page: "1" });

      await click("下一页");
      await select("排序", "fewest");
      expect(pages.at(-1)).toMatchObject({ order: "fewest", page: "1" });
      await click("下一页");
      const activePage = pages.at(-1);
      expect(activePage).toMatchObject({
        page: "2",
        pageSize: "24",
        order: "fewest",
        tags: "buffer",
        netlistable: "1",
        parts: "6-10",
        q: "keyword",
      });
      expect(host.textContent).toContain("Second result");
      expect(activePage?.author).toBe("a");
      await click("编辑标签");
      await type("添加标签", " OTA ");
      await click("保存标签");

      expect(writes).toEqual([{ method: "PATCH", tags: ["buffer", "ota"] }]);
      expect(pages.at(-1)).toEqual(activePage);
      expect(host.querySelector(".library-badges")?.textContent).toContain(
        "ota",
      );

      await click(
        {
          notebook: "上传当前电路到本笔记本",
          private: "上传当前电路到本群组",
          public: "上传当前电路到公共电路库",
        }[scope],
      );
      await type("添加标签", "bias");
      await click("确认发布");
      expect(writes.at(-1)).toEqual({ method: "POST", tags: ["bias"] });
    },
  );

  it("debounces typing and ignores an older result after clearing the query", async () => {
    vi.useFakeTimers();
    let finishSearch: ((response: Response) => void) | undefined;
    const searches: string[] = [];
    const response = (name: string) =>
      jsonResponse({
        notebook: { id: "n", name: "Library", isAdmin: false },
        projects: [
          { id: "p", name, status: "approved", updatedAt: "2026-11-01" },
        ],
        total: 1,
      });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), "http://localhost");
        if (!url.pathname.endsWith("/projects"))
          return new Response(null, { status: 404 });
        const search = url.searchParams.get("q") ?? "";
        searches.push(search);
        if (search)
          return new Promise<Response>((resolve) => {
            finishSearch = resolve;
          });
        return response("All circuits");
      }),
    );
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    try {
      await act(async () =>
        root!.render(
          <GroupProjectsPanel notebookId="n" onOpenGroupProject={vi.fn()} />,
        ),
      );
      const input = host.querySelector<HTMLInputElement>(
        'input[aria-label="搜索电路"]',
      )!;
      await act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(input, "mirror");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(() => vi.advanceTimersByTimeAsync(179));
      expect(searches).toEqual([""]);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(searches).toEqual(["", "mirror"]);
      await act(async () =>
        host
          .querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')!
          .click(),
      );
      await act(async () => finishSearch!(response("Outdated result")));
      expect(host.textContent).toContain("All circuits");
      expect(host.textContent).not.toContain("Outdated result");
    } finally {
      vi.useRealTimers();
    }
  });
});
