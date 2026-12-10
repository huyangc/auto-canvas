import { expect, it } from "vitest";
import { panBy, zoomAt } from "./zoomable-preview";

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

it("keeps the fitted view still and a zoomed image covering the viewport", () => {
  expect(panBy({ scale: 1, x: 0, y: 0 }, 30, -20, 200, 100)).toEqual({
    scale: 1,
    x: 0,
    y: 0,
  });
  const zoomed = { scale: 2, x: -50, y: -20 };
  expect(panBy(zoomed, 10, 5, 200, 100)).toEqual({ scale: 2, x: -40, y: -15 });
  expect(panBy(zoomed, 500, -500, 200, 100)).toEqual({
    scale: 2,
    x: 0,
    y: -100,
  });
});
