import { useEffect, useRef, useState } from "react";

const MIN_SCALE = 1;
const MAX_SCALE = 24;
const STEP = 1.5;

type View = { scale: number; x: number; y: number };
const FIT: View = { scale: 1, x: 0, y: 0 };

/** Scales `view` by `factor` around the point (px, py) of the viewport. */
export function zoomAt(view: View, factor: number, px: number, py: number) {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
  if (scale === MIN_SCALE) return FIT;
  const k = scale / view.scale;
  return { scale, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
}

/** The viewport and, at 100%, the drawing's box inside it (object-fit: contain). */
export interface Bounds {
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function fittedBounds(
  width: number,
  height: number,
  naturalWidth: number,
  naturalHeight: number,
): Bounds {
  const fit =
    naturalWidth > 0 && naturalHeight > 0
      ? Math.min(width / naturalWidth, height / naturalHeight)
      : 0;
  const w = fit ? naturalWidth * fit : width;
  const h = fit ? naturalHeight * fit : height;
  const left = (width - w) / 2;
  const top = (height - h) / 2;
  return { width, height, left, top, right: left + w, bottom: top + h };
}

/**
 * Keeps the scaled drawing in view: along an axis where it is larger than
 * the viewport it covers the viewport, otherwise it stays wholly inside.
 */
export function clampView(view: View, b: Bounds): View {
  if (view.scale <= MIN_SCALE) return FIT;
  const clamp = (value: number, lo: number, hi: number, size: number) => {
    const a = -lo * view.scale;
    const c = size - hi * view.scale;
    // `+ 0` turns -0 into 0.
    return Math.min(Math.max(a, c), Math.max(Math.min(a, c), value)) + 0;
  };
  return {
    ...view,
    x: clamp(view.x, b.left, b.right, b.width),
    y: clamp(view.y, b.top, b.bottom, b.height),
  };
}

/** The view after the viewport resizes, with the same image point centred. */
export function resizeView(
  view: View,
  before: { width: number; height: number },
  after: { width: number; height: number },
): View {
  const keep = (offset: number, from: number, to: number) =>
    from > 0 ? to / 2 - ((from / 2 - offset) * to) / from : offset;
  return {
    ...view,
    x: keep(view.x, before.width, after.width),
    y: keep(view.y, before.height, after.height),
  };
}

export function panBy(view: View, dx: number, dy: number, b: Bounds) {
  return clampView({ ...view, x: view.x + dx, y: view.y + dy }, b);
}

const PAN_KEYS: Record<string, [number, number]> = {
  ArrowLeft: [1, 0],
  ArrowRight: [-1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};

/**
 * A fitted image the user can inspect: Ctrl/Cmd + wheel, a trackpad pinch or the
 * buttons zoom, dragging
 * or the arrow keys pan a zoomed view, a double-click or Fit returns to the
 * whole drawing.
 */
export function ZoomablePreview({ src, alt }: { src: string; alt: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(FIT);
  const current = useRef(view);
  current.current = view;
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);

  useEffect(() => setView(FIT), [src]);

  function bounds(): Bounds {
    const el = box.current;
    const img = el?.querySelector("img");
    return fittedBounds(
      el?.clientWidth ?? 0,
      el?.clientHeight ?? 0,
      img?.naturalWidth ?? 0,
      img?.naturalHeight ?? 0,
    );
  }

  function pan(dx: number, dy: number) {
    const b = bounds();
    setView((v) => panBy(v, dx, dy, b));
  }

  function zoom(factor: number, px: number, py: number) {
    const b = bounds();
    setView((v) => clampView(zoomAt(v, factor, px, py), b));
  }
  // The wheel listener is attached once; it calls the latest zoom.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // A resized viewport rescales the image: keep the point at the centre of
  // the view where it was, then keep the drawing in view.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let last = { width: el.clientWidth, height: el.clientHeight };
    const observer = new ResizeObserver(() => {
      const b = bounds();
      const before = last;
      last = { width: b.width, height: b.height };
      setView((v) => clampView(resizeView(v, before, b), b));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Plain wheel scrolling belongs to the dialog, so every Cell stays reachable.
  // Ctrl/Cmd + wheel (a trackpad pinch sends ctrlKey) zooms; React's wheel
  // listener is passive and could not keep the dialog still. A modified
  // wheel never reaches the browser, even at a zoom limit, so it cannot zoom
  // the whole page.
  useEffect(() => {
    const target = box.current;
    if (!target) return;
    const el: HTMLDivElement = target;
    function onWheel(event: WheelEvent) {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? el.clientHeight
            : 1;
      const factor = Math.exp(-event.deltaY * unit * 0.0015);
      const rect = el.getBoundingClientRect();
      zoomRef.current(
        factor,
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
    }
    // Safari reports trackpad pinches as gesture events instead of
    // Ctrl+wheel (as in canvas/editor-canvas-surface.tsx).
    type SafariGestureEvent = Event & {
      scale?: number;
      clientX: number;
      clientY: number;
    };
    let lastScale = 1;
    function gestureStart(event: Event) {
      event.preventDefault();
      lastScale = (event as SafariGestureEvent).scale ?? 1;
    }
    function gestureChange(event: Event) {
      event.preventDefault();
      const gesture = event as SafariGestureEvent;
      if (!gesture.scale || gesture.scale <= 0 || lastScale <= 0) return;
      const factor = gesture.scale / lastScale;
      lastScale = gesture.scale;
      const rect = el.getBoundingClientRect();
      zoomRef.current(
        factor,
        gesture.clientX - rect.left,
        gesture.clientY - rect.top,
      );
    }
    const gestureEnd = (event: Event) => event.preventDefault();
    const options = { passive: false };
    el.addEventListener("wheel", onWheel, options);
    el.addEventListener("gesturestart", gestureStart, options);
    el.addEventListener("gesturechange", gestureChange, options);
    el.addEventListener("gestureend", gestureEnd, options);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", gestureStart);
      el.removeEventListener("gesturechange", gestureChange);
      el.removeEventListener("gestureend", gestureEnd);
    };
  }, []);

  function zoomCenter(factor: number) {
    const b = bounds();
    zoom(factor, b.width / 2, b.height / 2);
  }

  return (
    <div className="zoomable-preview">
      <div
        ref={box}
        className="zoomable-preview-viewport"
        data-zoomed={view.scale > 1 || undefined}
        tabIndex={0}
        aria-label={`${alt}: arrow keys pan when zoomed`}
        title="Ctrl/⌘ + scroll or a trackpad pinch zooms (on a touch screen use + and −); drag to pan, double-click to fit"
        onKeyDown={(event) => {
          const step = PAN_KEYS[event.key];
          if (!step || view.scale <= MIN_SCALE) return;
          event.preventDefault();
          pan(step[0] * 40, step[1] * 40);
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || view.scale <= MIN_SCALE) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
          };
        }}
        onPointerMove={(event) => {
          const d = drag.current;
          if (!d || d.id !== event.pointerId) return;
          const dx = event.clientX - d.x;
          const dy = event.clientY - d.y;
          d.x = event.clientX;
          d.y = event.clientY;
          pan(dx, dy);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onDoubleClick={() => setView(FIT)}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          // A zoom before the image loaded clamped against the whole box.
          onLoad={() => {
            const b = bounds();
            setView((v) => clampView(v, b));
          }}
          // Layout size rather than a transform, so the SVG redraws sharply.
          style={{
            left: view.x,
            top: view.y,
            width: `${view.scale * 100}%`,
            height: `${view.scale * 100}%`,
          }}
        />
      </div>
      <div
        className="zoomable-preview-tools"
        role="group"
        aria-label={`${alt} zoom`}
      >
        <button
          type="button"
          aria-label="Zoom out"
          disabled={view.scale <= MIN_SCALE}
          onClick={() => zoomCenter(1 / STEP)}
        >
          −
        </button>
        <output aria-live="polite">{Math.round(view.scale * 100)}%</output>
        <button
          type="button"
          aria-label="Zoom in"
          disabled={view.scale >= MAX_SCALE}
          onClick={() => zoomCenter(STEP)}
        >
          +
        </button>
        <button
          type="button"
          disabled={view === FIT}
          onClick={() => setView(FIT)}
        >
          Fit
        </button>
      </div>
    </div>
  );
}
