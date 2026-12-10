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

/**
 * A fitted image the user can inspect: wheel or the buttons zoom, dragging
 * pans, a double-click or Fit returns to the whole drawing.
 */
export function ZoomablePreview({ src, alt }: { src: string; alt: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(FIT);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);

  useEffect(() => setView(FIT), [src]);

  // React's wheel listener is passive, so it cannot keep the dialog from
  // scrolling while the preview zooms.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      const rect = el!.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * 0.0015);
      setView((v) =>
        zoomAt(v, factor, event.clientX - rect.left, event.clientY - rect.top),
      );
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  function zoomCenter(factor: number) {
    const el = box.current;
    setView((v) =>
      zoomAt(
        v,
        factor,
        (el?.clientWidth ?? 0) / 2,
        (el?.clientHeight ?? 0) / 2,
      ),
    );
  }

  return (
    <div className="zoomable-preview">
      <div
        ref={box}
        className="zoomable-preview-viewport"
        data-zoomed={view.scale > 1 || undefined}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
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
          setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onDoubleClick={() => setView(FIT)}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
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
