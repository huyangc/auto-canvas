import type { SymbolResolver } from "@icm/symbols";
import { alignmentFamily } from "../aligned-moves.js";
import { parallelAttachments } from "../stages.js";
import { measurePlacementProxyV2 } from "./placer-scoring.js";
import {
  type Anchor,
  type End,
  type Graph,
  type Part,
  straightGroups,
  terminals,
  marker,
  difference,
  from,
  length,
  other,
  same,
} from "./topology-graph.js";
import type { CompiledCircuitIR, PlacementCandidateV2 } from "./types.js";

type Parts = Graph["parts"];

function cascadeRows(graph: Graph, seed: PlacementCandidateV2) {
  const { parts } = graph;
  const rows = new Map<string, string[]>();
  for (const id of seed.alignedStageRowIds ?? []) {
    const part = parts.get(id);
    if (!part) continue;
    const k = JSON.stringify([
      alignmentFamily(part.instance.symbolId),
      part.at.position.y,
    ]);
    const group = rows.get(k) ?? [];
    group.push(id);
    rows.set(k, group);
  }
  // Preserve an established horizontal chain, including the ports and
  // other elements already on its baseline. A folded return can initially
  // share Y with the signal path without being part of a straight chain.
  const lines = straightGroups(graph, "y");
  const horizontal = new Map<number, string[]>();
  for (const [id, part] of parts) {
    const pins = [...part.pins.values()];
    if (
      !pins.length ||
      pins.some((p) => !p.outward.x || p.y !== part.at.position.y)
    )
      continue;
    const y = part.at.position.y;
    const group = horizontal.get(y) ?? [];
    group.push(id);
    horizontal.set(y, group);
  }
  const aligned = [...rows.values()].filter((group) => group.length > 1);
  for (const group of horizontal.values()) {
    const count = new Map<Set<Anchor>, number>();
    for (const id of group) {
      const line = lines.get(id),
        part = parts.get(id);
      if (!line || !part || marker(part)) continue;
      const size = (count.get(line) ?? 0) + 1;
      if (size >= 3) {
        aligned.push(group);
        break;
      }
      count.set(line, size);
    }
  }
  return aligned;
}

function pinX(part: Part | undefined, side: "source" | "drain") {
  const name = part?.instance.channel?.[side];
  return name ? part?.pins.get(name)?.x : undefined;
}

// Check the common-source contact of the mirrored pair.
// The scoring tolerance for near-symmetry can otherwise let a centred tail
// slide off the exact current path.
function tailAxes(ir: CompiledCircuitIR, parts: Parts) {
  const axes: ((after: Parts) => boolean)[] = [];
  for (const { symmetry } of ir.stages) {
    if (!symmetry) continue;
    for (const [a, b] of symmetry.pairs) {
      const source = (id: string) => {
        const pin = ir.instances.get(id)?.channel?.source;
        return pin && ir.logicalRoles.pinNet(id, pin);
      };
      const net = source(a);
      if (!net || source(b) !== net) continue;
      for (const id of symmetry.axis) {
        const pin = ir.instances.get(id)?.channel?.drain;
        if (!pin || ir.logicalRoles.pinNet(id, pin) !== net) continue;
        const aligned = (p: Parts) => {
          const left = pinX(p.get(a), "source"),
            right = pinX(p.get(b), "source"),
            tail = pinX(p.get(id), "drain");
          return (
            left !== undefined &&
            right !== undefined &&
            left !== right &&
            tail !== undefined &&
            left + right === 2 * tail &&
            pinX(p.get(id), "source") === tail
          );
        };
        if (aligned(parts)) axes.push(aligned);
      }
    }
  }
  return axes;
}

// A stem may run to a second junction. Identify each side by the pins
// reached without crossing the centre, not by the junction's coordinates.
// Pin identity matters here because graph.incident indexes a whole device.
function branchPins(graph: Graph, centre: End, first: End) {
  const seen = new Set([centre, first]);
  const pending = [first];
  const pins: string[] = [];
  for (const end of pending) {
    if (end.outward) pins.push(JSON.stringify([end.id, end.name]));
    for (const link of graph.incident.get(end.id) ?? []) {
      const next =
        link.a === end ? link.b : link.b === end ? link.a : undefined;
      if (!next || seen.has(next)) continue;
      seen.add(next);
      pending.push(next);
    }
  }
  return JSON.stringify(pins.sort());
}

