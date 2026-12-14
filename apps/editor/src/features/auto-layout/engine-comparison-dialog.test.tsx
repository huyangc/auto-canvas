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
  it("exposes a draggable header and opens a zoomable lightbox with algorithm switching", async () => {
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

    // Clicking a preview opens the zoomed lightbox.
    const triggers = host.querySelectorAll<HTMLButtonElement>(
      ".engine-comparison-preview-trigger",
    );
    expect(triggers).toHaveLength(2);
    await act(async () => {
      triggers[0]!.click();
    });

    const lightbox = host.querySelector<HTMLDialogElement>(
      '[data-testid="engine-comparison-lightbox"]',
    )!;
    expect(lightbox).not.toBeNull();
    expect(
      lightbox
        .querySelector(".engine-comparison-lightbox-header")
        ?.hasAttribute("data-dialog-drag-handle"),
    ).toBe(true);
    expect(
      lightbox.querySelector('[data-testid="engine-comparison-zoom-value"]')
        ?.textContent,
    ).toBe("100%");

    // Zoom in via button and wheel, then reset.
    const zoomIn = lightbox.querySelector<HTMLButtonElement>(
      'button[aria-label="Zoom in"]',
    )!;
    const zoomOut = lightbox.querySelector<HTMLButtonElement>(
      'button[aria-label="Zoom out"]',
    )!;
    const reset = lightbox.querySelector<HTMLButtonElement>(
      'button[aria-label="Reset zoom"]',
    )!;

    await act(async () => {
      zoomIn.click();
    });
    expect(
      lightbox.querySelector('[data-testid="engine-comparison-zoom-value"]')
        ?.textContent,
    ).toBe("125%");
    expect(
      lightbox.querySelector<HTMLElement>(".engine-comparison-lightbox-stage")
        ?.style.width,
    ).toBe("125%");

    // Wheel zoom in further.
    const viewport = lightbox.querySelector<HTMLElement>(
      '[data-testid="engine-comparison-lightbox-viewport"]',
    )!;
    await act(async () => {
      viewport.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY: -100,
        }),
      );
    });
    expect(
      lightbox.querySelector('[data-testid="engine-comparison-zoom-value"]')
        ?.textContent,
    ).toBe("156%");

    // Switch to Algorithm B inside the lightbox while preserving zoom.
    const algoB = [
      ...lightbox.querySelectorAll<HTMLButtonElement>("button"),
    ].find((btn) => btn.textContent === "Algorithm B")!;
    await act(async () => {
      algoB.click();
    });
    expect(algoB.getAttribute("aria-pressed")).toBe("true");
    expect(
      lightbox.querySelector("#engine-comparison-lightbox-title")?.textContent,
    ).toContain("Algorithm B");
    expect(
      lightbox.querySelector('[data-testid="engine-comparison-zoom-value"]')
        ?.textContent,
    ).toBe("156%");

    // Zoom out and reset work cleanly.
    await act(async () => {
      zoomOut.click();
    });
    expect(
      lightbox.querySelector('[data-testid="engine-comparison-zoom-value"]')
        ?.textContent,
    ).toBe("125%");
    await act(async () => {
      reset.click();
    });
    expect(
      lightbox.querySelector('[data-testid="engine-comparison-zoom-value"]')
        ?.textContent,
    ).toBe("100%");

    // Pressing Escape inside the lightbox closes only the lightbox, not the comparison dialog.
    await act(async () => {
      lightbox.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(
      host.querySelector('[data-testid="engine-comparison-lightbox"]'),
    ).toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
  });
});
