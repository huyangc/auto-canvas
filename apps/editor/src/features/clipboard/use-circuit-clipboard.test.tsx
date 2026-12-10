// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useCircuitClipboard } from "./use-circuit-clipboard";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

async function mount() {
  const getProject = vi.fn(() => {
    throw new Error("copy reached the canvas");
  });
  const options = {
    getProject,
    getDocument: vi.fn(),
    selection: undefined as never,
    enabled: true,
    setStatus: vi.fn(),
    beginPaste: vi.fn(),
  };
  function Harness() {
    useCircuitClipboard(options);
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  return options;
}

function clipboardEvent(type: "copy" | "paste") {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    clipboardData: { setData: vi.fn(), getData: vi.fn(() => "") },
  });
  return event;
}

it("leaves copy, paste and their alternate chords on the algorithm segments alone", async () => {
  const options = await mount();
  const setting = document.createElement("div");
  setting.className = "layout-engine-setting";
  const segment = document.createElement("button");
  setting.append(segment);
  document.body.append(setting);

  for (const type of ["copy", "paste"] as const) {
    const event = clipboardEvent(type);
    segment.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  for (const init of [
    { key: "c", ctrlKey: true },
    { key: "c", metaKey: true },
    { key: "v", ctrlKey: true },
    { key: "v", metaKey: true },
  ]) {
    const event = new KeyboardEvent("keydown", {
      ...init,
      bubbles: true,
      cancelable: true,
    });
    segment.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(options.getProject).not.toHaveBeenCalled();
  expect(options.setStatus).not.toHaveBeenCalled();

  // Elsewhere, copy still reaches the circuit.
  const button = document.createElement("button");
  document.body.append(button);
  button.dispatchEvent(clipboardEvent("copy"));
  expect(options.getProject).toHaveBeenCalled();
});
