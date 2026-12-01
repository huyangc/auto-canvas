import { describe, expect, it, vi } from "vitest";
import { builtInSymbols } from "@icm/symbols";
import {
  batchReviewAllPendingGroupComponents,
  batchReviewAllPendingGroupProjects,
  batchReviewAllPendingNotebookComponents,
  batchReviewAllPendingNotebookProjects,
  batchReviewGroupComponents,
  batchReviewGroupProjects,
  batchReviewNotebookComponents,
  batchReviewNotebookProjects,
  deleteGroupComponent,
  deleteGroupProject,
  formatBatchReviewError,
  GroupLibraryRequestError,
  groupProjectPreviewUrl,
  listNotebookProjects,
  updateNotebookProjectTags,
  updateGroupProjectTags,
  notebookProjectPreviewUrl,
  listGroupComponents,
  listGroupProjects,
  listNotebookGroups,
  openGroupProject,
  readGroupComponent,
  reviewGroupComponent,
  reviewGroupProject,
  submitGroupComponent,
  submitGroupProject,
} from "./group-libraries-client";

function mockFetch(payload: unknown, status = 200) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      }),
  ) as unknown as typeof fetch;
}

describe("group-libraries-client", () => {
  it("lists notebook groups and group projects with status filters", async () => {
    const groupsFetch = mockFetch({
      groups: [
        {
          id: "grp-1",
          name: "Analog Team",
          kind: "project",
          description: "",
          ownerId: "u1",
          myRole: "admin",
          isAdmin: true,
          memberCount: 3,
          approvedProjectCount: 2,
          approvedComponentCount: 1,
          pendingProjectCount: 1,
          pendingComponentCount: 0,
        },
      ],
    });
    const groups = await listNotebookGroups(groupsFetch);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.name).toBe("Analog Team");
    expect(groupProjectPreviewUrl("grp-1", "p1")).toContain(
      "notebook/groups/grp-1/projects/p1/preview.svg",
    );

    const projFetch = mockFetch({
      group: groups[0],
      projects: [],
      pendingCount: 1,
    });
    const listed = await listGroupProjects("grp-1", "pending", projFetch);
    expect(listed.pendingCount).toBe(1);
    expect(
      (projFetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0],
    ).toContain("status=pending");
  });

  it("submits, opens, reviews, and deletes group projects", async () => {
    const sample = {
      id: "gp1",
      groupId: "grp-1",
      authorId: "u2",
      authorName: "Alice",
      sourceProjectId: null,
      name: "OpAmp",
      description: "Two-stage",
      status: "pending",
      schemaVersion: 1,
      reviewerId: null,
      reviewerName: null,
      reviewNote: "",
      createdAt: "2026-11-26T00:00:00Z",
      updatedAt: "2026-11-26T00:00:00Z",
      reviewedAt: null,
    };
    const submitted = await submitGroupProject(
      "grp-1",
      { name: "OpAmp", projectText: "{}" },
      mockFetch({ project: sample }, 201),
    );
    expect(submitted.status).toBe("pending");

    const opened = await openGroupProject(
      "grp-1",
      "gp1",
      mockFetch({ project: { ...sample, projectText: '{"ok":true}' } }),
    );
    expect(opened.projectText).toBe('{"ok":true}');

    const approved = await reviewGroupProject(
      "grp-1",
      "gp1",
      "approve",
      "Looks good",
      mockFetch({
        project: { ...sample, status: "approved", reviewNote: "Looks good" },
      }),
    );
    expect(approved.status).toBe("approved");

    await expect(
      deleteGroupProject("grp-1", "gp1", mockFetch({ deleted: "gp1" })),
    ).resolves.toBeUndefined();
  });

  it("lists, reads, submits, reviews, and deletes group components", async () => {
    const resistor = structuredClone(
      builtInSymbols.find((item) => item.id === "resistor")!,
    );
    const comp = {
      id: "gc1",
      groupId: "grp-1",
      authorId: "u2",
      authorName: "Alice",
      sourceComponentId: "comp-1",
      name: "PolyR",
      description: "",
      status: "approved",
      capability: "symbol-only",
      pinCount: 2,
      parameterCount: 0,
      symbol: resistor,
      reviewerId: "u1",
      reviewerName: "Admin",
      reviewNote: "",
      createdAt: "2026-11-26T00:00:00Z",
      updatedAt: "2026-11-26T00:00:00Z",
      reviewedAt: "2026-11-26T00:01:00Z",
    };

    const listed = await listGroupComponents(
      "grp-1",
      "approved",
      mockFetch({ group: { id: "grp-1" }, components: [comp] }),
    );
    expect(listed.components).toHaveLength(1);

    const read = await readGroupComponent(
      "grp-1",
      "gc1",
      mockFetch({
        component: comp,
        entry: {
          id: "grp-gc1",
          revision: 1,
          authorId: "u2",
          author: "Alice",
          status: "shared",
          createdAt: comp.createdAt,
          updatedAt: comp.updatedAt,
          definition: { symbol: resistor },
        },
      }),
    );
    expect(read.entry.id).toBe("grp-gc1");

    const submitted = await submitGroupComponent(
      "grp-1",
      { sourceComponentId: "comp-1" },
      mockFetch({ component: { ...comp, status: "pending" } }, 201),
    );
    expect(submitted.status).toBe("pending");

    const reviewed = await reviewGroupComponent(
      "grp-1",
      "gc1",
      "reject",
      "Fix pin name",
      mockFetch({
        component: { ...comp, status: "rejected", reviewNote: "Fix pin name" },
      }),
    );
    expect(reviewed.status).toBe("rejected");

    await expect(
      deleteGroupComponent("grp-1", "gc1", mockFetch({ deleted: "gc1" })),
    ).resolves.toBeUndefined();
  });
});

