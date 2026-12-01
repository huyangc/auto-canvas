import {
  librarySearchParams,
  type CircuitLibraryPageMetadata,
  type CircuitLibraryQueryParams,
} from "../../components/circuit-library-query";
import { apiUrl } from "../../lib/app-url";
import { ACCOUNT_CHANGED_EVENT } from "../../components/account";
import type { CircuitProject } from "@icm/model";
import {
  createIndependentProject,
  parseProject,
  serializeProject,
} from "@icm/project-protocol";
import {
  OFFLINE_FAILURE,
  requestFailureOf,
  UNREADABLE_REPLY,
} from "../../request-failure";

/** Private formal Project storage. One id owns one mutable current revision. */
export const CLOUD_PROJECT_LIMIT = 200;

export interface CloudProjectSummary {
  componentCount?: number;
  netlistable?: boolean;
  tags?: string[];
  previewRevision?: string;
  id: string;
  name: string;
  updatedAt: string;
  revision: number;
  schemaVersion: number;
  favorite?: boolean;
}

export interface CloudProjectBinding {
  id: string;
  revision: number;
}

export type CloudProjectSaveOutcome =
  | { status: "saved"; project: CloudProjectSummary }
  | { status: "signed-out" }
  | { status: "too-large" }
  | { status: "limit"; projects: readonly CloudProjectSummary[] }
  | { status: "conflict"; project: CloudProjectSummary }
  | { status: "not-found" }
  | { status: "rejected"; message: string }
  | { status: "unreachable"; message: string };

export type CloudProjectOpenOutcome =
  | {
      status: "opened";
      project: CloudProjectSummary & { projectText: string };
    }
  | { status: "signed-out" }
  | { status: "not-found" }
  | { status: "unreachable"; message: string };

export type CloudProjectListOutcome =
  | {
      status: "listed";
      projects: readonly CloudProjectSummary[];
      limit?: number;
    }
  | { status: "signed-out" }
  | { status: "unreachable"; message: string };

const ENDPOINT = apiUrl("projects");

/**
 * The shelf thumbnail for one Cloud Project. The revision names the bytes, so
 * a saved change shows immediately while an unchanged tile stays cached.
 */
export function cloudProjectPreviewUrl(
  projectId: string,
  revision: number,
): string {
  const id = encodeURIComponent(projectId);
  return `${ENDPOINT}/${id}/preview.svg?v=${revision}&render=formula-label-v5`;
}

function summaryOf(value: unknown): CloudProjectSummary | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" &&
    typeof record.name === "string" &&
    typeof record.updatedAt === "string" &&
    typeof record.revision === "number" &&
    typeof record.schemaVersion === "number"
    ? {
        id: record.id,
        name: record.name,
        updatedAt: record.updatedAt,
        revision: record.revision,
        schemaVersion: record.schemaVersion,
        ...(typeof record.componentCount === "number" && {
          componentCount: record.componentCount,
        }),
        ...(typeof record.netlistable === "boolean" && {
          netlistable: record.netlistable,
        }),
        ...(typeof record.previewRevision === "string" && {
          previewRevision: record.previewRevision,
        }),
        ...(Array.isArray(record.tags) && {
          tags: record.tags.filter(
            (tag): tag is string => typeof tag === "string",
          ),
        }),
        favorite: record.favorite === true,
      }
    : null;
}

