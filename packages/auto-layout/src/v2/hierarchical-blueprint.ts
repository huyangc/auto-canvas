import type { DerivedRect } from "@icm/model";
import type { AutoLayoutOptions, Placement } from "../types.js";
import {
  draftingClearanceConflictV2,
  realizeCoordinatesV2,
} from "./parametric-placer.js";
import { polishPlacementV2 } from "./placer-local-polish.js";
import {
  placementEscapeBoundsV2,
  placementLabelBoundsV2,
  poseOf,
  rectAt,
  rectsOverlap,
  scorePlacementProxyV2,
  snapToGrid,
} from "./placer-scoring.js";
import {
  applyStage1BlueprintV2,
  buildDirectBlueprintStateV2,
  COLUMN_STAGE_PROMPT,
  isBlueprintRecord,
  parseBlueprintResponseV2,
  parseBlueprintStagesV2,
  parsePreferredAxisV2,
  SYMMETRIC_STAGE_PROMPT,
  type Stage1BlueprintV2,
  type Stage1NetlistV2,
} from "./stage1-blueprint.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  StageNodeV2,
} from "./types.js";

export interface HierarchicalBlockV2 {
  id: string;
  role?: StageNodeV2["role"];
  gridCol: number;
  gridRow: number;
  stages: Stage1BlueprintV2["stages"];
  preferredAxis?: Record<string, "horizontal" | "vertical">;
}

export interface HierarchicalBlocksBlueprintV2 {
  blocks: HierarchicalBlockV2[];
  rationale?: string;
}

const BLOCK_ROLES = [
  "bias",
  "input",
  "gain",
  "output",
  "passive",
  "other",
] as const satisfies readonly StageNodeV2["role"][];

export function buildHierarchicalBlocksPromptV2(netlist: Stage1NetlistV2): {
  system: string;
  user: string;
} {
  return {
    system: `${COLUMN_STAGE_PROMPT}
${SYMMETRIC_STAGE_PROMPT} Every left and right column must be paired.
Return {"blocks":[{"id":"input","role":"input","gridCol":0,"gridRow":0,"stages":[...]}],"rationale":"..."}. Partition all supplied devices exactly once into 2 to 6 cohesive functional blocks. Keep each symmetric stage and each conducting stack within one block. Assign unique IDs and unique cells in a compact 2D grid with non-negative integer coordinates. Use gridCol for left-to-right signal flow and gridRow for complementary, bias or feedback tiers. Keep highly connected blocks adjacent. Within each block, order stages left to right and include preferredAxis there if needed. Optional block roles are ${BLOCK_ROLES.join(", ")}.`,
    user: JSON.stringify(netlist),
  };
}

export function parseAndValidateHierarchicalBlocksBlueprintV2(
  raw: unknown,
  expectedDeviceIds: Iterable<string>,
): HierarchicalBlocksBlueprintV2 {
  const response = parseBlueprintResponseV2(raw);
  if (
    !isBlueprintRecord(response) ||
    !Array.isArray(response.blocks) ||
    response.blocks.length < 2
  )
    throw new Error("Expected a blueprint with at least two blocks");

  const remaining = new Set(expectedDeviceIds);
  const ids = new Set<string>();
  const cells = new Set<string>();
  const blocks = Array.from(
    response.blocks,
    (value: unknown): HierarchicalBlockV2 => {
      if (!isBlueprintRecord(value)) throw new Error("Expected a block object");
      const { id, gridCol, gridRow } = value;
      if (typeof id !== "string" || !id.trim() || ids.has(id))
        throw new Error("Expected a nonempty, unique block ID");
      if (!isGridIndex(gridCol) || !isGridIndex(gridRow))
        throw new Error(
          `Block ${id} must have non-negative integer grid coordinates`,
        );
      const cell = `${gridCol},${gridRow}`;
      if (cells.has(cell)) throw new Error(`Duplicate block grid cell ${cell}`);
      ids.add(id);
      cells.add(cell);

      const role = BLOCK_ROLES.find((role) => role === value.role);
      if (value.role !== undefined && !role)
        throw new Error(`Invalid role for block ${id}`);
      const stages = parseBlueprintStagesV2(value.stages, remaining);
      const preferredAxis = parsePreferredAxisV2(value.preferredAxis, stages);
      return {
        id,
        gridCol,
        gridRow,
        stages,
        ...(role && { role }),
        ...(preferredAxis && { preferredAxis }),
      };
    },
  );
  if (remaining.size)
    throw new Error(`Missing devices: ${[...remaining].join(", ")}`);
  const { rationale } = response;
  if (rationale !== undefined && typeof rationale !== "string")
    throw new Error("rationale must be a string");
  return { blocks, ...(rationale !== undefined && { rationale }) };
}

function isGridIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

type DraftingObstacle = Parameters<typeof realizeCoordinatesV2>[3][number];

function deviceBounds(ir: CompiledCircuitIR, id: string, at: Placement) {
  const instance = ir.instances.get(id)!;
  const pose = poseOf(instance, at)!;
  return {
    escape: placementEscapeBoundsV2(pose, at.position),
    label: placementLabelBoundsV2(instance, pose, at.position),
  };
}

function envelope(boxes: readonly DerivedRect[]): DerivedRect {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}

function realizeBlock(
  ir: CompiledCircuitIR,
  block: HierarchicalBlockV2,
  stages: StageNodeV2[],
  tight: boolean,
) {
  const ids = new Set(stages.flatMap(({ memberIds }) => memberIds));
  const local: CompiledCircuitIR = {
    ...ir,
    stages,
    instances: new Map(
      [...ids].map((id) => [id, { ...ir.instances.get(id)!, fixed: false }]),
    ),
    nets: new Map(
      [...ir.nets].flatMap(([id, net]) => {
        const terminals = net.terminals.filter(({ instanceId }) =>
          ids.has(instanceId),
        );
        return terminals.length
          ? [
              [
                id,
                {
                  ...net,
                  terminals,
                  // Rail markers are seated after all blocks are packed.
                  policy:
                    net.policy === "local-markers" ? "rail-trunk" : net.policy,
                },
              ],
            ]
          : [];
      }),
    ),
    bridgeModules: [],
    feedbackModules: [],
    attachmentModules: [],
    sourceAnchor: { x: 0, y: 0 },
  };
  // The local geometry is translation-invariant. Authored locks are applied
  // when anchoring the packed grid, using the compiler's fixed pose.
  const { placements } = realizeCoordinatesV2(
    local,
    buildDirectBlueprintStateV2(local, block),
    [],
    [],
    tight,
  );
  const bounds = envelope(
    [...placements].flatMap(([id, at]) => {
      const { escape, label } = deviceBounds(local, id, at);
      return label ? [escape, label] : [escape];
    }),
  );
  return { block, bounds, placements };
}

function trackOrigins(
  tracks: ReadonlyMap<number, number>,
  netSpans: readonly (readonly [number, number])[],
  grid: number,
  tight: boolean,
) {
  const origins = new Map<number, number>();
  let cursor = 0;
  for (const [index, size] of [...tracks].sort(([a], [b]) => a - b)) {
    origins.set(index, cursor);
    const crossings = netSpans.filter(
      ([min, max]) => min <= index && max > index,
    ).length;
    const clearance = (tight ? 4 : 6) + Math.min(8, Math.ceil(crossings / 2));
    cursor += (Math.ceil(size / grid) + clearance) * grid;
  }
  return origins;
}