describe("batch review requests", () => {
  it.each([
    ["groups", "projects", batchReviewGroupProjects],
    ["groups", "components", batchReviewGroupComponents],
    ["notebooks", "projects", batchReviewNotebookProjects],
    ["notebooks", "components", batchReviewNotebookComponents],
  ] as const)(
    "aggregates ordered chunks for %s/%s",
    async (scope, resource, review) => {
      const ids = Array.from({ length: 202 }, (_, i) => String(i));
      const requests: string[][] = [];
      const fetchLike: typeof fetch = async (input, init) => {
        expect(String(input)).toContain(
          `/notebook/${scope}/scope%201/${resource}/batch-review`,
        );
        expect(init?.method).toBe("POST");
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({ decision: "reject", note: "reason" });
        const chunk: string[] = body.ids;
        requests.push(chunk);
        return Response.json({
          [resource]: chunk.slice(1).map((id) => ({ id })),
          skippedIds: chunk.slice(0, 1),
          reviewedCount: chunk.length - 1,
        });
      };
      const result = await review(
        "scope 1",
        [...ids, " 0 "],
        "reject",
        "reason",
        fetchLike,
      );
      expect(requests).toEqual([ids.slice(0, 200), ids.slice(200)]);
      expect(result).toEqual({
        [resource]: ids
          .filter((id) => id !== "0" && id !== "200")
          .map((id) => ({ id })),
        skippedIds: ["0", "200"],
        reviewedCount: 200,
      });
    },
  );
  it("stops sending chunks after a failed request", async () => {
    const fetchLike = vi
      .fn()
      .mockResolvedValue(
        Response.json({ error: "forbidden" }, { status: 403 }),
      );
    await expect(
      batchReviewGroupProjects(
        "g",
        Array.from({ length: 401 }, (_, i) => String(i)),
        "approve",
        "",
        fetchLike,
      ),
    ).rejects.toThrow("forbidden");
    expect(fetchLike).toHaveBeenCalledTimes(1);
  });

  it("passes pagination query params when listing group projects", async () => {
    let seenUrl = "";
    const fetchLike: typeof fetch = async (input) => {
      seenUrl = String(input);
      return Response.json({
        group: { id: "grp-1", name: "Group", isAdmin: true },
        projects: [],
        pendingCount: 8000,
        totalCount: 8000,
        hasMore: true,
      });
    };
    const page = await listGroupProjects("grp-1", "pending", fetchLike, {
      limit: 24,
      offset: 48,
    });
    expect(seenUrl).toContain(
      "/notebook/groups/grp-1/projects?status=pending&limit=24&offset=48",
    );
    expect(page.totalCount).toBe(8000);
    expect(page.hasMore).toBe(true);
  });

  it.each([
    ["groups", "projects", batchReviewAllPendingGroupProjects],
    ["groups", "components", batchReviewAllPendingGroupComponents],
    ["notebooks", "projects", batchReviewAllPendingNotebookProjects],
    ["notebooks", "components", batchReviewAllPendingNotebookComponents],
  ] as const)(
    "sends allPending batch-review payload for %s/%s",
    async (scope, resource, reviewAll) => {
      const fetchLike: typeof fetch = async (input, init) => {
        expect(String(input)).toContain(
          `/notebook/${scope}/scope%201/${resource}/batch-review`,
        );
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({
          allPending: true,
          decision: "approve",
          note: "LGTM",
        });
        return Response.json({
          [resource]: [],
          reviewedCount: 8000,
          skippedIds: [],
        });
      };
      const result = await reviewAll("scope 1", "approve", "LGTM", fetchLike);
      expect(result).toEqual({ reviewedCount: 8000, skippedIds: [] });
    },
  );

  it("formats 404 Not found and not-found batch review errors clearly", () => {
    expect(
      formatBatchReviewError(new GroupLibraryRequestError(404, "Not found")),
    ).toContain("404 Not found");
    expect(
      formatBatchReviewError(new GroupLibraryRequestError(404, "not-found")),
    ).toContain("not-found");
    expect(
      formatBatchReviewError(new GroupLibraryRequestError(403, "forbidden")),
    ).toBe("forbidden");
  });
});

