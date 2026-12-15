import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type PointerEvent,
  type RefObject,
} from "react";

/**
 * Turns a dialog's header into a drag handle. Cosmetic only: the dialog stays
 * modal, the keyboard does not move it, and the header bar is the only grab
 * area. The offset is written straight to the element's fixed coordinates, so
 * a drag costs no React renders; the browser clamps nothing, so
 * `clampDragOffset` keeps at least a margin of the window on screen.
 */

export interface DragOffset {
  x: number;
  y: number;
}

/** A box in viewport coordinates, as `getBoundingClientRect()` reports it. */
export interface DragRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DragViewport {
  width: number;
  height: number;
}

/** How much of the dialog a drag keeps inside the viewport. */
const DRAG_MARGIN = 8;

/** Where the pointerdowns the dialog must keep for itself come from. */
const INTERACTIVE =
  'button, a, input, select, textarea, label, summary, [role="button"], [role="menuitem"], [role="tab"], [contenteditable="true"]';

/**
 * Clamp one axis of the drag offset: `start + offset >= margin` and
 * `end + offset <= size - margin`. When the viewport is smaller than the
 * dialog the two bounds cross, and the axis stays at 0 rather than fighting
 * itself.
 */
function clampAxis(
  candidate: number,
  start: number,
  end: number,
  minEdge: number,
  maxEdge: number,
  margin: number,
): number {
  const min = minEdge + margin - start;
  const max = maxEdge - margin - end;
  if (min > max) return 0;
  return Math.min(max, Math.max(min, candidate));
}

/**
 * Keep the dragged window inside the visible bounds (either the viewport or
 * a clipping container's rect), `margin` from each edge.
 */
export function clampDragOffset(
  candidate: DragOffset,
  baseRect: DragRect,
  bounds: DragViewport | DragRect,
  margin: number,
): DragOffset {
  const minX = "left" in bounds ? bounds.left : 0;
  const maxX = "right" in bounds ? bounds.right : bounds.width;
  const minY = "top" in bounds ? bounds.top : 0;
  const maxY = "bottom" in bounds ? bounds.bottom : bounds.height;
  return {
    x: clampAxis(
      candidate.x,
      baseRect.left,
      baseRect.right,
      minX,
      maxX,
      margin,
    ),
    y: clampAxis(
      candidate.y,
      baseRect.top,
      baseRect.bottom,
      minY,
      maxY,
      margin,
    ),
  };
}

/**
 * The dialog's layout box, i.e. `getBoundingClientRect()` minus the offset a
 * drag has already applied.
 */
function layoutRect(element: HTMLElement, offset: DragOffset): DragRect {
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left - offset.x,
    top: rect.top - offset.y,
    right: rect.right - offset.x,
    bottom: rect.bottom - offset.y,
  };
}

/**
 * Stop the browser centering the dialog and give it an explicit layout
 * position. A drag moves that position (`left`/`top`) rather than a transform
 * so fixed descendants keep their containing block and async content growth
 * does not recenter the window. When an ancestor creates a fixed containing
 * block (for example via `backdrop-filter` or `transform`), measuring the
 * pinned rect once reveals that containing block's viewport origin so nested
 * dialogs stay stationary on grab.
 */
function pin(
  element: HTMLElement,
  rect: DragRect,
  currentOrigin: DragOffset,
): DragOffset {
  if (element.style.position === "fixed") return currentOrigin;
  const { style } = element;
  style.position = "fixed";
  style.inset = "auto";
  style.margin = "0";
  style.left = `${rect.left}px`;
  style.top = `${rect.top}px`;
  const pinned = element.getBoundingClientRect();
  const baseWidth = rect.right - rect.left;
  if (baseWidth > 0 && Math.abs(pinned.width - baseWidth) > 0.5) {
    style.width = `${baseWidth}px`;
  }
  const afterWidth = element.getBoundingClientRect();
  const origin = {
    x: afterWidth.left - rect.left,
    y: afterWidth.top - rect.top,
  };
  if (origin.x !== 0 || origin.y !== 0) {
    style.left = `${rect.left - origin.x}px`;
    style.top = `${rect.top - origin.y}px`;
  }
  return origin;
}

function unpin(element: HTMLElement) {
  const { style } = element;
  style.removeProperty("position");
  style.removeProperty("inset");
  style.removeProperty("margin");
  style.removeProperty("left");
  style.removeProperty("top");
  style.removeProperty("width");
}

function place(
  element: HTMLElement,
  rect: DragRect,
  offset: DragOffset,
  containingOrigin: DragOffset,
) {
  element.style.left = `${rect.left + offset.x - containingOrigin.x}px`;
  element.style.top = `${rect.top + offset.y - containingOrigin.y}px`;
}

function clampBounds(boundsElement: HTMLElement | null | undefined): DragRect {
  const viewport: DragRect = {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight,
  };
  if (!boundsElement) return viewport;
  const rect = boundsElement.getBoundingClientRect();
  return {
    left: Math.max(viewport.left, rect.left),
    top: Math.max(viewport.top, rect.top),
    right: Math.min(viewport.right, rect.right),
    bottom: Math.min(viewport.bottom, rect.bottom),
  };
}

export interface DialogDragOptions {
  margin?: number;
  /** Optional clipping container whose visible rect constrains dragging. */
  boundsRef?: RefObject<HTMLElement | null>;
}

export interface DialogDragHandleProps {
  "data-dialog-drag-handle": "";
  onPointerDown(event: PointerEvent<HTMLElement>): void;
}

