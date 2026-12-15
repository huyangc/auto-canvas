// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLibraryExampleProject } from "../../examples/library-examples";
import type { Comparison } from "./both-engines-worker";
import { EngineComparisonDialog } from "./engine-comparison-dialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function makeComparison(): Comparison {
  const project = createLibraryExampleProject("two-stage-op-amp")!;
  const documentId = project.topDocumentId;
  return {
    request: {
      type: "plan",
      runId: 1,
      project,
      documentIds: [documentId],
    },
    existing: [
      {
        documentId,
        milliseconds: 12,
        result: { edits: [], groups: [], diagnostics: [] },
      },
    ],
    netlist2schematic: [
      {
        documentId,
        milliseconds: 24,
        result: { edits: [], groups: [], diagnostics: [] },
      },
    ],
  };
}

function pointerEvent(
  type: string,
  init: {
    clientX: number;
    clientY: number;
    button?: number;
    pointerId?: number;
  },
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: init.button ?? 0,
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  return event;
}

describe("EngineComparisonDialog", () => {
  it("exposes a draggable header alongside zoomable algorithm previews", async () => {
    const onChoose = vi.fn();
    const comparison = makeComparison();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(
        <EngineComparisonDialog comparison={comparison} onChoose={onChoose} />,
      );
    });

    const dialog = host.querySelector<HTMLDialogElement>(
      ".engine-comparison-dialog",
    )!;
    const header = dialog.querySelector<HTMLElement>(
      ".editor-action-dialog-header",
    )!;
    expect(header.hasAttribute("data-dialog-drag-handle")).toBe(true);

    // Dragging the compare dialog header moves the dialog.
    Object.defineProperty(window, "innerWidth", {
      value: 1400,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 900,
      configurable: true,
    });
    vi.spyOn(dialog, "getBoundingClientRect").mockImplementation(() => {
      const left =
        dialog.style.position === "fixed"
          ? Number.parseFloat(dialog.style.left)
          : 200;
      const top =
        dialog.style.position === "fixed"
          ? Number.parseFloat(dialog.style.top)
          : 120;
      return {
        left,
        top,
        right: left + 800,
        bottom: top + 500,
        width: 800,
        height: 500,
        x: left,
        y: top,
        toJSON: () => ({}),
      };
    });

    await act(async () => {
      header.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 250, clientY: 140 }),
      );
      window.dispatchEvent(
        pointerEvent("pointermove", { clientX: 300, clientY: 180 }),
      );
      window.dispatchEvent(
        pointerEvent("pointerup", { clientX: 300, clientY: 180 }),
      );
    });
    expect(dialog.style.position).toBe("fixed");
    expect(dialog.style.left).toBe("250px");
    expect(dialog.style.top).toBe("160px");

    // Both previews render with interactive ZoomablePreview controls.
    const zoomInButtons = host.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Zoom in"]',
    );
    const outputs = host.querySelectorAll<HTMLOutputElement>(
      ".zoomable-preview-tools output",
    );
    expect(zoomInButtons).toHaveLength(2);
    expect(outputs[0]?.textContent).toBe("100%");

    await act(async () => {
      zoomInButtons[0]!.click();
    });
    expect(outputs[0]?.textContent).toBe("150%");
    expect(onChoose).not.toHaveBeenCalled();
  });
});
