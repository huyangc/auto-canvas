import { buildEndpointObjectLookup } from "@icm/derived";
import { straightTrace } from "./readability-tasks.js";
import {
  equalJsonValue,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  pinExit,
  placement,
  placementPitch,
  transformPoint,
} from "./geometry.js";
import { classifyNets, familyCompatible, mosPolarity } from "./net-roles.js";
import { devicePins } from "./placement-connectivity.js";
import { equalRcPart, seriesRcBranches } from "./series-rc-layout.js";
import type { Placement } from "./types.js";

type PlacedInstance = Instance & { placement: Placement };
const placed = (i: Instance): i is PlacedInstance => i.placement !== null;

type Branch = ReturnType<typeof seriesRcBranches>[number];

function only<T>(items: T[]) {
  return items.length === 1 ? items[0] : undefined;
}

function matchedMos(a: Instance, b: Instance) {
  return (
    familyCompatible(a, b) &&
    a.symbolVariantId === b.symbolVariantId &&
    equalJsonValue(a.netlist?.binding, b.netlist?.binding) &&
    equalJsonValue(a.netlist?.parameters, b.netlist?.parameters)
  );
}

/** Two compensation paths share a real output, but each senses a distinct
 * differential drain and drives its own output device on that side. */
function compensatedStage(doc: SchematicDocument, res: SymbolResolver) {
  const branches = seriesRcBranches(doc, res);
  if (branches.length < 2) return;
  const { pinNet, rails } = classifyNets(doc, res);
  const instances = doc.instances.filter(placed);
  if (instances.length !== doc.instances.length) return;
  const mos = instances.filter((i) => mosPolarity(i.symbolId));
  const port = (net: string | undefined) => {
    const t = only(
      (doc.netlist?.terminals ?? []).filter((t) => t.netId === net),
    );
    if (!t || t.signal || t.interfaceInstanceIds.length !== 1) return;
    return instances.find((i) => i.id === t.interfaceInstanceIds[0]);
  };
  const side = (rc: Branch) => {
    const node = rc.r.outerNet,
      output = rc.c.outerNet;
    const loads = mos.filter((i) => pinNet(i.id, "D") === node);
    if (loads.length !== 2) return;
    const input = only(
      loads.filter(
        (i) => !rails.has(pinNet(i.id, "S") ?? "") && port(pinNet(i.id, "G")),
      ),
    );
    const load = only(loads.filter((i) => rails.has(pinNet(i.id, "S") ?? "")));
    if (
      !input ||
      !load ||
      mosPolarity(input.symbolId) === mosPolarity(load.symbolId)
    )
      return;
    const driver = only(
      mos.filter(
        (i) =>
          pinNet(i.id, "G") === node &&
          pinNet(i.id, "D") === output &&
          pinNet(i.id, "S") === pinNet(load.id, "S") &&
          mosPolarity(i.symbolId) === mosPolarity(load.symbolId),
      ),
    );
    if (!driver) return;
    const inputPort = port(pinNet(input.id, "G"));
    if (!inputPort || !["port", "port-filled"].includes(inputPort.symbolId))
      return;
    return { rc, input, load, driver, inputPort };
  };
  const sides = branches.flatMap((b) => side(b) ?? []);
  const stages = [];
  for (const [index, a] of sides.entries())
    for (const b of sides.slice(index + 1)) {
      const output = a.rc.c.outerNet,
        source = pinNet(a.input.id, "S"),
        supply = pinNet(a.load.id, "S");
      if (
        !source ||
        !supply ||
        !pinNet(a.load.id, "G") ||
        output !== b.rc.c.outerNet ||
        a.rc.r.outerNet === b.rc.r.outerNet ||
        a.inputPort.id === b.inputPort.id ||
        source !== pinNet(b.input.id, "S") ||
        supply !== pinNet(b.load.id, "S") ||
        pinNet(a.load.id, "G") !== pinNet(b.load.id, "G") ||
        pinNet(a.input.id, "B") !== pinNet(b.input.id, "B") ||
        pinNet(a.load.id, "B") !== pinNet(b.load.id, "B") ||
        pinNet(a.driver.id, "B") !== pinNet(b.driver.id, "B") ||
        !matchedMos(a.input, b.input) ||
        !matchedMos(a.load, b.load) ||
        !matchedMos(a.driver, b.driver) ||
        !equalRcPart(a.rc.r, b.rc.r) ||
        !equalRcPart(a.rc.c, b.rc.c)
      )
        continue;
      // A third compensated path at this output makes ownership ambiguous.
      if (branches.filter((rc) => rc.c.outerNet === output).length !== 2)
        continue;
      // A shared tail with a third input is not a uniquely owned pair.
      if (mos.filter((i) => pinNet(i.id, "S") === source).length !== 2)
        continue;
      const tail = only(mos.filter((i) => pinNet(i.id, "D") === source));
      if (!tail || mosPolarity(tail.symbolId) !== mosPolarity(a.input.symbolId))
        continue;
      const rail = pinNet(tail.id, "S"),
        bias = pinNet(tail.id, "G");
      if (
        !rail ||
        !bias ||
        !rails.has(rail) ||
        rails.get(rail) === rails.get(supply)
      )
        continue;
      const loads = mos.filter(
        (i) => pinNet(i.id, "D") === output && i !== a.driver && i !== b.driver,
      );
      const [first, second] = loads;
      if (
        !first ||
        !second ||
        loads.length !== 2 ||
        !matchedMos(first, second) ||
        loads.some(
          (i) =>
            mosPolarity(i.symbolId) !== mosPolarity(tail.symbolId) ||
            pinNet(i.id, "S") !== rail ||
            pinNet(i.id, "G") !== bias,
        ) ||
        pinNet(first.id, "B") !== pinNet(second.id, "B")
      )
        continue;
      const outPort = port(output),
        supplyPort = port(supply),
        returnPort = port(rail);
      if (
        !outPort ||
        !supplyPort ||
        !returnPort ||
        !["port", "port-filled"].includes(outPort.symbolId)
      )
        continue;
      stages.push({
        sides: [a, b],
        loads,
        tail,
        outPort,
        supplyPort,
        returnPort,
      });
    }
  return only(stages);
}

