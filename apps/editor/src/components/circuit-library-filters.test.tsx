// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CircuitLibraryFilterSidebar } from "./circuit-library-filters";
import { CircuitLibraryPagination } from "./circuit-library-pagination";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it("uses deduplicated group counts and keeps zero-count selections removable", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const change = vi.fn();
  try {
    await act(() =>
      root.render(
        <CircuitLibraryFilterSidebar
          query={{ tags: ["buffer", "custom"] }}
          metadata={{
            tags: [
              { tag: "ota", group: "Amplifiers", count: 2 },
              { tag: "cascode", group: "Amplifiers", count: 2 },
            ],
            tagGroups: [{ group: "Amplifiers", count: 3 }],
          }}
          onChange={change}
        />,
      ),
    );
    expect(host.textContent).toContain("Amplifiers (3)");
    expect(host.textContent).not.toContain("Conversion");
    const check = host.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    await act(() => check.click());
    expect(change).toHaveBeenCalledWith({
      tagGroups: ["Amplifiers"],
      tags: ["buffer", "custom"],
    });
    await act(() =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "custom (0)")!
        .click(),
    );
    expect(change).toHaveBeenLastCalledWith({ tags: ["buffer"] });
    // Keep a zero-match selected author visible and removable in the dropdown.
    await act(() =>
      root.render(
        <CircuitLibraryFilterSidebar
          query={{ author: "alice" }}
          metadata={{
            authors: [{ authorId: "alice", authorName: "Alice", count: 2 }],
          }}
          onChange={change}
        />,
      ),
    );
    await act(() =>
      root.render(
        <CircuitLibraryFilterSidebar
          query={{ author: "alice" }}
          metadata={{
            authors: [{ authorId: "bob", authorName: "Bob", count: 1 }],
          }}
          onChange={change}
        />,
      ),
    );
    const authorSelect = host.querySelector<HTMLSelectElement>(
      'select[aria-label="作者"]',
    )!;
    expect(authorSelect.value).toBe("alice");
    expect(authorSelect.selectedOptions[0]?.textContent).toBe("Alice (0)");
    await act(() => {
      authorSelect.value = "";
      authorSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(change).toHaveBeenLastCalledWith({ author: "" });
    await act(() =>
      root.render(
        <CircuitLibraryPagination
          query={{ page: 50, pageSize: 12 }}
          metadata={{ totalPages: 100, total: 1199 }}
          onChange={change}
        />,
      ),
    );
    expect(host.textContent).toContain("第 50 / 100 页 · 共 1199 条");
    expect(host.textContent?.match(/…/gu)).toHaveLength(2);
    await act(() =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "下一页")!
        .click(),
    );
    expect(change).toHaveBeenLastCalledWith({ page: 51 });
    // Single-page results with non-default pageSize keep the selector visible.
    await act(() =>
      root.render(
        <CircuitLibraryPagination
          query={{ page: 1, pageSize: 48 }}
          metadata={{ totalPages: 1, total: 30, hasMore: false }}
          onChange={change}
        />,
      ),
    );
    expect(
      host.querySelector<HTMLSelectElement>('select[aria-label="每页条数"]')
        ?.value,
    ).toBe("48");
    expect(
      [...host.querySelectorAll("button")].find(
        (b) => b.textContent === "下一页",
      ),
    ).toBeUndefined();
  } finally {
    await act(() => root.unmount());
  }
});
