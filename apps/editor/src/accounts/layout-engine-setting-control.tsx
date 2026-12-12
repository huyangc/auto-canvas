import { useEffect, useRef, useState } from "react";
import {
  layoutEngineSetting,
  type LayoutEngine,
  type LayoutEngineSetting,
} from "./layout-engine-setting";

export function LayoutEngineSettingControl({ open }: { open: boolean }) {
  const [setting, setSetting] = useState<LayoutEngineSetting | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef<Promise<void> | null>(null);
  useEffect(() => {
    // The pending save or its recovery read will update the select.
    if (!open || pending.current) return;
    let current = true;
    setSetting(null);
    setError("");
    void (async () => {
      try {
        const value = await layoutEngineSetting();
        if (current) setSetting(value);
      } catch (err) {
        if (current) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      current = false;
    };
  }, [open]);
  function save(engine: LayoutEngine) {
    setSaving(true);
    setError("");
    pending.current = layoutEngineSetting(engine)
      .then(setSetting)
      .catch(async (err) => {
        setError(err instanceof Error ? err.message : String(err));
        try {
          setSetting(await layoutEngineSetting());
        } catch {
          // Keep the last known setting and the save error.
        }
      })
      .finally(() => {
        pending.current = null;
        setSaving(false);
      });
  }
  const unavailable = setting?.netlist2schematic.available === false;
  const reason = unavailable
    ? setting.netlist2schematic.reason?.replace(
        /(?<![\w./-])netlist2schematic(?![\w/-]|\.\w)/gi,
        "Algorithm B",
      ) || "Algorithm B is unavailable"
    : undefined;
  const choices: {
    engine: LayoutEngine;
    short: string;
    name: string;
    needsB: boolean;
  }[] = [
    { engine: "existing", short: "A", name: "Algorithm A", needsB: false },
    {
      engine: "netlist2schematic",
      short: "B",
      name: "Algorithm B",
      needsB: true,
    },
    {
      engine: "both",
      short: "A/B",
      name: "Compare A and B (choose per run)",
      needsB: true,
    },
  ];
  return (
    <div className="layout-engine-setting">
      <div className="layout-engine-setting-row">
        <span className="layout-engine-setting-label" aria-hidden="true">
          Auto Layout
        </span>
        <div
          role="group"
          aria-label="Auto Layout algorithm"
          className="layout-engine-segments"
        >
          {choices.map((choice) => {
            const blocked = choice.needsB && unavailable;
            return (
              <button
                key={choice.engine}
                type="button"
                className="layout-engine-segment"
                aria-label={`${choice.short}: ${choice.name}`}
                aria-pressed={setting?.engine === choice.engine}
                title={blocked ? reason : choice.name}
                disabled={!setting || saving || blocked}
                onClick={() => {
                  if (setting?.engine !== choice.engine) save(choice.engine);
                }}
              >
                {choice.short}
              </button>
            );
          })}
        </div>
      </div>
      {!setting && !error && <small role="status">Loading…</small>}
      {saving && <small role="status">Saving…</small>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
