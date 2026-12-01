import { useState } from "react";
import {
  CIRCUIT_LIBRARY_TAG_GROUPS,
  sanitizeCircuitTags,
} from "@icm/project-protocol";
export function CircuitLibraryTagEditor({
  tags,
  onChange,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const [group, setGroup] =
    useState<keyof typeof CIRCUIT_LIBRARY_TAG_GROUPS>("Amplifiers");
  function add(text: string) {
    onChange(sanitizeCircuitTags([...tags, ...text.split(",")]));
    setDraft("");
  }
  return (
    <div className="library-tag-editor">
      <div>
        {tags.map((tag) => (
          <button
            type="button"
            aria-label={`移除 ${tag}`}
            key={tag}
            onClick={() => onChange(tags.filter((t) => t !== tag))}
          >
            {tag} ×
          </button>
        ))}
      </div>
      <input
        aria-label="添加标签"
        placeholder="输入标签，按 Enter 添加"
        value={draft}
        disabled={tags.length >= 12}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (
            !e.nativeEvent.isComposing &&
            (e.key === "Enter" || e.key === ",")
          ) {
            e.preventDefault();
            add(draft);
          }
        }}
      />
      <button
        type="button"
        disabled={!draft.trim() || tags.length >= 12}
        onClick={() => add(draft)}
      >
        添加
      </button>
      <details>
        <summary>常用标签</summary>
        <select
          aria-label="标签分类"
          value={group}
          onChange={(e) => setGroup(e.target.value as typeof group)}
        >
          {Object.keys(CIRCUIT_LIBRARY_TAG_GROUPS).map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <div>
          {CIRCUIT_LIBRARY_TAG_GROUPS[group].map((tag) => (
            <button
              key={tag}
              type="button"
              disabled={tags.includes(tag) || tags.length >= 12}
              onClick={() => onChange(sanitizeCircuitTags([...tags, tag]))}
            >
              {tag}
            </button>
          ))}
        </div>
      </details>
    </div>
  );
}
