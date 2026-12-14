// @vitest-environment jsdom
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clampDragOffset, useDialogDrag, type DragRect } from "./dialog-drag";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const viewport = { width: 1200, height: 800 };
/** A 1000×600 window: 100px of room on every side of the viewport. */
const base: DragRect = { left: 100, top: 100, right: 1100, bottom: 700 };

describe("clampDragOffset", () => {
  it("passes a candidate that keeps the whole window on screen", () => {
    expect(clampDragOffset({ x: 90, y: -90 }, base, viewport, 8)).toEqual({
      x: 90,
      y: -90,
    });
  });

  it("stops at each viewport edge, keeping the 8px margin", () => {
    // x: 8 − 100 = −92 … 1200 − 8 − 1100 = 92, the same on y.
    expect(clampDragOffset({ x: 5000, y: -5000 }, base, viewport, 8)).toEqual({
      x: 92,
      y: -92,
    });
    expect(clampDragOffset({ x: -5000, y: 5000 }, base, viewport, 8)).toEqual({
      x: -92,
      y: 92,
    });
  });

  it("accepts the bounds themselves", () => {
    expect(clampDragOffset({ x: 92, y: 92 }, base, viewport, 8)).toEqual({
      x: 92,
      y: 92,
    });
  });

  it("leaves an axis at 0 when the window is wider than the viewport", () => {
    const wide: DragRect = { left: -60, top: 100, right: 1260, bottom: 700 };
    expect(clampDragOffset({ x: 400, y: 50 }, wide, viewport, 8)).toEqual({
      x: 0,
      y: 50,
    });
  });

  it("leaves an axis at 0 when the window is taller than the viewport", () => {
    const tall: DragRect = { left: 100, top: -40, right: 1100, bottom: 860 };
    expect(clampDragOffset({ x: 50, y: 300 }, tall, viewport, 8)).toEqual({
      x: 50,
      y: 0,
    });
  });

  it("keeps a window that is already off screen reachable", () => {
    // The dialog laid out partly past the left edge: the leading bound is
    // positive, so a drag cannot carry it further out.
    const offscreen: DragRect = {
      left: -30,
      top: 100,
      right: 970,
      bottom: 700,
    };
    expect(clampDragOffset({ x: -400, y: 0 }, offscreen, viewport, 8)).toEqual({
      x: 38,
      y: 0,
    });
  });
});

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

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

describe("useDialogDrag", () => {
  it("drags a dialog by its header, ignores interactive controls, and corrects for a non-viewport fixed containing block", async () => {
    Object.defineProperty(window, "innerWidth", {
      value: 1200,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 800,
      configurable: true,
    });
    let releaseDrag: (() => void) | undefined;

    function TestDialog() {
      const dialogRef = useRef<HTMLElement>(null);
      const drag = useDialogDrag(dialogRef);
      releaseDrag = drag.release;
      return createElement(
        "section",
        { ref: dialogRef, role: "dialog" },
        createElement(
          "header",
          drag.handleProps,
          createElement("h2", null, "Title"),
          createElement("button", { type: "button" }, "Close"),
        ),
      );
    }

    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(createElement(TestDialog)));

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const header = dialog.querySelector<HTMLElement>("header")!;
    const closeBtn = dialog.querySelector<HTMLButtonElement>("button")!;
    expect(header.hasAttribute("data-dialog-drag-handle")).toBe(true);

    // Simulate a fixed containing block offset at (150, 80) (e.g. an ancestor with backdrop-filter).
    const cbOrigin = { x: 150, y: 80 };
    vi.spyOn(dialog, "getBoundingClientRect").mockImplementation(() => {
      const left =
        dialog.style.position === "fixed"
          ? cbOrigin.x + Number.parseFloat(dialog.style.left)
          : 300;
      const top =
        dialog.style.position === "fixed"
          ? cbOrigin.y + Number.parseFloat(dialog.style.top)
          : 200;
      return {
        left,
        top,
        right: left + 400,
        bottom: top + 300,
        width: 400,
        height: 300,
        x: left,
        y: top,
        toJSON: () => ({}),
      };
    });

    // Clicking a button inside the header must not start a drag.
    await act(async () => {
      closeBtn.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 310, clientY: 210 }),
      );
    });
    expect(dialog.style.position).toBe("");

    // Grabbing the header pins the dialog at its exact visual position (300 - 150 = 150, 200 - 80 = 120).
    await act(async () => {
      header.dispatchEvent(
        pointerEvent("pointerdown", { clientX: 320, clientY: 210 }),
      );
    });
    expect(dialog.classList.contains("is-dragging")).toBe(true);
    expect(dialog.style.position).toBe("fixed");
    expect(dialog.style.left).toBe("150px");
    expect(dialog.style.top).toBe("120px");

    // Dragging by (+60, -40) moves the dialog to visual (360, 160) -> style (210, 80).
    await act(async () => {
      window.dispatchEvent(
        pointerEvent("pointermove", { clientX: 380, clientY: 170 }),
      );
    });
    expect(dialog.style.left).toBe("210px");
    expect(dialog.style.top).toBe("80px");

    // Releasing ends the drag.
    await act(async () => {
      window.dispatchEvent(
        pointerEvent("pointerup", { clientX: 380, clientY: 170 }),
      );
    });
    expect(dialog.classList.contains("is-dragging")).toBe(false);

    // Calling release clears inline drag positioning for reused dialog nodes.
    await act(async () => releaseDrag?.());
    expect(dialog.style.position).toBe("");
    expect(dialog.style.left).toBe("");
  });
});