// Preserve the axis and stem. The two reflected arms can trade sides.
function centred(graph: Graph) {
  const ids = new Map<string, number>();
  for (const tap of graph.taps.values()) {
    const links = graph.incident.get(tap);
    if (links?.length !== 3) continue;
    const paths = links.map((l) => from(l, tap));
    for (const [i, stem] of links.entries()) {
      const path = paths[i],
        left = paths[(i + 1) % 3],
        right = paths[(i + 2) % 3];
      if (!path || !left || !right || left.line.length !== right.line.length)
        continue;
      const across = tap.x === path.next.x ? "x" : "y",
        along = other(across);
      if (left.next[along] !== tap[along] || right.next[along] !== tap[along])
        continue;
      if (
        left.line.every((p, j) => {
          const q = right.line[j];
          return (
            q &&
            p[along] === q[along] &&
            p[across] + q[across] === 2 * tap[across]
          );
        })
      ) {
        const pins = (end: End) => branchPins(graph, path.start, end);
        const key = JSON.stringify([
          stem.tree.netId,
          across,
          path.end.outward ? [path.end.id, path.end.name] : null,
          pins(path.end),
          [pins(left.end), pins(right.end)].sort(),
        ]);
        ids.set(key, (ids.get(key) ?? 0) + 1);
        break;
      }
    }
  }
  return ids;
}

// An input can stay horizontal at the edge while a tap turns the
// connection into the receiving block. Follow the straight run through
// junctions to keep a previously aligned signal interface intact.
function straightHost(graph: Graph, id: string) {
  const [first] = graph.incident.get(id) ?? [];
  if (!first) return;
  const pin = from(first, id).start;
  if (!pin.outward) return;
  const axis = pin.outward.x ? "x" : "y",
    across = other(axis);
  const direction = pin.outward[axis];
  let current: Anchor = id;
  // Each step advances strictly along the port's outward normal.
  for (;;) {
    const link = graph.incident.get(current)?.find((lead) => {
      if (lead.line.length !== 2) return false;
      const { start, end } = from(lead, current);
      return (
        start[across] === end[across] &&
        (end[axis] - start[axis]) * direction > 0
      );
    });
    if (!link) return;
    const { end } = from(link, current);
    if (end.outward) {
      const host = graph.parts.get(end.id)?.instance;
      if (
        !host ||
        (host.kind !== "block" && host.channel?.gate !== end.name) ||
        end.outward[axis] !== -direction
      )
        return;
      return JSON.stringify([end.id, end.name]);
    }
    current = end.id;
  }
}

function entrances(ir: CompiledCircuitIR, graph: Graph) {
  const receiving = new Set(
    ir.flowPairs.map(({ aId, bId, sign }) => (sign === 1 ? bId : aId)),
  );
  const guards: ((next: Graph) => boolean)[] = [];
  const arms = centred(graph);
  if (arms.size)
    guards.push((next) => {
      const kept = centred(next);
      return [...arms].every(([key, n]) => (kept.get(key) ?? 0) >= n);
    });
  for (const [id, part] of graph.parts) {
    const leads = graph.incident.get(id);
    if (!leads) continue;
    const { channel, kind } = part.instance;
    if (channel && receiving.has(id)) {
      const straight = (other: Graph) =>
        other.incident
          .get(id)
          ?.some(
            (l) =>
              l.line.length === 2 && from(l, id).start.name === channel.gate,
          ) ?? false;
      if (straight(graph)) guards.push(straight);
    }
    if (kind !== "port" || leads.length !== 1) continue;
    const [lead] = leads;
    if (!lead) continue;
    const net = ir.nets.get(lead.tree.netId);
    if (!net || net.isRail) continue;
    const { start, next: step } = from(lead, id);
    const aligned = straightHost(graph, id);
    if (aligned) guards.push((other) => straightHost(other, id) === aligned);
    const reserve = Math.min(2 * ir.grid, length(start, step));
    const horizontal =
      (net.role === "input" || net.role === "output") && start.y === step.y;
    guards.push((other) => {
      const [link] = other.incident.get(id) ?? [];
      if (!link) return false;
      const entry = from(link, id);
      return (
        (!horizontal || entry.start.y === entry.next.y) &&
        length(entry.start, entry.next) >= reserve
      );
    });
  }
  return guards;
}

