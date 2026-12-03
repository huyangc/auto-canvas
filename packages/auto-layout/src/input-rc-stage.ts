import {
  buildEndpointObjectLookup,
  resolveEndpointConnection,
} from "@icm/derived";
import {
  equalJsonValue,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  pinExit,
  retainsExactPlacements,
  placementPitch,
  transformPoint,
} from "./geometry.js";
import { classifyNets, mosPolarity } from "./net-roles.js";
import { devicePins } from "./placement-connectivity.js";
import { straightTrace } from "./readability-tasks.js";
import { portLeadReading } from "./port-lead-reading.js";
import {
  equalRcPart,
  hasStraightRcTrace,
  seriesRcBranches,
} from "./series-rc-layout.js";
import type { Placement } from "./types.js";

const only = <T>(a: T[]) => (a.length === 1 ? a[0] : undefined);
type Branch = ReturnType<typeof seriesRcBranches>[number];
const matches = (a: Instance, b: Instance) =>
  a.symbolId === b.symbolId &&
  a.symbolVariantId === b.symbolVariantId &&
  equalJsonValue(a.netlist?.binding, b.netlist?.binding) &&
  equalJsonValue(a.netlist?.parameters, b.netlist?.parameters);

/** A scalar input lead reaches a private RC, then a MOS gate with a
 * resistive feedback tap. Look for its peer at the same tail current source. */