/**
 * The header's `onPointerDown` drags `dialogRef`'s element, `handleProps`
 * spreads the pointer handler and shared grab-handle attribute onto the header,
 * and `release` drops everything the drag holds when the dialog closes.
 */
export interface DialogDrag {
  onPointerDown(event: PointerEvent<HTMLElement>): void;
  handleProps: DialogDragHandleProps;
  release(): void;
}

/**
 * Turns the header into a drag handle. The drag ends when its pointer is
 * released or cancelled, at the next pointerdown, or when `release` runs.
 */
export function useDialogDrag(
  dialogRef: RefObject<HTMLElement | null>,
  marginOrOptions: number | DialogDragOptions = DRAG_MARGIN,
): DialogDrag {
  const margin =
    typeof marginOrOptions === "number"
      ? marginOrOptions
      : (marginOrOptions.margin ?? DRAG_MARGIN);
  const boundsRef =
    typeof marginOrOptions === "number" ? undefined : marginOrOptions.boundsRef;
  const offset = useRef<DragOffset>({ x: 0, y: 0 });
  /** Viewport origin of the element's `position: fixed` containing block. */
  const containingOrigin = useRef<DragOffset>({ x: 0, y: 0 });
  /** The element `offset` belongs to; a reopened dialog is a new one. */
  const dragged = useRef<HTMLElement | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  /** Observes a pinned dialog so growth re-clamps it; replaced per drag. */
  const resizeObserver = useRef<ResizeObserver | null>(null);

  const release = useCallback(() => {
    stopDrag.current?.();
    resizeObserver.current?.disconnect();
    resizeObserver.current = null;
    if (dragged.current) unpin(dragged.current);
    dragged.current = null;
    offset.current = { x: 0, y: 0 };
    containingOrigin.current = { x: 0, y: 0 };
  }, []);

  // A dialog unmounted mid-drag (Escape) takes its listeners with it.
  useEffect(() => () => release(), [release]);

  // A pinned dialog keeps its place. Bring it back inside the viewport when
  // the window shrinks around it, and when its own content grows it (the wall
  // arrives after the dialog was already dragged).
  const reclamp = useCallback(() => {
    const dialog = dialogRef.current;
    if (
      !dialog ||
      dialog !== dragged.current ||
      dialog.style.position !== "fixed"
    )
      return;
    const baseRect = layoutRect(dialog, offset.current);
    const next = clampDragOffset(
      offset.current,
      baseRect,
      clampBounds(boundsRef?.current),
      margin,
    );
    offset.current = next;
    place(dialog, baseRect, next, containingOrigin.current);
  }, [boundsRef, dialogRef, margin]);
  useEffect(() => {
    window.addEventListener("resize", reclamp);
    return () => window.removeEventListener("resize", reclamp);
  }, [reclamp]);

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      const dialog = dialogRef.current;
      if (event.button !== 0 || !dialog) return;
      const target = event.target;
      if (target instanceof Element && target.closest(INTERACTIVE)) return;
      // A second touch also arrives as button 0; it must not take the drag
      // away from the finger that holds the header.
      if (stopDrag.current) return;
      // Closing the dialog unmounts it while this hook keeps living, so a
      // reopened dialog carries no inline position but the old offset would
      // still shift its first drag. The element is the owner of the offset.
      if (dragged.current !== dialog) {
        dragged.current = dialog;
        offset.current = { x: 0, y: 0 };
        containingOrigin.current = { x: 0, y: 0 };
      }

      const header = event.currentTarget;
      const baseRect = layoutRect(dialog, offset.current);
      containingOrigin.current = pin(
        dialog,
        baseRect,
        containingOrigin.current,
      );
      // The dialog grows when lazy content arrives; keep it inside the
      // viewport then too, not only on a window resize.
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver.current?.disconnect();
        resizeObserver.current = new ResizeObserver(reclamp);
        resizeObserver.current.observe(dialog);
      }
      const origin = offset.current;
      const startX = event.clientX;
      const startY = event.clientY;
      const { pointerId } = event;

      const move = (moveEvent: globalThis.PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        // Content can grow mid-drag, so clamp against the dialog's box as it
        // is now, not the one at pointerdown.
        const current = layoutRect(dialog, offset.current);
        const next = clampDragOffset(
          {
            x: origin.x + moveEvent.clientX - startX,
            y: origin.y + moveEvent.clientY - startY,
          },
          current,
          clampBounds(boundsRef?.current),
          margin,
        );
        offset.current = next;
        place(dialog, current, next, containingOrigin.current);
      };
      const stop = () => {
        stopDrag.current = null;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        if (header.hasPointerCapture?.(pointerId))
          header.releasePointerCapture(pointerId);
        dialog.classList.remove("is-dragging");
      };
      // A second finger lifting elsewhere must not end the first one's drag.
      const finish = (upEvent: globalThis.PointerEvent) => {
        if (upEvent.pointerId === pointerId) stop();
      };

      try {
        header.setPointerCapture(pointerId);
      } catch {
        // Not every pointer can be captured; the drag still follows the window.
      }
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      dialog.classList.add("is-dragging");
      stopDrag.current = stop;
    },
    [boundsRef, dialogRef, margin, reclamp],
  );

  const handleProps = useMemo<DialogDragHandleProps>(
    () => ({
      "data-dialog-drag-handle": "",
      onPointerDown,
    }),
    [onPointerDown],
  );

  return { onPointerDown, handleProps, release };
}
