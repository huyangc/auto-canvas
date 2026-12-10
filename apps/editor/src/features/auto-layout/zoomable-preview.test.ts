import { expect, it } from "vitest";
import {
  clampView,
  fittedBounds,
  panBy,
  resizeView,
  zoomAt,
} from "./zoomable-preview";

it("keeps the point under the cursor fixed while zooming", () => {
  const start = { scale: 2, x: -50, y: -20 };
  const next = zoomAt(start, 1.5, 100, 60);
  expect(next.scale).toBe(3);
  // The drawing point under (100, 60) before and after the zoom is the same.
  expect((100 - next.x) / next.scale).toBeCloseTo(
    (100 - start.x) / start.scale,
  );
  expect((60 - next.y) / next.scale).toBeCloseTo((60 - start.y) / start.scale);
});

it("clamps the scale and returns to the fitted view at 100%", () => {
  expect(zoomAt({ scale: 20, x: 0, y: 0 }, 10, 0, 0).scale).toBe(24);
  expect(zoomAt({ scale: 1.2, x: -30, y: -10 }, 0.5, 40, 40)).toEqual({
    scale: 1,
    x: 0,
    y: 0,
  });
});

it("keeps the drawing, not its letterbox, in view", () => {
  // A 100 x 100 drawing fitted into a 200 x 100 viewport: blank 50 px each side.
  const b = fittedBounds(200, 100, 100, 100);
  expect(b).toMatchObject({ left: 50, right: 150, top: 0, bottom: 100 });
  expect(panBy({ scale: 1, x: 0, y: 0 }, 30, -20, b)).toEqual({
    scale: 1,
    x: 0,
    y: 0,
  });
  // At 4x the drawing is 400 px wide, spanning x + 200 .. x + 600.
  const zoomed = { scale: 4, x: -300, y: -150 };
  expect(panBy(zoomed, 10, 5, b)).toEqual({ scale: 4, x: -290, y: -145 });
  expect(panBy(zoomed, 1000, -1000, b)).toEqual({ scale: 4, x: -200, y: -300 });
  // At 1.5x the drawing (150 px, at x + 75) is narrower than the viewport
  // and stays inside it: x within [-75, -25].
  expect(clampView({ scale: 1.5, x: 500, y: 0 }, b).x).toBe(-25);
  expect(clampView({ scale: 1.5, x: -500, y: 0 }, b).x).toBe(-75);
});

it("keeps the centred image point when the viewport resizes", () => {
  // At 4x in a 200 px wide view, x = -300 centres image-box x = 400 of 800.
  const view = { scale: 4, x: -300, y: 0 };
  const next = resizeView(
    view,
    { width: 200, height: 100 },
    { width: 100, height: 100 },
  );
  // The image box is now 400 px wide; its middle (200) is again centred.
  expect(next).toEqual({ scale: 4, x: -150, y: 0 });
});