export function* inputRcStagePlacements(
  doc: SchematicDocument,
  res: SymbolResolver,
) {
  const branches = seriesRcBranches(doc, res);
  if (branches.length < 2 || doc.instances.some((i) => !i.placement)) return;
  const byId = new Map(doc.instances.map((i) => [i.id, i]));
  // A base net is sufficient evidence for local ownership only when its
  // logical node is completely represented on that single scalar fragment.
  const logical = buildEndpointObjectLookup(doc).logicalNetResolution;
  const busNets = new Set<string>();
  for (const published of [
    ...(doc.netlist?.terminals ?? []),
    ...doc.connectivityEvidence,
  ]) {
    if (!("signal" in published) || !published.signal) continue;
    busNets.add(published.netId);
    for (const member of published.signal.members) busNets.add(member.netId);
  }
  const byNet = new Map(
    doc.nets.flatMap((n) => {
      const group = logical.byBaseNetId.get(n.id);
      return group?.baseNetIds.length === 1 &&
        !group.conflicts.length &&
        !busNets.has(n.id) &&
        !n.terminals.some((t) => t.memberId)
        ? [[n.id, n.terminals] as const]
        : [];
    }),
  );
  const roles = classifyNets(doc, res);
  const isRail = (net: string | undefined) =>
    !!net && byNet.has(net) && roles.rails.has(net);
  const samePinNet = (a: Instance, b: Instance, pin: string) => {
    const net = roles.pinNet(a.id, pin);
    return (
      net === roles.pinNet(b.id, pin) && (net ? byNet.has(net) : pin === "B")
    );
  };
  const side = (b: Branch) => {
    const lead = byNet.get(b.c.outerNet),
      gate = byNet.get(b.r.outerNet);
    if (
      !byNet.has(b.junction) ||
      lead?.length !== 2 ||
      gate?.length !== 3 ||
      roles.rails.has(b.r.outerNet) ||
      roles.rails.has(b.c.outerNet)
    )
      return;
    const portId = only(
      lead.filter((t) => t.instanceId !== b.c.instance.id),
    )?.instanceId;
    const port = portId && byId.get(portId);
    const terminal = only(
      (doc.netlist?.terminals ?? []).filter((t) => t.netId === b.c.outerNet),
    );
    if (
      !port ||
      !terminal ||
      terminal.signal ||
      terminal.interfaceInstanceIds.length !== 1 ||
      terminal.interfaceInstanceIds[0] !== portId ||
      !["port", "port-filled"].includes(port.symbolId)
    )
      return;
    const hostPin = only(
      gate.filter(
        (t) =>
          t.pinName === "G" &&
          mosPolarity(byId.get(t.instanceId)?.symbolId ?? ""),
      ),
    );
    const feedbackPin = only(
      gate.filter(
        (t) =>
          t.instanceId !== b.r.instance.id &&
          byId.get(t.instanceId)?.symbolId === "resistor",
      ),
    );
    const host = hostPin && byId.get(hostPin.instanceId),
      feedback = feedbackPin && byId.get(feedbackPin.instanceId);
    if (!host || !feedback || !feedbackPin) return;
    const other = only(
      devicePins(feedback, res).filter((p) => p.name !== feedbackPin.pinName),
    );
    const feedbackNet = other && roles.pinNet(feedback.id, other.name);
    const inputDrain = roles.pinNet(host.id, "D");
    if (
      !feedbackNet ||
      !byNet.has(feedbackNet) ||
      !inputDrain ||
      !byNet.has(inputDrain) ||
      roles.rails.has(feedbackNet)
    )
      return;
    const folded = only(
      doc.instances.filter(
        (i) =>
          mosPolarity(i.symbolId) &&
          roles.pinNet(i.id, "S") === inputDrain &&
          roles.pinNet(i.id, "D") === feedbackNet,
      ),
    );
    if (!folded) return;
    return {
      b,
      port,
      host,
      feedback,
      feedbackPin,
      feedbackNet,
      inputDrain,
      folded,
    };
  };
  type Side = NonNullable<ReturnType<typeof side>>;
  const bySource = new Map<string, Side[]>();
  for (const branch of branches) {
    const candidate = side(branch);
    if (!candidate) continue;
    const source = roles.pinNet(candidate.host.id, "S");
    if (!source || roles.rails.has(source)) continue;
    const group = bySource.get(source);
    if (group) group.push(candidate);
    else bySource.set(source, [candidate]);
  }
  // One proposal is enough for this pass. Count only complete stages;
  // a passive chain or an unmatched input on another net cannot own this pair.
  const stage = only(
    [...bySource].flatMap(([source, group]) => {
      if (group.length !== 2) return [];
      const [a, b] = group;
      if (
        !a ||
        !b ||
        !samePinNet(a.host, b.host, "B") ||
        a.port === b.port ||
        a.host === b.host ||
        a.feedback === b.feedback ||
        a.folded === b.folded ||
        a.inputDrain === b.inputDrain ||
        a.feedbackNet === b.feedbackNet ||
        !matches(a.folded, b.folded) ||
        !samePinNet(a.folded, b.folded, "G") ||
        !matches(a.host, b.host) ||
        !matches(a.feedback, b.feedback) ||
        !equalRcPart(a.b.r, b.b.r) ||
        !equalRcPart(a.b.c, b.b.c)
      )
        return [];
      const tailPins = byNet.get(source);
      if (tailPins?.length !== 3) return [];
      const tailPin = only(
        tailPins.filter(
          (t) => t.instanceId !== a.host.id && t.instanceId !== b.host.id,
        ),
      );
      const tail = tailPin && byId.get(tailPin.instanceId);
      if (!tail || tail.symbolId !== "current-source") return [];
      if (
        !devicePins(tail, res).some((p) =>
          isRail(roles.pinNet(tail.id, p.name)),
        )
      )
        return [];

      return [{ source, a, b, tailPin: tailPin!, tail }];
    }),
  );
  if (!stage) return;
  const { source, a, b, tailPin, tail } = stage;
  const grid = doc.presentation.grid;
  const xy = (i: Instance) => i.placement!.position;
  const snap = (v: number) => Math.round(v / grid) * grid;
  const pitch = placementPitch({ instanceCount: doc.instances.length });
  const half = snap(pitch.column / 2),
    sideRoom = snap(pitch.row / 2);
  const sides = [a, b].sort((l, r) => xy(l.host).x - xy(r.host).x);
  const [left, right] = sides as [typeof a, typeof b];
  const axis = snap((xy(left.host).x + xy(right.host).x) / 2);
  const y = xy(left.host).y,
    vertical = Math.sign(xy(tail).y - y);
  if (
    !vertical ||
    xy(left.host).y !== xy(right.host).y ||
    xy(right.host).x - xy(left.host).x <= 2 * half ||
    xy(tail).x !== axis
  )
    return;
  const row = y - vertical * sideRoom;
  const seats = new Map(doc.instances.map((i) => [i.id, i.placement!]));
  const set = (
    i: Instance,
    x: number,
    y: number,
    pose: Placement = i.placement!,
  ) => seats.set(i.id, { ...pose, position: { x, y } });
  function orient(i: Instance, pin: string, dx: number, dy: number) {
    const p = devicePins(i, res).find((p) => p.name === pin);
    if (!p) return;
    for (const rotation of [0, 90, 180, 270] as const) {
      const pose = { ...i.placement!, rotation };
      const v = pinExit(p, pose);
      if (v.x === dx && v.y === dy) return pose;
    }
  }
  const ports = new Set<string>();
  for (const [k, s] of sides.entries()) {
    const sign = k === 0 ? -1 : 1,
      x = axis + sign * half,
      gateX = x + sign * sideRoom;
    const gate = devicePins(s.host, res).find((p) => p.name === "G");
    if (!gate || pinExit(gate, s.host.placement!).x !== sign) return;
    const { r, c } = s.b;
    const rPose = orient(r.instance, r.pin.name, 0, vertical);
    const cPose = orient(c.instance, c.pin.name, 0, -vertical);
    const fPose = orient(s.feedback, s.feedbackPin.pinName, -sign, 0);
    const portPin = only(devicePins(s.port, res));
    const pPose = portPin && orient(s.port, portPin.name, 0, -vertical);
    const other = (part: typeof r) =>
      only(
        devicePins(part.instance, res).filter((p) => p.name !== part.pin.name),
      );
    const rOuter = other(r),
      cOuter = other(c);
    if (!rPose || !cPose || !fPose || !portPin || !pPose || !rOuter || !cOuter)
      return;
    const offset = (p: typeof gate, pose: Placement) =>
      transformPoint(p.at, { x: 0, y: 0 }, pose);
    const gateY = row + offset(gate, s.host.placement!).y;
    const rY = gateY - offset(rOuter, rPose).y;
    const dist =
      Math.abs(xy(r.instance).x - xy(c.instance).x) +
      Math.abs(xy(r.instance).y - xy(c.instance).y);
    const cY = rY + vertical * dist;
    set(s.host, x, row);
    set(r.instance, gateX, rY, rPose);
    set(c.instance, gateX, cY, cPose);
    set(
      s.port,
      gateX,
      cY + offset(cOuter, cPose).y + vertical * grid - offset(portPin, pPose).y,
      pPose,
    );
    set(s.feedback, gateX + sign * sideRoom, gateY, fPose);
    ports.add(s.port.id);
  }
  set(tail, axis, row + vertical * (half + grid));
  // A gate bias belongs to this stage when it exclusively drives the folded
  // pair or its matched rail-fed loads at the two input drains.
  const directLoad = (s: Side) =>
    only(
      doc.instances.filter(
        (i) =>
          mosPolarity(i.symbolId) === mosPolarity(s.folded.symbolId) &&
          roles.pinNet(i.id, "D") === s.inputDrain &&
          isRail(roles.pinNet(i.id, "S")),
      ),
    );
  const gatePairs = [[a.folded.id, b.folded.id]];
  const loadA = directLoad(a),
    loadB = directLoad(b);
  if (
    loadA &&
    loadB &&
    matches(loadA, loadB) &&
    samePinNet(loadA, loadB, "S") &&
    samePinNet(loadA, loadB, "B")
  )
    gatePairs.push([loadA.id, loadB.id]);
  // A bias marker directly behind a gate's host body cannot reach that
  // same-facing pin along its forward ray. Keep the marker in its original
  // station and try an exit on the outside of this input group.
  for (const terminal of doc.netlist?.terminals ?? []) {
    const id = only(terminal.interfaceInstanceIds),
      p = id && byId.get(id);
    if (
      !p ||
      !["port", "port-filled"].includes(p.symbolId) ||
      terminal.signal ||
      logical.byBaseNetId.get(terminal.netId)?.formalTerminalIds.length !== 1 ||
      ports.has(p.id)
    )
      continue;
    const group = byNet
      .get(terminal.netId)
      ?.filter((t) => t.instanceId !== p.id);
    if (
      group?.length !== 2 ||
      !gatePairs.some((pair) =>
        pair.every((id) =>
          group.some((t) => t.instanceId === id && t.pinName === "G"),
        ),
      )
    )
      continue;
    const pin = only(devicePins(p, res));
    if (!pin) continue;
    const dir = pinExit(pin, p.placement!);
    if (!dir.x) continue;
    const at = transformPoint(pin.at, xy(p), p.placement!);
    const blocked = group.some((t) => {
      const i = byId.get(t.instanceId),
        g = i && devicePins(i, res).find((p) => p.name === "G");
      if (
        !i ||
        !g ||
        !mosPolarity(i.symbolId) ||
        pinExit(g, i.placement!).x !== dir.x
      )
        return false;
      const tip = transformPoint(g.at, xy(i), i.placement!);
      return (
        at.y === tip.y &&
        xy(i).y === at.y &&
        (xy(i).x - at.x) * dir.x > 0 &&
        (tip.x - xy(i).x) * dir.x > 0 &&
        Math.abs(tip.x - at.x) <= sideRoom
      );
    });
    const turn = blocked && orient(p, pin.name, 0, Math.sign(at.y - row));
    if (turn) {
      seats.set(p.id, turn);
      ports.add(p.id);
    }
  }
  yield {
    seats,
    ports,
    accepts: (drawing: SchematicDocument) => {
      if (!retainsExactPlacements(drawing, seats)) return false;
      const lookup = buildEndpointObjectLookup(drawing);
      const pairs = seriesRcBranches(drawing, res);
      if (
        !sides.every((s) => {
          const pair = pairs.find((p) => p.junction === s.b.junction);
          return pair && hasStraightRcTrace(drawing, res, pair, lookup);
        })
      )
        return false;
      const tip = (instanceId: string, pinName: string) =>
        resolveEndpointConnection(
          drawing,
          res,
          { kind: "terminal", instanceId, pinName },
          lookup,
        )?.contactPoint;
      const tailTip = tip(tail.id, tailPin.pinName);
      if (!tailTip) return false;
      const sourceRoutes = drawing.routes.filter((r) => r.netId === source);
      return sides.every((s) => {
        const start = tip(s.host.id, "S");
        if (!start) return false;
        const tee = { x: tailTip.x, y: start.y };
        const sourceDistance =
          Math.abs(start.x - tailTip.x) + Math.abs(start.y - tailTip.y);
        const priorSource = resolveEndpointConnection(doc, res, {
          kind: "terminal",
          instanceId: s.host.id,
          pinName: "S",
        })?.contactPoint;
        const priorTail = resolveEndpointConnection(doc, res, {
          kind: "terminal",
          instanceId: tail.id,
          pinName: tailPin.pinName,
        })?.contactPoint;
        if (
          !priorSource ||
          !priorTail ||
          sourceDistance >=
            Math.abs(priorSource.x - priorTail.x) +
              Math.abs(priorSource.y - priorTail.y) ||
          !straightTrace(start, tee, sourceRoutes, drawing, res, lookup) ||
          !straightTrace(tee, tailTip, sourceRoutes, drawing, res, lookup)
        )
          return false;

        const lead = portLeadReading(drawing, res, s.b.c.outerNet, s.port.id);
        const other = only(
          devicePins(s.b.r.instance, res).filter(
            (p) => p.name !== s.b.r.pin.name,
          ),
        );
        const a = other && tip(s.b.r.instance.id, other.name),
          b = tip(s.host.id, "G");
        return (
          !!lead?.facing &&
          !lead.bends &&
          lead.length <= grid &&
          !!a &&
          !!b &&
          Math.abs(a.x - b.x) + Math.abs(a.y - b.y) <= half &&
          straightTrace(
            a,
            b,
            drawing.routes.filter((r) => r.netId === s.b.r.outerNet),
            drawing,
            res,
            lookup,
          )
        );
      });
    },
  };
}
