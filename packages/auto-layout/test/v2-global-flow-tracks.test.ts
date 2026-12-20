import { expect, it } from "vitest";
import { nearby, segment, trackBands } from "../src/v2/topology-cost.js";

// Use negative positions, both sides of a band boundary, the two
// saturated buckets and runs that are longer than the entire index.
it("screens long placements without dropping close tracks or changing their order", () => {
  const line = (x: number, y: number, dx: number, dy: number) =>
    segment({ x, y }, { x: x + dx, y: y + dy }, "test", false);
  const tracks = [line(-5000, 0, 100000, 0), line(0, 60000, 0, -90000)];
  for (const x of [-5000, -20, 0, 70, 80, 160, 5010, 5040, 89000]) {
    for (const gap of [0, 10, 20, 25, 30, 80]) {
      tracks.push(line(x, x + gap, -100, 0), line(x + gap, x, 0, 120));
    }
  }
  for (const origin of [0, 10, -70]) {
    const index = trackBands<(typeof tracks)[number]>(10, {
      x: origin,
      y: origin,
    });
    const previous: typeof tracks = [];
    for (const track of tracks) {
      const close = (other: typeof track) => nearby(track, other, 10);
      expect(index.query(track).filter(close)).toEqual(previous.filter(close));
      index.insert(track);
      previous.push(track);
    }
  }
});