function packBlocks(
  ir: CompiledCircuitIR,
  blocks: ReturnType<typeof realizeBlock>[],
  tight: boolean,
) {
  const { grid } = ir;
  const widths = new Map<number, number>();
  const heights = new Map<number, number>();
  const blockByDevice = new Map<string, HierarchicalBlockV2>();
  for (const { block, bounds, placements } of blocks) {
    const { gridCol, gridRow } = block;
    widths.set(gridCol, Math.max(widths.get(gridCol) ?? 0, bounds.width));
    heights.set(gridRow, Math.max(heights.get(gridRow) ?? 0, bounds.height));
    for (const id of placements.keys()) blockByDevice.set(id, block);
  }

  const spanningNets = [...ir.nets.values()].flatMap(
    ({ isRail, terminals }) => {
      if (isRail) return [];
      const connected = new Set(
        terminals.flatMap(
          ({ instanceId }) => blockByDevice.get(instanceId) ?? [],
        ),
      );
      return connected.size > 1 ? [[...connected]] : [];
    },
  );
  const spans = (axis: "gridCol" | "gridRow") =>
    spanningNets.map((connected) => {
      const indices = connected.map((block) => block[axis]);
      return [Math.min(...indices), Math.max(...indices)] as const;
    });
  const xs = trackOrigins(widths, spans("gridCol"), grid, tight);
  const ys = trackOrigins(heights, spans("gridRow"), grid, tight);
  const packed = new Map<string, Placement>();
  for (const { block, bounds, placements } of blocks) {
    const dx = xs.get(block.gridCol)! - Math.floor(bounds.x / grid) * grid;
    const dy = ys.get(block.gridRow)! - Math.floor(bounds.y / grid) * grid;
    for (const [id, at] of placements) packed.set(id, translated(at, dx, dy));
  }
  return packed;
}

function translated(at: Placement, dx: number, dy: number): Placement {
  return { ...at, position: { x: at.position.x + dx, y: at.position.y + dy } };
}

function anchorBlocks(ir: CompiledCircuitIR, packed: Map<string, Placement>) {
  const fixed = ir.cleaned.instances.filter(
    ({ id }) => ir.instances.get(id)?.fixed,
  );
  const anchor = fixed.find(({ id }) => packed.has(id));
  const local = anchor && packed.get(anchor.id)!;
  const dx =
    local && anchor.placement
      ? anchor.placement.position.x - local.position.x
      : snapToGrid(ir.sourceAnchor.x, ir.grid);
  const dy =
    local && anchor.placement
      ? anchor.placement.position.y - local.position.y
      : snapToGrid(ir.sourceAnchor.y, ir.grid);
  for (const [id, at] of packed) packed.set(id, translated(at, dx, dy));
  for (const { id, placement } of fixed) {
    if (!placement) throw new Error(`Fixed device ${id} has no placement`);
    const at = packed.get(id);
    if (at && !samePlacement(placement, at))
      throw new Error(`Block grid conflicts with fixed device ${id}`);
    packed.set(id, placement);
  }
}

function samePlacement(a: Placement, b: Placement) {
  return (
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    a.rotation === b.rotation &&
    a.mirror === b.mirror
  );
}

function seatAttachments(
  ir: CompiledCircuitIR,
  packed: ReadonlyMap<string, Placement>,
  lockedDrafting: readonly DraftingObstacle[],
  tight: boolean,
) {
  // Seed the standard attachment pass with the packed poses. The temporary
  // locks keep the placer from rebuilding or translating the block geometry.
  const seeded: CompiledCircuitIR = {
    ...ir,
    instances: new Map(
      [...ir.instances].map(([id, instance]) => [
        id,
        packed.has(id) ? { ...instance, fixed: true } : instance,
      ]),
    ),
    cleaned: {
      ...ir.cleaned,
      instances: ir.cleaned.instances.map((instance) => {
        const placement = packed.get(instance.id);
        return placement ? { ...instance, placement } : instance;
      }),
    },
  };
  const movableModules = (modules: CompiledCircuitIR["bridgeModules"]) =>
    modules
      .map((module) => ({
        ...module,
        memberIds: module.memberIds.filter((id) => !packed.has(id)),
      }))
      .filter(({ memberIds }) => memberIds.length);
  const attachmentIr = {
    ...seeded,
    bridgeModules: movableModules(ir.bridgeModules),
    feedbackModules: movableModules(ir.feedbackModules),
    attachmentModules: movableModules(ir.attachmentModules),
  };
  const state = buildDirectBlueprintStateV2(attachmentIr, { stages: [] }, 1);
  state.stageOrder = [];
  for (const [id, at] of packed) {
    const instance = attachmentIr.instances.get(id)!;
    state.poseIndex.set(id, instance.poses.indexOf(poseOf(instance, at)!));
  }
  const obstructions = [...packed].flatMap(([id, at]) => {
    const { escape, label } = deviceBounds(ir, id, at);
    return label
      ? [
          { id, bounds: escape },
          { id, bounds: label },
        ]
      : [{ id, bounds: escape }];
  });
  return {
    seeded,
    candidate: realizeCoordinatesV2(
      attachmentIr,
      state,
      [],
      [...lockedDrafting, ...obstructions],
      tight,
      packed,
    ),
  };
}

