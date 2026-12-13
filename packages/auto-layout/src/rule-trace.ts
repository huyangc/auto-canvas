import type { AutoLayoutResult, LayoutStrategy } from "./types.js";

export const ABLATABLE_UNITS = Object.freeze([
  "R19-facing",
  "R22",
  "R38-contacts",
  "R44",
  "R55",
  "R58-runner",
  "R63-layered",
  "R63-template",
  "R66",
  "R67-optimize",
  "R72",
  "R73-separate",
  "R96",
  "R96-deep",
  "R96-portfolio",
  "R97",
  "R144",
  "R145",
  "R146",
  "R147",
  "R148",
  "R148-reroute",
  "R149",
  "R149-2D",
  "R149-crossings",
  "R149-fold",
  "R150",
  "R151",
  "R152",
  "R154-labels",
  "R154-pitch",
  "R155",
  "R157",
  "R158",
  "R159",
  "R160",
  "R163",
  "R165",
  "R166",
  "R166-repair",
  "R167",
  "R168",
  "R169",
  "R170",
  "R170-drawing",
  "R170-mirror",
  "R170-ports",
  "R170-power",
  "R170-stage",
  "R171",
  "R173",
  "R174",
  "R175-hanan",
  "R175-negotiate",
  "R175-simplify",
  "R176",
  "R177",
  "R178+R179",
  "R178-folded",
  "R180-channels",
  "R180-ports",
  "R181",
  "R182",
  "R183",
  "R184",
  "R185",
  "R186",
  "R187",
  "R188",
] as const);
type Unit = (typeof ABLATABLE_UNITS)[number];
type Counts = { eligible: number; ran: number; adopted: number | null };
type Trace = Record<Unit, Counts>;
type Edits = AutoLayoutResult["edits"];

export const draftUnits = {
  template: "R63-template",
  layered: "R63-layered",
  stages: "R55",
  "feedback-rows": "R163",
  convention: "R168",
  mcts: "R171",
  "skeleton-sa": "R174",
  "passive-skeleton": "R176",
} as const;

const measurements = new WeakMap<AutoLayoutResult, Trace>();
// These passes feed multiple re-plans without a persistent candidate identity.
const unobservable = new Set<Unit>([
  "R44",
  "R66",
  "R67-optimize",
  "R72",
  "R150",
  "R151",
  "R169",
  "R180-channels",
]);
type Event = { unit: Unit };
let active:
  | {
      ablate: ReadonlySet<string> | undefined;
      trace: Trace;
      witnesses: WeakMap<Edits[number], Event[]>;
    }
  | undefined;

/** Synchronous scope, including every nested finalist; reentrant public calls own their trace. */
export function tracePlanning(
  ablate: ReadonlySet<string> | undefined,
  work: () => AutoLayoutResult,
  strategyOf: (result: AutoLayoutResult) => LayoutStrategy | undefined,
) {
  for (const id of ablate ?? []) {
    if (!ABLATABLE_UNITS.some((unit) => unit === id))
      throw new RangeError(`Unknown ablation unit: ${id}`);
  }
  const previous = active;
  const trace = Object.fromEntries(
    ABLATABLE_UNITS.map((id) => [id, { eligible: 0, ran: 0, adopted: 0 }]),
  ) as Trace;
  active = { ablate, trace, witnesses: new WeakMap() };
  try {
    const result = work();
    const kept = new Set<Event>();
    for (const edit of result.edits) {
      for (const event of active.witnesses.get(edit) ?? []) kept.add(event);
    }
    for (const { unit } of kept) trace[unit].adopted!++;
    // The planner already preserves the winning strategy across finished result copies.
    const strategy = result.edits.length ? strategyOf(result) : undefined;
    if (strategy) {
      const stack = strategy.endsWith("+stack");
      const parent = strategy.replace("+stack", "") as keyof typeof draftUnits;
      const draft = draftUnits[parent];
      if (trace[draft].ran) trace[draft].adopted = 1;
      if (stack && trace.R166.ran) trace.R166.adopted = 1;
    }
    measurements.set(result, trace);
    return result;
  } finally {
    active = previous;
  }
}

/** At an existing eligibility boundary, just before entering the optional work. */
export function runRule(unit: Unit) {
  if (!active) return true;
  const count = active.trace[unit];
  count.eligible++;
  if (active.ablate?.has(unit)) return false;
  count.ran++;
  if (unobservable.has(unit)) count.adopted = null;
  return true;
}

/** Count an accepted edit batch only if an edit it contributed survives delivery. */
export function retainedRule(unit: Unit, after: Edits, before?: Edits) {
  if (!active || !after.length || after === before) return;
  const prior = before && new Set(before);
  const event = { unit };
  for (const edit of after) {
    if (prior?.has(edit)) continue;
    const events = active.witnesses.get(edit);
    if (events) events.push(event);
    else active.witnesses.set(edit, [event]);
  }
}

export function retainedRun<T extends { result: AutoLayoutResult }>(
  unit: Unit,
  initial: T,
  result: T,
): T {
  retainedRule(unit, result.result.edits, initial.result.edits);
  return result;
}

/** Keep provenance when the finalist cache takes an independent copy of a plan. */
export function copyRuleEdits(source: Edits, copy: Edits) {
  if (!active) return;
  source.forEach((edit, i) => {
    const events = active?.witnesses.get(edit);
    if (events) active?.witnesses.set(copy[i]!, [...events]);
  });
}

/** Evaluation-only; absent for results produced outside the public planner. */
export function ruleTrace(result: AutoLayoutResult) {
  return measurements.get(result);
}
