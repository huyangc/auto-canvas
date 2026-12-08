import { compareIds } from "../recognize.js";

type Pair = [string, string];

export interface TailSubpairsV2 {
  /** Tail followed by the two devices fed by its drain. */
  first: readonly [string, string, string];
  second: readonly [string, string, string];
}

export interface TailChannelV2 {
  id: string;
  polarity: "n" | "p";
  source: string | undefined;
  drain: string | undefined;
  gate: string | undefined;
}

/** Recognize the two branches of a differential tail steering stage. */
export function groupTailSubpairsV2(
  pairs: readonly Pair[],
  channels: readonly TailChannelV2[],
  isRail: (net: string) => boolean,
): { pairs: Pair[]; tailSubpairs: TailSubpairsV2[] } {
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  const partner = new Map(
    pairs.flatMap(
      ([a, b]) =>
        [
          [a, b],
          [b, a],
        ] as const,
    ),
  );
  type NetIndex = Map<string, TailChannelV2[]>;
  const indexNets = (pin: "source" | "drain"): NetIndex => {
    const indexed: NetIndex = new Map();
    for (const channel of channels) {
      const net = channel[pin];
      if (!net || isRail(net)) continue;
      const members = indexed.get(net) ?? [];
      members.push(channel);
      indexed.set(net, members);
    }
    return indexed;
  };
  const sources = indexNets("source");
  const drains = indexNets("drain");
  const children = (tail: TailChannelV2) => {
    const net = tail.drain;
    if (!net || drains.get(net)?.length !== 1) return [];
    const branch = sources.get(net) ?? [];
    if (branch.length !== 2) return [];
    const [a, b] = branch as [TailChannelV2, TailChannelV2];
    return a.polarity === tail.polarity &&
      b.polarity === tail.polarity &&
      a.gate &&
      b.gate &&
      a.gate !== b.gate &&
      a.drain &&
      b.drain &&
      a.drain !== b.drain
      ? [a, b].sort((left, right) => compareIds(left.id, right.id))
      : [];
  };

  const tailSubpairs: TailSubpairsV2[] = [];
  const pairedChildren = new Set<string>();
  const replacements: Pair[] = [];
  for (const [a, b] of pairs) {
    const tail = byId.get(a);
    const peer = byId.get(b);
    if (
      !tail ||
      !peer ||
      tail.polarity !== peer.polarity ||
      tail.drain === peer.drain
    )
      continue;
    const first = children(tail);
    const second = children(peer);
    if (first.length !== 2 || second.length !== 2) continue;
    const [left, right] = first as [TailChannelV2, TailChannelV2];
    let [opposite, other] = second as [TailChannelV2, TailChannelV2];
    const ids = new Set([...first, ...second].map(({ id }) => id));
    if (
      ids.size !== 4 ||
      ids.has(a) ||
      ids.has(b) ||
      [...ids].some(
        (id) => pairedChildren.has(id) || !ids.has(partner.get(id) ?? ""),
      )
    )
      continue;

    // Keep an existing cross-branch mapping. For two within-branch pairs,
    // prefer matching controls, then corresponding output nets.
    const affinity = (x: TailChannelV2, y: TailChannelV2) =>
      (partner.get(x.id) === y.id ? 4 : 0) +
      (x.gate === y.gate ? 2 : 0) +
      (x.drain && x.drain === y.drain ? 1 : 0);
    if (
      affinity(left, other) + affinity(right, opposite) >
      affinity(left, opposite) + affinity(right, other)
    ) {
      [opposite, other] = [other, opposite];
    }
    replacements.push([left.id, opposite.id], [right.id, other.id]);
    for (const id of ids) pairedChildren.add(id);
    tailSubpairs.push({
      first: [a, left.id, right.id],
      second: [b, opposite.id, other.id],
    });
  }

  return {
    pairs: [
      ...pairs.filter(([id]) => !pairedChildren.has(id)),
      ...replacements,
    ],
    tailSubpairs,
  };
}
