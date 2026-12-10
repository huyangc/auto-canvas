import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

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

/**
 * The view after the viewport resizes: the drawing point at the centre of
 * the view stays there. Each Bounds is the fitted drawing in its viewport.
 */
export function resizeView(view: View, before: Bounds, after: Bounds): View {
  const keep = (
    offset: number,
    from: [number, number, number],
    to: [number, number, number],
  ) => {
    const [size, lo, hi] = from;
    const [nextSize, nextLo, nextHi] = to;
    if (hi <= lo) return offset;
    // Fraction of the drawing at the centre of the old view.
    const t = (size / 2 - offset - lo * view.scale) / ((hi - lo) * view.scale);
    return (
      nextSize / 2 - nextLo * view.scale - t * (nextHi - nextLo) * view.scale
    );
  };
  return {
    ...view,
    x: keep(
      view.x,
      [before.width, before.left, before.right],
      [after.width, after.left, after.right],
    ),
    y: keep(
      view.y,
      [before.height, before.top, before.bottom],
      [after.height, after.top, after.bottom],
    ),
  };
}

/** The viewBox size of an SVG data URL, or undefined. */
export function svgViewBox(src: string): [number, number] | undefined {
  const comma = src.indexOf(",");
  if (!src.startsWith("data:image/svg+xml") || comma < 0) return undefined;
  let text: string;
  try {
    text = decodeURIComponent(src.slice(comma + 1));
  } catch {
    return undefined;
  }
  const match = /<svg\b[^>]*\bviewBox="([^"]+)"/u.exec(text);
  const parts = match?.[1]
    ?.trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (!parts || parts.length !== 4) return undefined;
  const [, , width, height] = parts as [number, number, number, number];
  return width > 0 && height > 0 ? [width, height] : undefined;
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

  const loadedRef = useRef(() => {});

  const viewBox = useMemo(() => svgViewBox(src), [src]);
  const viewBoxRef = useRef(viewBox);
  viewBoxRef.current = viewBox;

  function bounds(): Bounds {
    const el = box.current;
    const img = el?.querySelector("img");
    // The rendered SVG has a viewBox and no width or height; browsers differ
    // in the natural size they report for it.
    const [w, h] = viewBoxRef.current ?? [
      img?.naturalWidth ?? 0,
      img?.naturalHeight ?? 0,
    ];
    return fittedBounds(el?.clientWidth ?? 0, el?.clientHeight ?? 0, w, h);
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
    let last = bounds();
    // The drawing's fitted box is known only once the image has loaded.
    loadedRef.current = () => {
      last = bounds();
    };
    const observer = new ResizeObserver(() => {
      const b = bounds();
      const before = last;
      last = b;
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
        event.clientX - rect.left - el.clientLeft,
        event.clientY - rect.top - el.clientTop,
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
        gesture.clientX - rect.left - el.clientLeft,
        gesture.clientY - rect.top - el.clientTop,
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

  function endDrag(event: ReactPointerEvent) {
    if (drag.current?.id === event.pointerId) drag.current = null;
  }

  const atMin = view.scale <= MIN_SCALE;
  const atMax = view.scale >= MAX_SCALE;
  return (
    <div className="zoomable-preview">
      <div
        ref={box}
        className="zoomable-preview-viewport"
        data-zoomed={view.scale > 1 || undefined}
        tabIndex={0}
        role="group"
        aria-label={`${alt}: arrow keys pan when zoomed`}
        title="Ctrl/⌘ + scroll or a trackpad pinch zooms (on a touch screen use + and −); drag to pan, double-click to fit"
        onKeyDown={(event) => {
          const step = PAN_KEYS[event.key];
          // Modified arrows keep their browser meaning (Cmd+Up scrolls).
          if (
            !step ||
            view.scale <= MIN_SCALE ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.shiftKey
          )
            return;
          event.preventDefault();
          pan(step[0] * 40, step[1] * 40);
        }}
        onPointerDown={(event) => {
          // One pointer owns a drag; a second touch neither takes it over
          // nor ends it.
          if (event.button !== 0 || view.scale <= MIN_SCALE || drag.current)
            return;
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
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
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
            loadedRef.current();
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
        {/* aria-disabled rather than disabled: a control that becomes
            unavailable keeps keyboard focus. */}
        <button
          type="button"
          aria-label="Zoom out"
          aria-disabled={atMin}
          onClick={() => !atMin && zoomCenter(1 / STEP)}
        >
          −
        </button>
        <output aria-live="polite">{Math.round(view.scale * 100)}%</output>
        <button
          type="button"
          aria-label="Zoom in"
          aria-disabled={atMax}
          onClick={() => !atMax && zoomCenter(STEP)}
        >
          +
        </button>
        <button
          type="button"
          aria-disabled={atMin}
          onClick={() => setView(FIT)}
        >
          Fit
        </button>
      </div>
    </div>
  );
}
