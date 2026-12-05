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
  return (
    <div className="layout-engine-setting">
      <label>
        Auto Layout algorithm
        <select
          value={setting?.engine ?? ""}
          disabled={!setting || saving}
          onChange={(event) => save(event.target.value as LayoutEngine)}
        >
          {!setting && (
            <option value="">{error ? "Unavailable" : "Loading…"}</option>
          )}
          <option value="existing">Algorithm A</option>
          <option
            value="netlist2schematic"
            disabled={unavailable}
            title={reason}
          >
            Algorithm B
          </option>
          <option value="both" disabled={unavailable} title={reason}>
            Compare A and B (choose per run)
          </option>
        </select>
      </label>
      {saving && <small role="status">Saving…</small>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