export async function saveCloudProject(
  project: CircuitProject,
  binding: CloudProjectBinding | null,
  fetchLike: typeof fetch = fetch,
  serialize: (project: CircuitProject) => string = serializeProject,
): Promise<CloudProjectSaveOutcome> {
  cloudLists.delete(fetchLike);
  let response: Response;
  try {
    response = await fetchLike(
      binding ? `${ENDPOINT}/${encodeURIComponent(binding.id)}` : ENDPOINT,
      {
        method: binding ? "PUT" : "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          ...(binding ? { "if-match": `revision-${binding.revision}` } : {}),
        },
        body: JSON.stringify({
          name: project.name,
          projectText: serialize(project),
        }),
      },
    );
  } catch (error) {
    return {
      status: "unreachable",
      message: error instanceof Error ? error.message : "Network error",
    };
  }
  cloudLists.delete(fetchLike);
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
    project?: unknown;
    projects?: unknown[];
  } | null;
  const returnedProject = summaryOf(payload?.project);
  if (response.ok && returnedProject) {
    return { status: "saved", project: returnedProject };
  }
  if (response.status === 401) return { status: "signed-out" };
  if (response.status === 413) return { status: "too-large" };
  if (response.status === 404) {
    return binding
      ? { status: "not-found" }
      : {
          status: "unreachable",
          message: "Cloud Project service is unavailable (404)",
        };
  }
  if (response.status === 409 && payload?.error === "revision-conflict") {
    return returnedProject
      ? { status: "conflict", project: returnedProject }
      : { status: "rejected", message: "Cloud revision conflict" };
  }
  if (response.status === 409 && payload?.error === "project-limit") {
    return {
      status: "limit",
      projects: (payload.projects ?? [])
        .map(summaryOf)
        .filter((item): item is CloudProjectSummary => item !== null),
    };
  }
  return {
    status: "rejected",
    message: `Cloud Project save was refused (${response.status})`,
  };
}

// Share only concurrent reads. Later callers always consult server authority.
const cloudLists = new WeakMap<
  typeof fetch,
  Promise<CloudProjectListOutcome>
>();
if (typeof window !== "undefined")
  window.addEventListener(ACCOUNT_CHANGED_EVENT, () =>
    cloudLists.delete(fetch),
  );
export function listCloudProjects(
  fetchLike: typeof fetch = fetch,
): Promise<CloudProjectListOutcome> {
  const pending = cloudLists.get(fetchLike);
  if (pending) return pending;
  const request = queryCloudProjects({}, fetchLike)
    .then((result): CloudProjectListOutcome =>
      result.status === "listed"
        ? { status: "listed", projects: result.projects, limit: result.limit }
        : result,
    )
    .finally(() => {
      if (cloudLists.get(fetchLike) === request) cloudLists.delete(fetchLike);
    });
  cloudLists.set(fetchLike, request);
  return request;
}

export async function queryCloudProjects(
  params: CircuitLibraryQueryParams,
  fetchLike: typeof fetch = fetch,
): Promise<
  | (CircuitLibraryPageMetadata & {
      status: "listed";
      serverFiltered: boolean;
      totalAll?: number;
      projects: CloudProjectSummary[];
      limit: number;
    })
  | Exclude<CloudProjectListOutcome, { status: "listed" }>
> {
  try {
    const query = librarySearchParams(params).toString();
    const response = await fetchLike(
      query ? `${ENDPOINT}?${query}` : ENDPOINT,
      {
        credentials: "same-origin",
      },
    );
    if (response.status === 401) return { status: "signed-out" };
    if (!response.ok) {
      return {
        status: "unreachable",
        message: `Cloud Project list is unavailable (${response.status})`,
      };
    }
    const payload = (await response.json().catch(() => null)) as
      | ({
          projects?: unknown[];
          limit?: unknown;
          totalAll?: number;
        } & CircuitLibraryPageMetadata)
      | null;
    return {
      ...payload,
      serverFiltered: typeof payload?.total === "number",
      status: "listed",
      limit:
        typeof payload?.limit === "number" &&
        Number.isInteger(payload.limit) &&
        payload.limit > 0
          ? payload.limit
          : CLOUD_PROJECT_LIMIT,
      projects: (payload?.projects ?? [])
        .map(summaryOf)
        .filter((item): item is CloudProjectSummary => item !== null),
    };
  } catch (error) {
    return {
      status: "unreachable",
      message: error instanceof Error ? error.message : "Network error",
    };
  }
}

