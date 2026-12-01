import {
  librarySearchParams,
  type CircuitLibraryPageMetadata,
  type CircuitLibraryQueryParams,
} from "../components/circuit-library-query";
import { apiUrl } from "../lib/app-url";
import {
  parseSharedComponentEntry,
  type SharedComponent,
} from "@icm/component-library";
import type { SymbolDefinition } from "@icm/symbols";

export type { CircuitLibraryPageMetadata };

export interface NotebookGroupInfo {
  id: string;
  name: string;
  kind: string;
  description: string;
  ownerId: string;
  myRole: string;
  isPublic?: boolean;
  isAdmin: boolean;
  memberCount: number;
  approvedProjectCount: number;
  approvedComponentCount: number;
  pendingProjectCount?: number;
  pendingComponentCount?: number;
}

export interface NotebookSpaceInfo {
  id: string;
  name: string;
  access: string;
  isAdmin: boolean;
}

export type GroupItemStatus = "pending" | "approved" | "rejected";
export type GroupListFilter = "approved" | "pending" | "mine";

export interface GroupProjectSummary {
  componentCount?: number;
  netlistable?: boolean;
  tags?: string[];
  previewRevision?: string;
  id: string;
  groupId?: string;
  notebookId?: string;
  authorId: string;
  authorName: string;
  sourceProjectId: string | null;
  name: string;
  description: string;
  status: GroupItemStatus;
  schemaVersion: number;
  reviewerId: string | null;
  reviewerName: string | null;
  reviewNote: string;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}

export interface GroupProjectDetail extends GroupProjectSummary {
  projectText: string;
}

export interface GroupComponentSummary {
  id: string;
  groupId?: string;
  notebookId?: string;
  authorId: string;
  authorName: string;
  sourceComponentId: string | null;
  name: string;
  description: string;
  status: GroupItemStatus;
  capability: string;
  pinCount: number;
  parameterCount: number;
  symbol: SymbolDefinition | null;
  reviewerId: string | null;
  reviewerName: string | null;
  reviewNote: string;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}

export interface GroupListPagination {
  limit?: number;
  offset?: number;
}

export class GroupLibraryRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code || `Request failed (${status})`);
    this.name = "GroupLibraryRequestError";
    this.status = status;
    this.code = code;
  }
}

export function formatBatchReviewError(
  err: unknown,
  fallback = "批量审核失败",
): string {
  if (err instanceof GroupLibraryRequestError && err.status === 404) {
    if (err.code === "Not found") {
      return "批量审核接口未找到（404 Not found）：后端服务可能尚未重新构建或重启，请重新构建并重启画布服务后重试。";
    }
    if (err.code === "not-found") {
      return "目标电路库不存在或当前账号无访问权限（not-found），请刷新群组列表后重试。";
    }
  }
  return err instanceof Error ? err.message : fallback;
}

function listQuery(
  status: GroupListFilter,
  pagination?: GroupListPagination,
): string {
  const params = new URLSearchParams({ status });
  if (pagination?.limit !== undefined)
    params.set("limit", String(pagination.limit));
  if (pagination?.offset !== undefined)
    params.set("offset", String(pagination.offset));
  return params.toString();
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
  fetchLike: typeof fetch = fetch,
): Promise<T> {
  const response = await fetchLike(apiUrl(path), {
    cache: "no-store",
    ...init,
  });
  const payload = (await response.json().catch(() => null)) as
    (T & { error?: string }) | null;
  if (!response.ok) {
    const code =
      payload && typeof payload.error === "string" ? payload.error : "";
    throw new GroupLibraryRequestError(response.status, code);
  }
  if (!payload) throw new Error("Invalid server response");
  return payload;
}

export function groupProjectPreviewUrl(
  groupId: string,
  projectId: string,
  previewRevision?: string,
): string {
  return apiUrl(
    `notebook/groups/${encodeURIComponent(groupId)}/projects/${encodeURIComponent(projectId)}/preview.svg${previewRevision ? `?v=${encodeURIComponent(previewRevision)}` : ""}`,
  );
}

