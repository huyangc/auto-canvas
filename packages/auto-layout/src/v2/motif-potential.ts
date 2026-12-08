import type { Instance } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { netLevels } from "../layered.js";
import type { NetRoles } from "../net-roles.js";
import { compareIds } from "../recognize.js";
import { conductingPinsV2 } from "./energy-device-roles.js";
import { deriveRailAwareChannels } from "./energy-helpers.js";

export function computeTopologicalPotentialRanks(
  devices: Instance[],
  resolver: SymbolResolver,
  logicalRoles: NetRoles,
  effectiveRails: ReadonlyMap<string, "supply" | "ground">,
  passSwitchIds: ReadonlySet<string>,
): Map<string, number> {
  const baseLevels = netLevels(devices, resolver, logicalRoles).nets;
  const rank = new Map<string, number>();
  const channels = deriveRailAwareChannels(
    devices,
    resolver,
    logicalRoles,
    effectiveRails,
    passSwitchIds,
  );
  const edges = new Map<string, Set<string>>();
  const undirected = new Map<string, Set<string>>();
  const addUndir = (a: string, b: string) => {
    const sa = undirected.get(a) ?? new Set<string>();
    sa.add(b);
    undirected.set(a, sa);
  };

  for (const [netId, kind] of effectiveRails) {
    if (kind === "supply") rank.set(netId, 0);
  }
  const addDir = (hi: string, lo: string) => {
    if (hi === lo) return;
    if (effectiveRails.get(hi) === "ground") return;
    if (effectiveRails.get(lo) === "supply") return;
    const set = edges.get(hi) ?? new Set<string>();
    set.add(lo);
    edges.set(hi, set);
  };

  const pendingPassives: { netA: string; netB: string }[] = [];
  for (const d of devices) {
    if (passSwitchIds.has(d.id)) continue;
    const ch = channels.get(d.id);
    if (ch?.length === 2) {
      const hi = logicalRoles.pinNet(d.id, ch[0]!);
      const lo = logicalRoles.pinNet(d.id, ch[1]!);
      if (hi && lo) {
        addDir(hi, lo);
        addUndir(hi, lo);
        addUndir(lo, hi);
      }
      continue;
    }
    const cond = conductingPinsV2(d, resolver);
    if (cond.length === 2) {
      const na = logicalRoles.pinNet(d.id, cond[0]!.name);
      const nb = logicalRoles.pinNet(d.id, cond[1]!.name);
      if (na && nb && na !== nb) {
        addUndir(na, nb);
        addUndir(nb, na);
        pendingPassives.push({ netA: na, netB: nb });
      }
    }
  }

  // Compute hop distance from supply & ground for orienting series column passives
  const bfsFrom = (starts: string[]) => {
    const dist = new Map<string, number>();
    const q = [...starts];
    for (const s of starts) dist.set(s, 0);
    while (q.length > 0) {
      const cur = q.shift()!;
      const cd = dist.get(cur)!;
      for (const nb of [...(undirected.get(cur) ?? [])].sort(compareIds)) {
        if (!dist.has(nb)) {
          dist.set(nb, cd + 1);
          q.push(nb);
        }
      }
    }
    return dist;
  };
  const supplyStarts = [...effectiveRails.entries()]
    .filter(([, k]) => k === "supply")
    .map(([n]) => n);
  const groundStarts = [...effectiveRails.entries()]
    .filter(([, k]) => k === "ground")
    .map(([n]) => n);
  const dSupply = bfsFrom(supplyStarts);
  const dGround = bfsFrom(groundStarts);

  for (const { netA, netB } of pendingPassives) {
    const sA = dSupply.get(netA) ?? Infinity;
    const sB = dSupply.get(netB) ?? Infinity;
    const gA = dGround.get(netA) ?? Infinity;
    const gB = dGround.get(netB) ?? Infinity;
    if (sA < sB && gB <= gA) addDir(netA, netB);
    else if (sB < sA && gA <= gB) addDir(netB, netA);
  }

  // Longest acyclic path relaxation bounded to prevent cycle divergence
  const allNets = [...new Set([...undirected.keys(), ...edges.keys()])].sort(
    compareIds,
  );
  const maxRankCap = Math.max(8, allNets.length + 2);
  for (let pass = 0; pass < allNets.length; pass++) {
    let changed = false;
    for (const u of allNets) {
      const ru = rank.get(u);
      if (ru === undefined || ru >= maxRankCap) continue;
      for (const v of [...(edges.get(u) ?? [])].sort(compareIds)) {
        if (effectiveRails.get(v) === "ground") continue;
        const cand = ru + 1;
        const prev = rank.get(v);
        if (prev === undefined || (cand > prev && cand <= maxRankCap)) {
          rank.set(v, cand);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  const maxActiveRank = Math.max(
    1,
    ...[...rank.values()].filter((v) => v < maxRankCap),
  );
  for (const [netId, kind] of effectiveRails) {
    if (kind === "ground") rank.set(netId, maxActiveRank + 2);
  }
  for (const [netId, lvl] of baseLevels) {
    if (!rank.has(netId)) rank.set(netId, lvl);
  }
  return rank;
}