export async function openCloudProject(
  projectId: string,
  fetchLike: typeof fetch = fetch,
): Promise<CloudProjectOpenOutcome> {
  let response: Response;
  try {
    response = await fetchLike(`${ENDPOINT}/${encodeURIComponent(projectId)}`, {
      credentials: "same-origin",
    });
  } catch {
    return { status: "unreachable", message: OFFLINE_FAILURE.message };
  }
  if (response.status === 401) return { status: "signed-out" };
  // Only a 404 says the Project is gone; a caller forgets it on "not-found",
  // so a passing limit or server error must not read as one.
  if (response.status === 404) return { status: "not-found" };
  if (!response.ok)
    return {
      status: "unreachable",
      message: (await requestFailureOf(response)).message,
    };
  const payload = (await response.json().catch(() => null)) as {
    project?: unknown;
  } | null;
  const summary = summaryOf(payload?.project);
  const projectText =
    typeof payload?.project === "object" && payload.project !== null
      ? (payload.project as Record<string, unknown>).projectText
      : null;
  if (!summary || typeof projectText !== "string") {
    return { status: "unreachable", message: UNREADABLE_REPLY.message };
  }
  return { status: "opened", project: { ...summary, projectText } };
}

export async function deleteCloudProject(
  projectId: string,
  fetchLike: typeof fetch = fetch,
): Promise<
  | { status: "deleted"; projects: readonly CloudProjectSummary[] }
  | { status: "failed"; message: string }
> {
  cloudLists.delete(fetchLike);
  try {
    const response = await fetchLike(
      `${ENDPOINT}/${encodeURIComponent(projectId)}`,
      { method: "DELETE", credentials: "same-origin" },
    );
    cloudLists.delete(fetchLike);
    const payload = (await response.json().catch(() => null)) as {
      projects?: unknown[];
    } | null;
    if (!response.ok) {
      return {
        status: "failed",
        message: `Delete failed (${response.status})`,
      };
    }
    return {
      status: "deleted",
      projects: (payload?.projects ?? [])
        .map(summaryOf)
        .filter((item): item is CloudProjectSummary => item !== null),
    };
  } catch (error) {
    return {
      status: "failed",
      message: error instanceof Error ? error.message : "Network error",
    };
  }
}

/** Card actions load current content and use the same revision-checked Save API. */
export async function editShelfProject(
  id: string,
  action: { kind: "rename"; name: string } | { kind: "duplicate" },
  fetchLike: typeof fetch = fetch,
): Promise<CloudProjectSaveOutcome> {
  const loaded = await openCloudProject(id, fetchLike);
  if (loaded.status !== "opened") return loaded;
  try {
    const project = parseProject(loaded.project.projectText);
    if (action.kind === "duplicate") {
      return saveCloudProject(
        createIndependentProject(
          project,
          crypto.randomUUID(),
          `${loaded.project.name.slice(0, 113)} (copy)`,
        ),
        null,
        fetchLike,
      );
    }
    const name = action.name.trim();
    if (!name || name.length > 120)
      return {
        status: "rejected",
        message: "Use a name between 1 and 120 characters",
      };
    project.name = name;
    return saveCloudProject(project, loaded.project, fetchLike);
  } catch (error) {
    return {
      status: "rejected",
      message:
        error instanceof Error ? error.message : "Could not read this Project",
    };
  }
}

export async function setShelfFavorite(
  id: string,
  favorite: boolean,
  fetchLike: typeof fetch = fetch,
): Promise<CloudProjectSummary> {
  return patchShelfMetadata(id, { favorite }, fetchLike);
}

export function setShelfTags(
  id: string,
  tags: string[],
  fetchLike: typeof fetch = fetch,
) {
  return patchShelfMetadata(id, { tags }, fetchLike);
}

async function patchShelfMetadata(
  id: string,
  patch: { favorite: boolean } | { tags: string[] },
  fetchLike: typeof fetch,
) {
  cloudLists.delete(fetchLike);
  const response = await fetchLike(`${ENDPOINT}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!response.ok)
    throw new Error(
      `Could not update ${"tags" in patch ? "tags" : "favorite"} (${response.status})`,
    );
  cloudLists.delete(fetchLike);
  const payload = (await response.json()) as { project?: unknown };
  const project = summaryOf(payload.project);
  if (!project) throw new Error("Invalid Shelf response");
  return project;
}