export function notebookProjectPreviewUrl(
  notebookId: string,
  projectId: string,
  previewRevision?: string,
): string {
  return apiUrl(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/projects/${encodeURIComponent(projectId)}/preview.svg${previewRevision ? `?v=${encodeURIComponent(previewRevision)}` : ""}`,
  );
}

export async function listNotebookGroups(
  fetchLike: typeof fetch = fetch,
): Promise<NotebookGroupInfo[]> {
  const data = await requestJson<{ groups: NotebookGroupInfo[] }>(
    "notebook/groups",
    {},
    fetchLike,
  );
  return data.groups;
}

export async function listGroupProjects(
  groupId: string,
  status?: GroupListFilter,
  params?: CircuitLibraryQueryParams,
  fetchLike?: typeof fetch,
): Promise<
  CircuitLibraryPageMetadata & {
    group: NotebookGroupInfo;
    projects: GroupProjectSummary[];
    pendingCount?: number;
  }
>;
export async function listGroupProjects(
  groupId: string,
  status: GroupListFilter,
  fetchLike: typeof fetch,
  pagination?: GroupListPagination,
): Promise<
  CircuitLibraryPageMetadata & {
    group: NotebookGroupInfo;
    projects: GroupProjectSummary[];
    pendingCount?: number;
  }
>;
export async function listGroupProjects(
  groupId: string,
  status: GroupListFilter = "approved",
  paramsOrFetch: CircuitLibraryQueryParams | typeof fetch = {},
  fetchOrPagination: typeof fetch | GroupListPagination = fetch,
): Promise<
  CircuitLibraryPageMetadata & {
    group: NotebookGroupInfo;
    projects: GroupProjectSummary[];
    pendingCount?: number;
  }
> {
  const isLegacyFetch = typeof paramsOrFetch === "function";
  const fetchLike = isLegacyFetch
    ? paramsOrFetch
    : typeof fetchOrPagination === "function"
      ? fetchOrPagination
      : fetch;
  const query = isLegacyFetch
    ? listQuery(
        status,
        typeof fetchOrPagination === "function" ? undefined : fetchOrPagination,
      )
    : (() => {
        const search = new URLSearchParams({ status });
        for (const [key, value] of librarySearchParams(paramsOrFetch))
          search.set(key, value);
        return search.toString();
      })();
  return requestJson(
    `notebook/groups/${encodeURIComponent(groupId)}/projects?${query}`,
    {},
    fetchLike,
  );
}

export async function openGroupProject(
  groupId: string,
  projectId: string,
  fetchLike: typeof fetch = fetch,
): Promise<GroupProjectDetail> {
  const data = await requestJson<{ project: GroupProjectDetail }>(
    `notebook/groups/${encodeURIComponent(groupId)}/projects/${encodeURIComponent(projectId)}`,
    {},
    fetchLike,
  );
  return data.project;
}

export async function submitGroupProject(
  groupId: string,
  input: {
    name?: string;
    description?: string;
    tags?: string[];
    projectText?: string;
    sourceProjectId?: string;
  },
  fetchLike: typeof fetch = fetch,
): Promise<GroupProjectSummary> {
  const data = await requestJson<{ project: GroupProjectSummary }>(
    `notebook/groups/${encodeURIComponent(groupId)}/projects`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
    fetchLike,
  );
  return data.project;
}

export async function reviewGroupProject(
  groupId: string,
  projectId: string,
  decision: "approve" | "reject",
  note = "",
  fetchLike: typeof fetch = fetch,
): Promise<GroupProjectSummary> {
  const data = await requestJson<{ project: GroupProjectSummary }>(
    `notebook/groups/${encodeURIComponent(groupId)}/projects/${encodeURIComponent(projectId)}/review`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision, note }),
    },
    fetchLike,
  );
  return data.project;
}

export async function deleteGroupProject(
  groupId: string,
  projectId: string,
  fetchLike: typeof fetch = fetch,
): Promise<void> {
  await requestJson(
    `notebook/groups/${encodeURIComponent(groupId)}/projects/${encodeURIComponent(projectId)}`,
    { method: "DELETE" },
    fetchLike,
  );
}

export async function listGroupComponents(
  groupId: string,
  status: GroupListFilter = "approved",
  fetchLike: typeof fetch = fetch,
  pagination?: GroupListPagination,
): Promise<{
  group: NotebookGroupInfo;
  components: GroupComponentSummary[];
  pendingCount?: number;
  totalCount?: number;
  hasMore?: boolean;
}> {
  return requestJson(
    `notebook/groups/${encodeURIComponent(groupId)}/components?${listQuery(status, pagination)}`,
    {},
    fetchLike,
  );
}

export async function readGroupComponent(
  groupId: string,
  componentId: string,
  fetchLike: typeof fetch = fetch,
): Promise<{ component: GroupComponentSummary; entry: SharedComponent }> {
  const data = await requestJson<{
    component: GroupComponentSummary;
    entry: unknown;
  }>(
    `notebook/groups/${encodeURIComponent(groupId)}/components/${encodeURIComponent(componentId)}`,
    {},
    fetchLike,
  );
  return {
    component: data.component,
    entry: parseSharedComponentEntry(data.entry),
  };
}

export async function submitGroupComponent(
  groupId: string,
  input: {
    sourceComponentId?: string;
    definition?: unknown;
    circuit?: unknown;
    description?: string;
  },
  fetchLike: typeof fetch = fetch,
): Promise<GroupComponentSummary> {
  const data = await requestJson<{ component: GroupComponentSummary }>(
    `notebook/groups/${encodeURIComponent(groupId)}/components`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
    fetchLike,
  );
  return data.component;
}

export async function reviewGroupComponent(
  groupId: string,
  componentId: string,
  decision: "approve" | "reject",
  note = "",
  fetchLike: typeof fetch = fetch,
): Promise<GroupComponentSummary> {
  const data = await requestJson<{ component: GroupComponentSummary }>(
    `notebook/groups/${encodeURIComponent(groupId)}/components/${encodeURIComponent(componentId)}/review`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision, note }),
    },
    fetchLike,
  );
  return data.component;
}

export async function deleteGroupComponent(
  groupId: string,
  componentId: string,
  fetchLike: typeof fetch = fetch,
): Promise<void> {
  await requestJson(
    `notebook/groups/${encodeURIComponent(groupId)}/components/${encodeURIComponent(componentId)}`,
    { method: "DELETE" },
    fetchLike,
  );
}

// --- Per-notebook circuit projects & components ---

export async function listNotebookProjects(
  notebookId: string,
  status?: GroupListFilter,
  params?: CircuitLibraryQueryParams,
  fetchLike?: typeof fetch,
): Promise<
  CircuitLibraryPageMetadata & {
    notebook: NotebookSpaceInfo;
    projects: GroupProjectSummary[];
    pendingCount?: number;
  }
>;
export async function listNotebookProjects(
  notebookId: string,
  status: GroupListFilter,
  fetchLike: typeof fetch,
  pagination?: GroupListPagination,
): Promise<
  CircuitLibraryPageMetadata & {
    notebook: NotebookSpaceInfo;
    projects: GroupProjectSummary[];
    pendingCount?: number;
  }
>;
export async function listNotebookProjects(
  notebookId: string,
  status: GroupListFilter = "approved",
  paramsOrFetch: CircuitLibraryQueryParams | typeof fetch = {},
  fetchOrPagination: typeof fetch | GroupListPagination = fetch,
): Promise<
  CircuitLibraryPageMetadata & {
    notebook: NotebookSpaceInfo;
    projects: GroupProjectSummary[];
    pendingCount?: number;
  }
> {
  const isLegacyFetch = typeof paramsOrFetch === "function";
  const fetchLike = isLegacyFetch
    ? paramsOrFetch
    : typeof fetchOrPagination === "function"
      ? fetchOrPagination
      : fetch;
  const query = isLegacyFetch
    ? listQuery(
        status,
        typeof fetchOrPagination === "function" ? undefined : fetchOrPagination,
      )
    : (() => {
        const search = new URLSearchParams({ status });
        for (const [key, value] of librarySearchParams(paramsOrFetch))
          search.set(key, value);
        return search.toString();
      })();
  return requestJson(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/projects?${query}`,
    {},
    fetchLike,
  );
}

