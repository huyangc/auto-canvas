import type { CircuitLibraryOrder } from "@icm/project-protocol";

export interface CircuitLibraryQueryParams {
  q?: string;
  parts?: string[];
  tags?: string[];
  tagGroups?: string[];
  netlistable?: boolean | undefined;
  favorite?: boolean;
  author?: string;
  order?: CircuitLibraryOrder;
  page?: number;
  pageSize?: number;
  cursor?: string;
}

export interface CircuitLibraryFilterCounts {
  componentRanges: Record<string, number>;
  netlistable: number;
  withoutNetlist: number;
  favorites?: number;
}

export interface CircuitLibraryTagGroupCount {
  group: string;
  count: number;
}

export interface CircuitLibraryTagCount extends CircuitLibraryTagGroupCount {
  tag: string;
}

export interface CircuitLibraryAuthorCount {
  authorId: string;
  authorName: string;
  count: number;
}

export interface CircuitLibraryPageMetadata {
  total?: number;
  totalCount?: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
  search?: string;
  filterCounts?: CircuitLibraryFilterCounts;
  tags?: CircuitLibraryTagCount[];
  tagGroups?: CircuitLibraryTagGroupCount[];
  authors?: CircuitLibraryAuthorCount[];
}

export function librarySearchParams(params: CircuitLibraryQueryParams) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || (key === "favorite" && !value)) continue;
    const encoded = Array.isArray(value)
      ? value.join(",")
      : typeof value === "boolean"
        ? String(Number(value))
        : String(value);
    if (encoded) search.set(key, encoded);
  }
  return search;
}