/** Keep the order of the differential inputs. For the interchangeable
 * current sinks, monotone x assignment minimizes horizontal displacement. */
export function* flankingStagePlacements(
  doc: SchematicDocument,
  res: SymbolResolver,
) {
  const stage = compensatedStage(doc, res);
  if (!stage) return;
  const x = (i: PlacedInstance) => i.placement.position.x;
  const byX = (a: PlacedInstance, b: PlacedInstance) => x(a) - x(b);
  const sides = stage.sides.sort((a, b) => byX(a.input, b.input));
  const [leftSink, rightSink] = stage.loads.sort(byX);
  const [left, right] = sides;
  if (
    !left ||
    !right ||
    !leftSink ||
    !rightSink ||
    x(left.input) === x(right.input) ||
    x(leftSink) === x(rightSink)
  )
    return;

  const grid = doc.presentation.grid;
  const snap = (n: number) => Math.round(n / grid) * grid;
  const pin = (i: Instance, name: string) =>
    devicePins(i, res).find((p) => p.name === name);
  const orient = (i: Instance, name: string, dx: number, dy: number) => {
    const terminal = pin(i, name);
    if (!terminal) return;
    for (const rot of [0, 90, 180, 270] as const) {
      const pose = placement(0, 0, "none", rot),
        v = pinExit(terminal, pose);
      if (v.x === dx && v.y === dy) return pose;
    }
  };
  // Preserve upright MOS symbols, including the opposite-polarity dual.
  const vertical = mosPolarity(left.input.symbolId) === "nmos" ? 1 : -1;
  const loadRow = left.load.placement.position.y;
  const oldRows = sides.flatMap((s) => [
    s.load.placement.position.y,
    s.rc.r.pose.position.y,
    s.rc.c.pose.position.y,
  ]);
  const edgeRow = vertical > 0 ? Math.min(...oldRows) : Math.max(...oldRows);
  const pitch = placementPitch({ instanceCount: doc.instances.length });
  // Leave a routing channel beside each standard member and row pitch.
  const bank = snap(pitch.member) + grid,
    step = snap(pitch.row) + grid;
  const sidesHaveLocalOutput = (drawing: SchematicDocument) => {
    const index = buildEndpointObjectLookup(drawing);
    return sides.map((s, k) => {
      const driver = index.instancesById.get(s.driver.id),
        cap = index.instancesById.get(s.rc.c.instance.id);
      const input = index.instancesById.get(s.input.id);
      if (!driver?.placement || !cap?.placement || !input?.placement)
        return false;
      const sign = k === 0 ? -1 : 1;
      if (
        sign * (driver.placement.position.x - input.placement.position.x) <=
        0
      )
        return false;
      const drain = pin(driver, "D"),
        outerPin = only(
          devicePins(cap, res).filter((p) => p.name !== s.rc.c.pin.name),
        );
      if (!outerPin || !drain) return false;
      const a = transformPoint(
        outerPin.at,
        cap.placement.position,
        cap.placement,
      );
      const b = transformPoint(
        drain.at,
        driver.placement.position,
        driver.placement,
      );
      return (
        Math.abs(b.x - a.x) + Math.abs(b.y - a.y) <= 6 * grid &&
        straightTrace(
          a,
          b,
          drawing.routes.filter((r) => r.netId === s.rc.c.outerNet),
          drawing,
          res,
          index,
        )
      );
    });
  };
  if (sidesHaveLocalOutput(doc).some(Boolean)) return;
  const ports = new Set([
    ...sides.map((s) => s.inputPort.id),
    stage.outPort.id,
    stage.supplyPort.id,
    stage.returnPort.id,
  ]);
  const inputAxis = (x(left.input) + x(right.input)) / 2;
  const outputAxis = (x(left.driver) + x(right.driver)) / 2;
  const extent = sides.flatMap((s) => [x(s.input), x(s.driver), x(s.load)]);
  const center = snap((Math.max(...extent) + Math.min(...extent)) / 2);
  const toward = Math.sign(inputAxis - outputAxis) || 1;
  // Offer the old block centre and the two adjacent bays. Full routing
  // rejects seats that enter the bias divider or any other occupied area.
  for (const axis of new Set([
    center,
    snap(outputAxis + toward * bank),
    snap(inputAxis - toward * bank),
  ])) {
    const row = axis === center ? edgeRow : loadRow;
    const seats = new Map(
      doc.instances.filter(placed).map((i) => [i.id, i.placement]),
    );
    let rightColumn = axis;
    const supplyColumns: number[] = [];
    const set = (i: Instance, px: number, py: number, p: Placement) => {
      const pose = { ...p, position: { x: px, y: py } };
      seats.set(i.id, pose);
      return pose;
    };
    const y = (level: number) => row + vertical * level * step;
    for (const [k, s] of sides.entries()) {
      const sign = k === 0 ? -1 : 1,
        dx = axis + sign * bank,
        sink = k === 0 ? leftSink : rightSink;
      const inward = sign < 0 ? "horizontal" : "none",
        outward = sign < 0 ? "none" : "horizontal";
      const inputPose = placement(dx, y(3), outward),
        loadPose = placement(dx, row, inward);
      const inputDrain = pin(s.input, "D"),
        loadDrain = pin(s.load, "D");
      if (!inputDrain || !loadDrain) return;
      const channelX = transformPoint(
        inputDrain.at,
        inputPose.position,
        inputPose,
      ).x;
      const loadX = transformPoint(loadDrain.at, loadPose.position, loadPose).x;
      set(s.load, dx + channelX - loadX, row, loadPose);
      seats.set(s.input.id, inputPose);

      const r = s.rc.r,
        c = s.rc.c;
      const rPose = orient(r.instance, r.pin.name, sign, 0),
        cPose = orient(c.instance, c.pin.name, -sign, 0);
      const gate = pin(s.input, "G");
      if (!rPose || !cPose || !gate) return;
      const gateX = transformPoint(gate.at, inputPose.position, inputPose).x;
      const rInner = transformPoint(r.pin.at, rPose.position, rPose).x;
      const cInner = transformPoint(c.pin.at, cPose.position, cPose).x;
      const oldSpacing =
        Math.abs(r.pose.position.x - c.pose.position.x) +
        Math.abs(r.pose.position.y - c.pose.position.y);
      const innerGap = Math.min(
        2 * grid,
        Math.max(0, oldSpacing - Math.abs(rInner - cInner)),
      );
      const resistorX = gateX + rInner;
      set(r.instance, resistorX, y(2), rPose);
      const capPose = set(
        c.instance,
        resistorX + rInner - cInner + sign * innerGap,
        y(2),
        cPose,
      );
      // Put the capacitor's output pin on its own drain column. Leave a
      // short visible vertical stem between these two real terminal tips.
      const cap = s.rc.c.instance;
      const outerPin = only(
        devicePins(cap, res).filter((p) => p.name !== s.rc.c.pin.name),
      );
      const drain = pin(s.driver, "D"),
        sinkDrain = pin(sink, "D");
      if (!outerPin || !drain || !sinkDrain) return;
      const capTip = transformPoint(outerPin.at, capPose.position, capPose);
      const inwardPose = placement(0, 0, inward);
      const drainOffset = transformPoint(
        drain.at,
        inwardPose.position,
        inwardPose,
      );
      const sinkOffset = transformPoint(
        sinkDrain.at,
        inwardPose.position,
        inwardPose,
      );
      set(
        s.driver,
        capTip.x - drainOffset.x,
        capTip.y - drainOffset.y - vertical * 3 * grid,
        inwardPose,
      );
      set(sink, capTip.x - sinkOffset.x, y(4), inwardPose);
      const source = pin(s.driver, "S");
      if (!source) return;
      supplyColumns.push(
        capTip.x -
          drainOffset.x +
          transformPoint(source.at, inwardPose.position, inwardPose).x,
      );
      if (sign > 0) rightColumn = capTip.x;
      set(s.inputPort, gateX + sign * 3 * grid, y(3), placement(0, 0, outward));
    }
    set(stage.tail, axis, y(4), stage.tail.placement);
    // Keep each rail marker upright. Place the supply on the nearer
    // output-device source axis so the bus can enter the bar vertically.
    const singlePose = (i: PlacedInstance, dx: number, dy: number) => {
      const p = only(devicePins(i, res));
      if (!p) return;
      const v = pinExit(p, i.placement);
      return v.x === dx && v.y === dy ? i.placement : orient(i, p.name, dx, dy);
    };
    const supplyPose = singlePose(stage.supplyPort, 0, vertical);
    const returnPose = singlePose(stage.returnPort, 0, -vertical);
    const outputPose = singlePose(stage.outPort, 1, 0);
    const supplyX = supplyColumns.sort(
      (a, b) =>
        Math.abs(a - x(stage.supplyPort)) - Math.abs(b - x(stage.supplyPort)),
    )[0];
    if (supplyX === undefined || !supplyPose || !returnPose || !outputPose)
      return;
    set(stage.supplyPort, supplyX, row - vertical * snap(step / 2), supplyPose);
    set(stage.returnPort, rightColumn, y(5), returnPose);
    set(stage.outPort, 2 * axis - rightColumn - 3 * grid, y(3), outputPose);
    yield {
      seats,
      ports,
      accepts: (drawing: SchematicDocument) => {
        // The exact planner may translate the whole sheet. Its base poses,
        // including every unrelated component and both local lead axes, must survive.
        const anchor = drawing.instances[0];
        if (!anchor?.placement) return false;
        const first = seats.get(anchor.id);
        if (!first || drawing.instances.length !== seats.size) return false;
        const dx = anchor.placement.position.x - first.position.x,
          dy = anchor.placement.position.y - first.position.y;
        return (
          drawing.instances.every((i) => {
            const a = i.placement,
              b = seats.get(i.id);
            return (
              a &&
              b &&
              a.rotation === b.rotation &&
              a.mirror === b.mirror &&
              a.position.x === b.position.x + dx &&
              a.position.y === b.position.y + dy
            );
          }) && sidesHaveLocalOutput(drawing).every(Boolean)
        );
      },
    };
  }
}
