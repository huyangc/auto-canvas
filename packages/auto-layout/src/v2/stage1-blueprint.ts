import type { NetRole } from "../types.js";
import { buildInitialState, type TopologyState } from "./placer-stages.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  PoseOptionV2,
  StageNodeV2,
  VerticalColumnV2,
} from "./types.js";

export type Stage1BlueprintStyleV2 = "hierarchical" | "flat";
type PinAxis = "horizontal" | "vertical";

export interface Stage1NetlistV2 {
  title?: string;
  devices: {
    id: string;
    symbolId: string;
    kind: CompiledInstanceV2["kind"];
    polarity?: "n" | "p";
    canRotate2Pin: boolean;
    pins: { name: string; net: string | null; role: NetRole | null }[];
  }[];
}

export interface Stage1BlueprintV2 {
  stages: (
    | { kind: "column"; members: string[] }
    | {
        kind: "symmetric";
        leftColumns: string[][];
        rightColumns: string[][];
        axis: string[];
        pairs: [string, string][];
      }
  )[];
  bandCount?: 1 | 2;
  /** Number of stages in the first band. */
  bandSplitIndex?: number;
  /** Pin axis hints for rotatable two-pin devices in ordinary columns. */
  preferredAxis?: Record<string, PinAxis>;
  rationale?: string;
}

function twoPinAxis(pose: PoseOptionV2): PinAxis | undefined {
  const pins = [...pose.pinOffsets.values()].filter(({ visible }) => visible);
  const [a, b] = pins;
  if (pins.length !== 2 || !a || !b) return;
  if (a.contact.y === b.contact.y && a.contact.x !== b.contact.x)
    return "horizontal";
  if (a.contact.x === b.contact.x && a.contact.y !== b.contact.y)
    return "vertical";
}

export function extractStage1NetlistV2(
  ir: CompiledCircuitIR,
  title?: string,
): Stage1NetlistV2 {
  const ids = new Set(ir.stages.flatMap(({ memberIds }) => memberIds));
  return {
    ...(title !== undefined && { title }),
    devices: [...ids].map((id) => {
      const instance = ir.instances.get(id);
      if (!instance) throw new Error(`Unknown core instance ${id}`);
      const { symbolId, kind, polarity, poses, fixed } = instance;
      const axes = new Set(poses.map(twoPinAxis));
      return {
        id,
        symbolId,
        kind,
        ...(polarity && { polarity }),
        canRotate2Pin: !fixed && axes.has("horizontal") && axes.has("vertical"),
        pins: [...(poses[0]?.pinOffsets ?? [])].flatMap(([name, pin]) => {
          if (!pin.visible) return [];
          const net = ir.logicalRoles.pinNet(id, name);
          const role = net
            ? (ir.effectiveRails.get(net) ??
              ir.logicalRoles.byNet.get(net) ??
              "internal")
            : null;
          return [{ name, net: net ?? null, role }];
        }),
      };
    }),
  };
}

export const COLUMN_STAGE_PROMPT = `You plan analog schematic placement from a netlist. Return one JSON object.
Use exactly the supplied device IDs, each in one placement column or on a symmetry axis. Place signal flow left to right and conducting stacks from supply to ground. Ports and detached passives are placed separately.
A column stage is {"kind":"column","members":["deviceId"]}. List its members in supply-to-ground conducting stack order (vertical rank ordering is normalized during placement).
Use optional "preferredAxis": {"deviceId":"horizontal"} or "vertical" for rotatable two-pin devices in column stages. Optional "rationale" is a short string.`;

/** Shared symmetry instructions for hierarchical prompts. */
export const SYMMETRIC_STAGE_PROMPT = `Group differential pairs, mirrors and matched branches into symmetric stages when supported by connectivity. A symmetric stage is {"kind":"symmetric","leftColumns":[["leftId"]],"rightColumns":[["rightId"]],"axis":[],"pairs":[["leftId","rightId"]]}. List columns from left to right and put common tail or center devices in "axis". Each pair references one left and one right device. A paired column has only one opposite column. Keep symmetric stages whole.`;

const STYLE_PROMPTS: Record<Stage1BlueprintStyleV2, string> = {
  flat: `${COLUMN_STAGE_PROMPT}\nReturn {"stages":[...],"bandCount":1}. Use only column stages ordered left to right. Keep devices sharing a vertical conducting path in the same column. Use separate columns for parallel branches.`,
  hierarchical: `${COLUMN_STAGE_PROMPT}\nReturn {"stages":[...],"bandCount":1} or {"stages":[...],"bandCount":2,"bandSplitIndex":N}. ${SYMMETRIC_STAGE_PROMPT} With two bands, N is the number of stages in the upper band and must leave at least one stage in the lower band.`,
};

export function buildStage1BlueprintPromptV2(
  netlist: Stage1NetlistV2,
  style: Stage1BlueprintStyleV2,
): { system: string; user: string } {
  return {
    system: STYLE_PROMPTS[style],
    user: JSON.stringify(netlist),
  };
}

