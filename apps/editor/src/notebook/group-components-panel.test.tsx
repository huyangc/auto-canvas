// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupComponentsPanel } from "./group-components-panel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe("pending review controls", () => {
  async function mount(notebook: boolean, isAdmin = true) {
    const host = document.createElement("div");
    root = createRoot(host);
    const scope = { id: "g1", name: "Group", isAdmin };
    const path = notebook
      ? "/notebook/notebooks/n1/components"
      : "/notebook/groups/g1/components";
    let pending = ["A", "B", "C"];
    const posts: { url: string; body: unknown }[] = [];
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
          const body = JSON.parse(String(init?.body));
          posts.push({ url, body });
          pending = pending.filter((id) => !body.ids.includes(id));
          return Response.json({
            components: [{ id: "A" }],
            reviewedCount: 1,
            skippedIds: notebook ? [] : ["B"],
          });
        }
        if (url.endsWith("/review")) {
          posts.push({ url, body: JSON.parse(String(init?.body)) });
          return Response.json({ component: {} });
        }
        if (url.includes(path + "?status=")) {
          const names = url.endsWith("pending") ? pending : ["Other"];
          return Response.json({
            group: scope,
            notebook: scope,
            pendingCount: pending.length,
            components: names.map((id) => ({
              id,
              name: id,
              updatedAt: "2026-11-01",
              status: url.endsWith("pending") ? "pending" : "approved",
            })),
          });
        }
        return new Response(null, { status: 404 });
      },
    );
    await act(async () =>
      root!.render(
        <GroupComponentsPanel
          notebookId={notebook ? "n1" : null}
          onInsertComponent={vi.fn()}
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
      const all = checkbox("全选待审核器件");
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
          ? "已批量审核通过 1 个器件并入库。"
          : "已批量审核通过 1 个器件并入库，另有 1 个已被处理或已撤回。",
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
});
