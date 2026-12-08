import type { DerivedRect, Point } from "@icm/model";

export type RoutingPin = { contact: Point; landing: Point; outward: Point };

export function canTurnAtTip(pin: RoutingPin, dx: number, dy: number): boolean {
  return (
    pin.contact.x === pin.landing.x &&
    pin.contact.y === pin.landing.y &&
    dx * pin.outward.x + dy * pin.outward.y === 0
  );
}

export function leavesPinInk(
  ink: DerivedRect,
  pins: readonly RoutingPin[] | undefined,
  from: Point,
  to: Point,
  grid: number,
): boolean {
  return (
    pins?.some(({ contact, landing, outward }) => {
      if (
        from.x !== landing.x ||
        from.y !== landing.y ||
        contact.x !== landing.x ||
        contact.y !== landing.y ||
        Math.sign(to.x - from.x) !== outward.x ||
        Math.sign(to.y - from.y) !== outward.y
      )
        return false;
      const overhang =
        outward.x > 0
          ? ink.x + ink.width - from.x
          : outward.x < 0
            ? from.x - ink.x
            : outward.y > 0
              ? ink.y + ink.height - from.y
              : from.y - ink.y;
      return overhang <= grid / 2;
    }) ?? false
  );
}