export function isBlueprintRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    Array.from(value).every(
      (id: unknown) => typeof id === "string" && id.length > 0,
    )
  );
}

function isColumns(value: unknown): value is string[][] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    Array.from(value).every((ids) => isStringList(ids) && ids.length > 0)
  );
}

function parseStage(value: unknown): Stage1BlueprintV2["stages"][number] {
  if (isBlueprintRecord(value)) {
    if (
      value.kind === "column" &&
      isStringList(value.members) &&
      value.members.length
    ) {
      return { kind: "column", members: [...value.members] };
    }
    const { leftColumns, rightColumns, axis, pairs } = value;
    if (
      value.kind === "symmetric" &&
      isColumns(leftColumns) &&
      isColumns(rightColumns) &&
      isStringList(axis) &&
      Array.isArray(pairs) &&
      pairs.length
    ) {
      const left = new Map(
        leftColumns.flatMap((column) =>
          column.map((id) => [id, column] as const),
        ),
      );
      const right = new Map(
        rightColumns.flatMap((column) =>
          column.map((id) => [id, column] as const),
        ),
      );
      const columnPeers = new Map<string[], string[]>();
      const paired = new Set<string>();
      const validPairs: [string, string][] = [];
      for (const pair of pairs as unknown[]) {
        if (!isStringList(pair) || pair.length !== 2) {
          throw new Error("Each symmetry pair must contain two device IDs");
        }
        const [l, r] = pair;
        const lc = l && left.get(l);
        const rc = r && right.get(r);
        if (
          !l ||
          !r ||
          l === r ||
          !lc ||
          !rc ||
          paired.has(l) ||
          paired.has(r)
        ) {
          throw new Error(`Invalid or repeated symmetry pair ${l}, ${r}`);
        }
        if (
          (columnPeers.get(lc) ?? rc) !== rc ||
          (columnPeers.get(rc) ?? lc) !== lc
        ) {
          throw new Error(`Conflicting mirrored columns for pair ${l}, ${r}`);
        }
        columnPeers.set(lc, rc);
        columnPeers.set(rc, lc);
        paired.add(l);
        paired.add(r);
        validPairs.push([l, r]);
      }
      if (
        !leftColumns.every((column) => columnPeers.has(column)) ||
        !rightColumns.every((column) => columnPeers.has(column))
      ) {
        throw new Error(
          "Every leftColumn and rightColumn in a symmetric stage must be paired",
        );
      }
      return {
        kind: "symmetric",
        leftColumns: leftColumns.map((ids) => [...ids]),
        rightColumns: rightColumns.map((ids) => [...ids]),
        axis: [...axis],
        pairs: validPairs,
      };
    }
  }
  throw new Error("Expected a nonempty column or symmetric stage");
}

function stageColumns(stage: Stage1BlueprintV2["stages"][number]): string[][] {
  return stage.kind === "column"
    ? [stage.members]
    : [
        ...stage.leftColumns,
        ...(stage.axis.length ? [stage.axis] : []),
        ...stage.rightColumns,
      ];
}