function placementProblem(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  packed: ReadonlyMap<string, Placement>,
  lockedDrafting: readonly DraftingObstacle[],
) {
  const occupied: { id: string; box: DerivedRect }[] = [];
  const contacts = new Map<string, string>();
  for (const [id, instance] of ir.instances) {
    const at = candidate.placements.get(id);
    if (
      !at ||
      !Number.isFinite(at.position.x) ||
      !Number.isFinite(at.position.y)
    )
      return `Missing or invalid placement for ${id}`;
    const seed = packed.get(id);
    if (seed && !samePlacement(seed, at)) return `Packed device ${id} moved`;
    const pose = poseOf(instance, at)!;
    const body = rectAt(pose.hitBounds, at.position);
    const overlap = occupied.find(({ box }) => rectsOverlap(box, body));
    if (overlap) return `Devices ${id} and ${overlap.id} overlap`;
    occupied.push({ id, box: body });
    for (const [name, { visible, contact }] of pose.pinOffsets) {
      if (!visible) continue;
      const key = `${at.position.x + contact.x},${at.position.y + contact.y}`;
      const other = contacts.get(key);
      if (
        other &&
        other !== id &&
        (!instance.fixed || !ir.instances.get(other)?.fixed)
      )
        return `Devices ${id} and ${other} share a pin position (${name})`;
      contacts.set(key, id);
    }
  }
  return draftingClearanceConflictV2(ir, candidate.placements, lockedDrafting);
}

/** Pack tight blocks and polish their attachments while retaining the packed core. */
export function realizeHierarchicalBlocksCandidateV2(
  ir: CompiledCircuitIR,
  blueprint: HierarchicalBlocksBlueprintV2,
  lockedDrafting: readonly DraftingObstacle[],
  tight = true,
  search?: AutoLayoutOptions["search"],
) {
  const { blocks } = parseAndValidateHierarchicalBlocksBlueprintV2(
    blueprint,
    ir.stages.flatMap(({ memberIds }) => memberIds),
  );
  const circuit = applyStage1BlueprintV2(ir, {
    stages: blocks.flatMap(({ stages }) => stages),
  });
  const bandByInstance = new Map<string, number>();
  let start = 0;
  const local = blocks.map((block, index) => {
    const end = start + block.stages.length;
    const stages = circuit.stages.slice(start, end);
    start = end;
    for (const stage of stages) {
      if (block.role) stage.role = block.role;
      for (const id of stage.memberIds) bandByInstance.set(id, index);
    }
    return realizeBlock(circuit, block, stages, tight);
  });
  const packed = packBlocks(circuit, local, tight);
  anchorBlocks(circuit, packed);
  const { seeded, candidate } = seatAttachments(
    circuit,
    packed,
    lockedDrafting,
    tight,
  );
  const direct: PlacementCandidateV2 = {
    ...candidate,
    bandByInstance,
    tag: "hierarchical-blocks",
    reservedLabelBoxes: [...candidate.placements].flatMap(
      ([id, at]) => deviceBounds(circuit, id, at).label ?? [],
    ),
    proxyEnergy: scorePlacementProxyV2(
      circuit,
      candidate.placements,
      candidate.localRailClusters,
    ),
  };
  const problem = placementProblem(circuit, direct, packed, lockedDrafting);
  if (problem) throw new Error(problem);
  const polished = polishPlacementV2(seeded, direct, search);
  return {
    circuit,
    tight: direct,
    polished:
      polished.proxyEnergy < direct.proxyEnergy &&
      !placementProblem(circuit, polished, packed, lockedDrafting)
        ? polished
        : direct,
  };
}