export async function openNotebookProject(
  notebookId: string,
  projectId: string,
  fetchLike: typeof fetch = fetch,
): Promise<GroupProjectDetail> {
  const data = await requestJson<{ project: GroupProjectDetail }>(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/projects/${encodeURIComponent(projectId)}`,
    {},
    fetchLike,
  );
  return data.project;
}

export async function submitNotebookProject(
  notebookId: string,
  input: {
    name?: string;
    description?: string;
    tags?: string[];
    projectText?: string;
    sourceProjectId?: string;
  },
  fetchLike: typeof fetch = fetch,
): Promise<GroupProjectSummary> {
  const data = await requestJson<{ project: GroupProjectSummary }>(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/projects`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
    fetchLike,
  );
  return data.project;
}

export async function reviewNotebookProject(
  notebookId: string,
  projectId: string,
  decision: "approve" | "reject",
  note = "",
  fetchLike: typeof fetch = fetch,
): Promise<GroupProjectSummary> {
  const data = await requestJson<{ project: GroupProjectSummary }>(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/projects/${encodeURIComponent(projectId)}/review`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision, note }),
    },
    fetchLike,
  );
  return data.project;
}

export async function deleteNotebookProject(
  notebookId: string,
  projectId: string,
  fetchLike: typeof fetch = fetch,
): Promise<void> {
  await requestJson(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/projects/${encodeURIComponent(projectId)}`,
    { method: "DELETE" },
    fetchLike,
  );
}