export function parseBlueprintResponseV2(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const input = raw.trim();
  const fence = input.match(
    /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```$/iu,
  );
  return JSON.parse(fence?.[1] ?? input) as unknown;
}

/** Consume each stage member from the remaining core device set. */
export function parseBlueprintStagesV2(
  value: unknown,
  remaining: Set<string>,
): Stage1BlueprintV2["stages"] {
  if (!Array.isArray(value) || !value.length) {
    throw new Error("Expected a blueprint with at least one stage");
  }
  const stages = Array.from(value, parseStage);
  for (const stage of stages) {
    for (const id of stageColumns(stage).flat()) {
      if (!remaining.delete(id))
        throw new Error(`Unexpected or duplicate device ${id}`);
    }
  }
  return stages;
}

export function parsePreferredAxisV2(
  value: unknown,
  stages: Stage1BlueprintV2["stages"],
): Stage1BlueprintV2["preferredAxis"] {
  if (value === undefined) return;
  if (!isBlueprintRecord(value))
    throw new Error("preferredAxis must be an object");
  const columnIds = new Set(
    stages.flatMap((stage) => (stage.kind === "column" ? stage.members : [])),
  );
  const axes: [string, PinAxis][] = [];
  for (const [id, axis] of Object.entries(value)) {
    if (!columnIds.has(id) || (axis !== "horizontal" && axis !== "vertical"))
      throw new Error(`Invalid preferredAxis for device ${id}`);
    axes.push([id, axis]);
  }
  return Object.fromEntries(axes);
}

/** Parse a response and throw if its stages fail to cover the exact core device set. */
export function parseAndValidateStage1BlueprintV2(
  raw: unknown,
  expectedDeviceIds: Iterable<string>,
  style?: Stage1BlueprintStyleV2,
): Stage1BlueprintV2 {
  const value = parseBlueprintResponseV2(raw);
  if (!isBlueprintRecord(value))
    throw new Error("Expected a blueprint with at least one stage");
  const remaining = new Set(expectedDeviceIds);
  const stages = parseBlueprintStagesV2(value.stages, remaining);
  if (remaining.size)
    throw new Error(`Missing devices: ${[...remaining].join(", ")}`);

  const { bandCount, bandSplitIndex, rationale } = value;
  if (bandCount !== undefined && bandCount !== 1 && bandCount !== 2)
    throw new Error("bandCount must be 1 or 2");
  if (
    bandSplitIndex !== undefined &&
    (bandCount !== 2 ||
      typeof bandSplitIndex !== "number" ||
      !Number.isInteger(bandSplitIndex) ||
      bandSplitIndex < 1 ||
      bandSplitIndex >= stages.length)
  )
    throw new Error(
      "bandSplitIndex must split the stages into two nonempty bands",
    );
  if (bandCount === 2 && stages.length < 2)
    throw new Error("Two bands require at least two stages");
  if (style === "flat") {
    if (stages.some((stage) => stage.kind !== "column")) {
      throw new Error("Flat blueprints must contain only column stages");
    }
    if (bandCount === 2 || bandSplitIndex !== undefined) {
      throw new Error("Flat blueprints must use a single band");
    }
  }
  if (rationale !== undefined && typeof rationale !== "string")
    throw new Error("rationale must be a string");
  const preferredAxis = parsePreferredAxisV2(value.preferredAxis, stages);
  return {
    stages,
    ...(bandCount !== undefined && { bandCount }),
    ...(bandSplitIndex !== undefined && { bandSplitIndex }),
    ...(preferredAxis !== undefined && { preferredAxis }),
    ...(rationale !== undefined && { rationale }),
  };
}

/** Replace stage topology while retaining the compiler's electrical and routing data. */
export function applyStage1BlueprintV2(
  ir: CompiledCircuitIR,
  blueprint: Stage1BlueprintV2,
): CompiledCircuitIR {
  const stageByDevice = new Map(
    ir.stages.flatMap((stage) =>
      stage.memberIds.map((id) => [id, stage] as const),
    ),
  );
  const columnByDevice = new Map(
    ir.stages.flatMap(({ columns }) =>
      columns.flatMap((column) =>
        column.members.map((id) => [id, column] as const),
      ),
    ),
  );
  const stages = blueprint.stages.map((stage, rank): StageNodeV2 => {
    const id = `blueprint-${rank}`;
    const columns = stageColumns(stage).map(
      (members, index): VerticalColumnV2 => {
        const original = columnByDevice.get(members[0] ?? "");
        const sameColumn =
          original?.members.length === members.length &&
          members.every((member) => columnByDevice.get(member) === original);
        return {
          ...(sameColumn ? original : { role: "other" }),
          id: `${id}-${index}`,
          members: [...members],
        };
      },
    );
    const memberIds = columns.flatMap(({ members }) => members);
    const original = stageByDevice.get(memberIds[0] ?? "");
    const role =
      original &&
      memberIds.every(
        (member) => stageByDevice.get(member)?.role === original.role,
      )
        ? original.role
        : "other";
    return {
      id,
      rank,
      role,
      columns,
      memberIds,
      ...(stage.kind === "symmetric" && {
        symmetry: {
          id: `${id}-symmetry`,
          pairs: stage.pairs.map(([left, right]): [string, string] => [
            left,
            right,
          ]),
          axis: [...stage.axis],
          defaultLeftPoseMirror:
            original?.symmetry?.defaultLeftPoseMirror ?? "none",
        },
      }),
    };
  });
  return { ...ir, stages, sharedStageAxes: new Map() };
}

/** Seed tight placement in blueprint order, using the placer's legal poses. */
export function buildDirectBlueprintStateV2(
  irLlm: CompiledCircuitIR,
  blueprint: Stage1BlueprintV2,
  bandCountOverride?: 1 | 2,
): TopologyState {
  const state = buildInitialState(irLlm, "flow");
  state.stageOrder = irLlm.stages.map((_, i) => i);
  state.colOrders = irLlm.stages.map(({ columns }) => columns.map((_, i) => i));
  state.bandCount = bandCountOverride ?? blueprint.bandCount ?? 1;
  if (state.bandCount === 2) {
    state.bandSplitStageIndex =
      blueprint.bandSplitIndex ?? Math.ceil(state.stageOrder.length / 2);
  }
  for (const [id, axis] of Object.entries(blueprint.preferredAxis ?? {})) {
    const instance = irLlm.instances.get(id);
    if (!instance || instance.fixed) continue;
    const current = instance.poses[state.poseIndex.get(id) ?? 0];
    if (current && twoPinAxis(current) === axis) continue;
    const index = instance.poses.findIndex((pose) => twoPinAxis(pose) === axis);
    if (index >= 0) state.poseIndex.set(id, index);
  }
  return state;
}