describe("circuit library query serialization", () => {
  it.each([
    [
      "groups",
      listGroupProjects,
      groupProjectPreviewUrl,
      updateGroupProjectTags,
    ],
    [
      "notebooks",
      listNotebookProjects,
      notebookProjectPreviewUrl,
      updateNotebookProjectTags,
    ],
  ] as const)(
    "serializes a filtered %s page and tag changes",
    async (scope, list, preview, patch) => {
      const page = {
        projects: [],
        total: 30,
        totalPages: 2,
        page: 2,
        tags: [{ tag: "ota", count: 3, group: "Amplifiers" }],
      };
      const transport = vi.fn<typeof fetch>(async () => Response.json(page));
      expect(
        await list(
          "a/b",
          "approved",
          {
            q: "current mirror",
            parts: ["0-5", "6-10"],
            tags: ["ota", "buffer"],
            netlistable: false,
            author: "u1",
            order: "fewest",
            page: 2,
            pageSize: 24,
            cursor: "=/",
          },
          transport,
        ),
      ).toEqual(page);
      const url = new URL(
        String(transport.mock.calls[0]![0]),
        "http://localhost",
      );
      expect(url.pathname).toBe(`/api/notebook/${scope}/a%2Fb/projects`);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        status: "approved",
        q: "current mirror",
        parts: "0-5,6-10",
        tags: "ota,buffer",
        netlistable: "0",
        author: "u1",
        order: "fewest",
        page: "2",
        pageSize: "24",
        cursor: "=/",
      });
      expect(preview("a/b", "p", "v /")).toBe(
        url.pathname + "/p/preview.svg?v=v%20%2F",
      );
      await patch("a/b", "p", ["ota"], transport);
      expect(transport).toHaveBeenLastCalledWith(
        url.pathname + "/p/tags",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ tags: ["ota"] }),
        }),
      );
    },
  );
});
