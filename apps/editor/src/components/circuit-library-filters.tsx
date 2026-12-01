import { useEffect, useRef, useState } from "react";
import {
  CIRCUIT_LIBRARY_COMPONENT_RANGES,
  CIRCUIT_LIBRARY_TAG_GROUPS,
  CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP,
  circuitTagGroup,
  parseCircuitLibraryOrder,
} from "@icm/project-protocol";
import type {
  CircuitLibraryQueryParams,
  CircuitLibraryTagCount,
  CircuitLibraryTagGroupCount,
  CircuitLibraryAuthorCount,
  CircuitLibraryFilterCounts,
} from "./circuit-library-query";
import "./circuit-library-filters.css";

const defaults = { page: 1, pageSize: 24, order: "newest" } as const;
export function useCircuitLibraryQuery() {
  const [query, setQuery] = useState<CircuitLibraryQueryParams>(defaults);
  const [search, setSearch] = useState("");
  useEffect(() => {
    if (search.trim() === (query.q ?? "")) return;
    const timer = setTimeout(
      () => setQuery((current) => ({ ...current, q: search.trim(), page: 1 })),
      180,
    );
    return () => clearTimeout(timer);
  }, [search, query.q]);
  function change(patch: CircuitLibraryQueryParams) {
    setQuery((current) => ({
      ...current,
      q: search.trim(),
      ...patch,
      page: search.trim() !== (current.q ?? "") ? 1 : (patch.page ?? 1),
    }));
  }
  function clear() {
    setSearch("");
    setQuery((current) => ({ ...defaults, pageSize: current.pageSize ?? 24 }));
  }
  return { query, setQuery, search, setSearch, change, clear };
}
type Controls = {
  query: CircuitLibraryQueryParams;
  onChange: (patch: CircuitLibraryQueryParams) => void;
};
export function CircuitLibrarySortSelect({ query, onChange }: Controls) {
  return (
    <label>
      排序{" "}
      <select
        aria-label="排序"
        value={query.order ?? "newest"}
        onChange={(e) =>
          onChange({ order: parseCircuitLibraryOrder(e.target.value) })
        }
      >
        {Object.entries({
          newest: "最新更新",
          oldest: "最早更新",
          parts: "器件数从多到少",
          fewest: "器件数从少到多",
          name: "名称 A→Z",
          "name-desc": "名称 Z→A",
        }).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
function toggle(items: string[], value: string) {
  return items.includes(value)
    ? items.filter((x) => x !== value)
    : [...items, value];
}
type Facets = {
  filterCounts?: CircuitLibraryFilterCounts;
  tags?: CircuitLibraryTagCount[];
  tagGroups?: CircuitLibraryTagGroupCount[];
  authors?: CircuitLibraryAuthorCount[];
};
export function CircuitLibraryFilterSidebar({
  query,
  onChange,
  metadata,
}: Controls & { metadata: Facets }) {
  const { filterCounts, authors } = metadata;
  const authorNamesRef = useRef(new Map<string, string>());
  for (const author of authors ?? [])
    authorNamesRef.current.set(author.authorId, author.authorName);
  const selected = query.tags ?? [];
  const selectedGroups = query.tagGroups ?? [];
  const parts = query.parts ?? [];
  const tags = new Map(metadata.tags?.map((item) => [item.tag, item]));
  for (const tag of selected)
    if (!tags.has(tag))
      tags.set(tag, { tag, group: circuitTagGroup(tag), count: 0 });
  const missingAuthor =
    query.author && !authors?.some((a) => a.authorId === query.author)
      ? {
          authorId: query.author,
          authorName: authorNamesRef.current.get(query.author) ?? query.author,
        }
      : null;
  return (
    <aside className="library-sidebar">
      <details open={typeof window !== "undefined" && window.innerWidth > 760}>
        <summary>筛选</summary>
        <fieldset>
          <legend>器件数</legend>
          {CIRCUIT_LIBRARY_COMPONENT_RANGES.map((r) => (
            <button
              type="button"
              key={r.key}
              aria-pressed={parts.includes(r.key)}
              onClick={() => onChange({ parts: toggle(parts, r.key) })}
            >
              {r.label} ({filterCounts?.componentRanges[r.key] ?? 0})
            </button>
          ))}
          {parts.length > 0 && (
            <button type="button" onClick={() => onChange({ parts: [] })}>
              清空范围
            </button>
          )}
        </fieldset>
        <fieldset>
          <legend>网表</legend>
          {([undefined, true, false] as const).map((value, i) => (
            <button
              type="button"
              aria-pressed={query.netlistable === value}
              key={i}
              onClick={() => onChange({ netlistable: value })}
            >
              {["全部", "可导出网表", "无网表"][i]}
              {value !== undefined &&
                ` (${(value ? filterCounts?.netlistable : filterCounts?.withoutNetlist) ?? 0})`}
            </button>
          ))}
        </fieldset>
        {((authors?.length ?? 0) > 0 || query.author) && (
          <label>
            作者{" "}
            <select
              aria-label="作者"
              value={query.author ?? ""}
              onChange={(e) => onChange({ author: e.target.value })}
            >
              <option value="">全部</option>
              {missingAuthor && (
                <option value={missingAuthor.authorId}>
                  {missingAuthor.authorName} (0)
                </option>
              )}
              {authors?.map((a) => (
                <option key={a.authorId} value={a.authorId}>
                  {a.authorName} ({a.count})
                </option>
              ))}
            </select>
          </label>
        )}
        {[
          ...Object.keys(CIRCUIT_LIBRARY_TAG_GROUPS),
          CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP,
        ].map((group) => {
          const groupSelected = selectedGroups.includes(group);
          const visible = [...tags.values()].filter(
            (t) =>
              t.group === group && (t.count > 0 || selected.includes(t.tag)),
          );
          if (!visible.length && !groupSelected) return null;
          const names = visible.map((t) => t.tag);
          const checked =
            groupSelected ||
            (names.length > 0 && names.every((t) => selected.includes(t)));
          return (
            <details key={group}>
              <summary>
                {group} (
                {metadata.tagGroups?.find((g) => g.group === group)?.count ?? 0}
                )
              </summary>
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    onChange({
                      tagGroups: checked
                        ? selectedGroups.filter((g) => g !== group)
                        : [...new Set([...selectedGroups, group])],
                      tags: selected.filter(
                        (t) => circuitTagGroup(t) !== group,
                      ),
                    })
                  }
                />
                全选 {group}
              </label>
              <div>
                {visible.map((t) => {
                  const pressed = groupSelected || selected.includes(t.tag);
                  return (
                    <button
                      type="button"
                      aria-pressed={pressed}
                      key={t.tag}
                      onClick={() => {
                        if (groupSelected) {
                          onChange({
                            tagGroups: selectedGroups.filter(
                              (g) => g !== group,
                            ),
                            tags: [
                              ...new Set([
                                ...selected.filter(
                                  (item) => circuitTagGroup(item) !== group,
                                ),
                                ...names.filter((name) => name !== t.tag),
                              ]),
                            ],
                          });
                          return;
                        }
                        onChange({ tags: toggle(selected, t.tag) });
                      }}
                    >
                      {t.tag} ({t.count})
                    </button>
                  );
                })}
              </div>
            </details>
          );
        })}
      </details>
    </aside>
  );
}
export function CircuitLibraryBadges({
  item,
  onTag,
}: {
  item: { componentCount?: number; netlistable?: boolean; tags?: string[] };
  onTag: (tag: string) => void;
}) {
  return (
    <div className="library-badges">
      {item.componentCount !== undefined && (
        <span>{item.componentCount} 器件</span>
      )}
      {item.netlistable && <span>可出网表</span>}
      {item.tags?.map((tag) => (
        <button type="button" key={tag} onClick={() => onTag(tag)}>
          {tag}
        </button>
      ))}
    </div>
  );
}