// Inversion counts treat a tie as legal. Keep a signal interface
// that was strictly outside its receivers on that side, even when a
// vertical stack would remove the last turn.
function signalSides(ir: CompiledCircuitIR, graph: Graph) {
  const guards: ((parts: Parts) => boolean)[] = [];
  for (const [tree, leads] of graph.trees) {
    const role = ir.nets.get(tree.netId)?.role;
    if (role !== "input" && role !== "output") continue;
    const pins = terminals(leads);
    const isInterface = (id: string) =>
      graph.parts.get(id)?.instance.kind === "port" ||
      (role === "input" && ir.forwardRanks.get(id) === -1);
    const peers = pins.filter((p) => !isInterface(p.id));
    if (!peers.length) continue;
    for (const pin of pins) {
      if (!isInterface(pin.id)) continue;
      const sign = role === "input" ? 1 : -1;
      const outside = (parts: Parts) => {
        const x = parts.get(pin.id)?.pins.get(pin.name)?.x;
        return (
          x !== undefined &&
          peers.every((p) => {
            const otherX = parts.get(p.id)?.pins.get(p.name)?.x;
            return otherX !== undefined && (otherX - x) * sign > 0;
          })
        );
      };
      if (outside(graph.parts)) guards.push(outside);
    }
  }
  return guards;
}

export function constraints(
  ir: CompiledCircuitIR,
  graph: Graph,
  seed: PlacementCandidateV2,
  resolver: SymbolResolver,
) {
  const loads = parallelAttachments(ir.cleaned.instances, resolver, ir.roles)
    .filter(
      ({ host, device }) =>
        graph.parts.has(host.id) && graph.parts.has(device.id),
    )
    .map(({ host, device }) => [host.id, device.id] as const);
  const rows = cascadeRows(graph, seed);
  const tails = tailAxes(ir, graph.parts);
  const pins = entrances(ir, graph);
  const ordered = signalSides(ir, graph);
  for (const [id, { instance, pins }] of graph.parts) {
    if (instance.kind !== "passive" || !instance.conductingChannel) continue;
    const [a, b] = instance.conductingChannel;
    const first = pins.get(a),
      second = pins.get(b);
    if (!first || !second || first.x !== second.x || first.y === second.y)
      continue;
    const sign = Math.sign(first.y - second.y);
    ordered.push((parts) => {
      const p = parts.get(id)?.pins,
        x = p?.get(a),
        y = p?.get(b);
      return !!x && !!y && Math.sign(x.y - y.y) === sign;
    });
  }
  const pitch = (parts: Parts, a: string, b: string) => {
    const left = parts.get(a),
      right = parts.get(b);
    return left && right && difference(left.at.position, right.at.position);
  };
  const pitches = loads.map(([a, b]) => ({
    a,
    b,
    original: pitch(graph.parts, a, b),
  }));
  const placement = (after: Parts) => {
    for (const { a, b, original } of pitches) {
      const moved = pitch(after, a, b);
      if (!original || !moved || !same(original, moved)) return false;
    }
    for (const row of rows) {
      const [first] = row;
      if (first === undefined) continue;
      const y = after.get(first)?.at.position.y;
      if (
        y === undefined ||
        row.some((id) => after.get(id)?.at.position.y !== y)
      )
        return false;
    }
    return ordered.every((ok) => ok(after)) && tails.every((ok) => ok(after));
  };
  return {
    loads,
    rows,
    placement,
    leads: (after: Graph) => pins.every((ok) => ok(after)),
  };
}

export type Constraints = ReturnType<typeof constraints>;

// Reuse the placer's own structure estimates for uphill pruning. Keep
// this cache local to one call, after the cheap route filters have passed.
export function preservesStructure(
  ir: CompiledCircuitIR,
  seed: PlacementCandidateV2,
  stop: () => boolean,
) {
  const known = new WeakMap<Parts, number[]>();
  function values(parts: Parts) {
    const old = known.get(parts);
    if (old) return old;
    const placements = new Map([...parts].map(([id, p]) => [id, p.at]));
    const m = measurePlacementProxyV2(ir, placements, seed.localRailClusters);
    const scores = [
      m.potInv,
      m.oriViol,
      m.symViol,
      m.brokenStacks,
      m.flowInv,
      m.unalignedMir,
    ];
    known.set(parts, scores);
    return scores;
  }
  return (before: Parts, after: Parts) => {
    if (stop()) return false;
    const prior = values(before);
    if (stop()) return false;
    return values(after).every((n, i) => n <= (prior[i] ?? -Infinity));
  };
}