export async function listNotebookComponents(
  notebookId: string,
  status: GroupListFilter = "approved",
  fetchLike: typeof fetch = fetch,
  pagination?: GroupListPagination,
): Promise<{
  notebook: NotebookSpaceInfo;
  components: GroupComponentSummary[];
  pendingCount?: number;
  totalCount?: number;
  hasMore?: boolean;
}> {
  return requestJson(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/components?${listQuery(status, pagination)}`,
    {},
    fetchLike,
  );
}

export async function readNotebookComponent(
  notebookId: string,
  componentId: string,
  fetchLike: typeof fetch = fetch,
): Promise<{ component: GroupComponentSummary; entry: SharedComponent }> {
  const data = await requestJson<{
    component: GroupComponentSummary;
    entry: unknown;
  }>(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/components/${encodeURIComponent(componentId)}`,
    {},
    fetchLike,
  );
  return {
    component: data.component,
    entry: parseSharedComponentEntry(data.entry),
  };
}

export async function submitNotebookComponent(
  notebookId: string,
  input: {
    sourceComponentId?: string;
    definition?: unknown;
    circuit?: unknown;
    description?: string;
  },
  fetchLike: typeof fetch = fetch,
): Promise<GroupComponentSummary> {
  const data = await requestJson<{ component: GroupComponentSummary }>(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/components`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
    fetchLike,
  );
  return data.component;
}

export async function reviewNotebookComponent(
  notebookId: string,
  componentId: string,
  decision: "approve" | "reject",
  note = "",
  fetchLike: typeof fetch = fetch,
): Promise<GroupComponentSummary> {
  const data = await requestJson<{ component: GroupComponentSummary }>(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/components/${encodeURIComponent(componentId)}/review`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision, note }),
    },
    fetchLike,
  );
  return data.component;
}

