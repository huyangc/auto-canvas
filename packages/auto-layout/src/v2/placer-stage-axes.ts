import type { CompiledCircuitIR, StageNodeV2 } from "./types.js";

/** Keep every stage intact. Try a two-row fold only when all shared axes
 * can be released, then roughly square groups along each movable axis. */
export function splitStageAxesV2(
  ir: CompiledCircuitIR,
  stageOrder: readonly number[],
): { axes: ReadonlyMap<string, string>; folded: boolean }[] {
  if (ir.sharedStageAxes.size < 4) return [];
  const groups = new Map<string, StageNodeV2[]>();
  for (const index of stageOrder) {
    const stage = ir.stages[index];
    if (!stage) continue;
    const axis = ir.sharedStageAxes.get(stage.id);
    if (axis === undefined) continue;
    const group = groups.get(axis) ?? [];
    group.push(stage);
    groups.set(axis, group);
  }
  const movable = [...groups.values()].filter(
    (group) =>
      group.length >= 4 &&
      !group.some((stage) =>
        stage.memberIds.some((id) => ir.instances.get(id)?.fixed),
      ),
  );
  if (!movable.length) return [];
  const grouped = new Map(ir.sharedStageAxes);
  // A reassigned stage can still name a different, untouched axis.
  // Allocate from a single sequence and skip even user-derived names.
  const reserved = new Set(ir.sharedStageAxes.values());
  let nextAxis = 0;
  const freshAxis = () => {
    let id: string;
    do {
      id = `split-axis-${nextAxis++}`;
    } while (reserved.has(id));
    return id;
  };
  for (const group of movable) {
    const height = Math.round(Math.sqrt(group.length));
    for (let start = 0; start < group.length; start += height) {
      const axis = freshAxis();
      for (const stage of group.slice(start, start + height))
        grouped.set(stage.id, axis);
    }
  }
  const trials = [{ axes: grouped, folded: false }];
  if (movable.length === groups.size)
    trials.unshift({ axes: new Map(), folded: true });
  return trials;
}