export async function deleteNotebookComponent(
  notebookId: string,
  componentId: string,
  fetchLike: typeof fetch = fetch,
): Promise<void> {
  await requestJson(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/components/${encodeURIComponent(componentId)}`,
    { method: "DELETE" },
    fetchLike,
  );
}

const BATCH_REVIEW_CHUNK_SIZE = 200;

function batchReviewer<Key extends string, Item>(
  scope: "groups" | "notebooks",
  key: Key,
) {
  return async (
    scopeId: string,
    ids: string[],
    decision: "approve" | "reject",
    note = "",
    fetchLike: typeof fetch = fetch,
  ) => {
    const path = `notebook/${scope}/${encodeURIComponent(scopeId)}/${key}/batch-review`;
    const ordered = [...new Set(ids.map((id) => id.trim()))];
    type Result = Record<Key, Item[]> & {
      reviewedCount: number;
      skippedIds: string[];
    };
    const requestChunk = (chunk: string[]) =>
      requestJson<Result>(
        path,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids: chunk, decision, note }),
        },
        fetchLike,
      );
    const result = await requestChunk(
      ordered.slice(0, BATCH_REVIEW_CHUNK_SIZE),
    );
    for (
      let offset = BATCH_REVIEW_CHUNK_SIZE;
      offset < ordered.length;
      offset += BATCH_REVIEW_CHUNK_SIZE
    ) {
      const next = await requestChunk(
        ordered.slice(offset, offset + BATCH_REVIEW_CHUNK_SIZE),
      );
      result[key].push(...next[key]);
      result.reviewedCount += next.reviewedCount;
      result.skippedIds.push(...next.skippedIds);
    }
    return result;
  };
}
export const batchReviewGroupProjects = batchReviewer<
  "projects",
  GroupProjectSummary
>("groups", "projects");
export const batchReviewGroupComponents = batchReviewer<
  "components",
  GroupComponentSummary
>("groups", "components");
export const batchReviewNotebookProjects = batchReviewer<
  "projects",
  GroupProjectSummary
>("notebooks", "projects");
export const batchReviewNotebookComponents = batchReviewer<
  "components",
  GroupComponentSummary
>("notebooks", "components");

function allPendingBatchReviewer(
  scope: "groups" | "notebooks",
  key: "projects" | "components",
) {
  return async (
    scopeId: string,
    decision: "approve" | "reject",
    note = "",
    fetchLike: typeof fetch = fetch,
  ): Promise<{ reviewedCount: number; skippedIds: string[] }> => {
    const path = `notebook/${scope}/${encodeURIComponent(scopeId)}/${key}/batch-review`;
    const data = await requestJson<{
      reviewedCount: number;
      skippedIds?: string[];
    }>(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ allPending: true, decision, note }),
      },
      fetchLike,
    );
    return {
      reviewedCount: data.reviewedCount,
      skippedIds: data.skippedIds ?? [],
    };
  };
}
export const batchReviewAllPendingGroupProjects = allPendingBatchReviewer(
  "groups",
  "projects",
);
export const batchReviewAllPendingGroupComponents = allPendingBatchReviewer(
  "groups",
  "components",
);
export const batchReviewAllPendingNotebookProjects = allPendingBatchReviewer(
  "notebooks",
  "projects",
);
export const batchReviewAllPendingNotebookComponents = allPendingBatchReviewer(
  "notebooks",
  "components",
);

export async function updateGroupProjectTags(
  groupId: string,
  projectId: string,
  tags: string[],
  fetchLike: typeof fetch = fetch,
) {
  await requestJson(
    `notebook/groups/${encodeURIComponent(groupId)}/projects/${encodeURIComponent(projectId)}/tags`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tags }),
    },
    fetchLike,
  );
}

export async function updateNotebookProjectTags(
  notebookId: string,
  projectId: string,
  tags: string[],
  fetchLike: typeof fetch = fetch,
) {
  await requestJson(
    `notebook/notebooks/${encodeURIComponent(notebookId)}/projects/${encodeURIComponent(projectId)}/tags`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tags }),
    },
    fetchLike,
  );
}
