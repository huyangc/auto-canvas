import type { CircuitProject } from "@icm/model";
import { designExtractsNetlist, NETLIST_MARK_RULE_VERSION } from "@icm/netlist";
import { getRazaviCatalogEntry } from "@icm/symbols";
export { NETLIST_MARK_RULE_VERSION };
export const COMPONENT_COUNT_RULE_VERSION = 1;
export const CIRCUIT_LIBRARY_COMPONENT_RANGES = [
  { key: "0-5", min: 0, max: 5, label: "≤ 5" },
  { key: "6-10", min: 6, max: 10, label: "6–10" },
  { key: "11-15", min: 11, max: 15, label: "11–15" },
  { key: "16-25", min: 16, max: 25, label: "16–25" },
  { key: "26-", min: 26, max: null, label: "26+" },
];
function circuitComponentCount(project: CircuitProject) {
  const top =
    project.documents.find((d) => d.id === project.topDocumentId) ??
    project.documents[0];
  return (
    top?.instances.filter((i) => {
      const category = getRazaviCatalogEntry(i.symbolId)?.category;
      return (
        i.placement !== null && category !== "interface" && category !== "power"
      );
    }).length ?? 0
  );
}
export function deriveCircuitLibraryMetadata(project: CircuitProject) {
  let netlistable = false;
  try {
    netlistable = designExtractsNetlist(project);
  } catch {
    /* Extraction can fail for legacy bindings. */
  }
  return {
    componentCount: circuitComponentCount(project),
    componentCountVersion: COMPONENT_COUNT_RULE_VERSION,
    netlistable,
    netlistableVersion: NETLIST_MARK_RULE_VERSION,
  };
}
export const CIRCUIT_LIBRARY_TAG_GROUPS = {
  Amplifiers: [
    "amplifier",
    "operational amplifier",
    "ota",
    "lna",
    "power amplifier",
    "transimpedance amplifier",
    "instrumentation amplifier",
    "variable gain amplifier",
    "common source",
    "common gate",
    "common drain",
    "differential pair",
    "cascode",
    "folded cascode",
    "telescopic",
    "two stage",
    "gain boosting",
    "class a",
    "class ab",
    "class b",
    "class d",
    "cmfb",
    "source degeneration",
  ],
  Buffers: ["buffer"],
  "Bias & references": [
    "current mirror",
    "current source",
    "voltage reference",
    "bandgap",
    "bias",
    "startup",
    "ptat",
    "ctat",
    "beta multiplier",
    "wilson mirror",
    "cascode mirror",
    "regulated cascode",
  ],
  Filters: [
    "filter",
    "low pass",
    "high pass",
    "band pass",
    "notch",
    "all pass",
    "active rc",
    "gm c",
    "switched capacitor",
    "integrator",
    "differentiator",
    "equalizer",
    "ctle",
    "dfe",
  ],
  Conversion: [
    "adc",
    "dac",
    "comparator",
    "sar",
    "pipeline",
    "flash",
    "sigma delta",
    "ramp converter",
    "r-2r",
    "resistor string",
    "current steering",
    "charge redistribution",
    "voltage to current",
    "current to voltage",
    "voltage to time",
    "time to digital",
    "time to voltage",
    "time amplifier",
    "dynamic comparator",
    "static comparator",
    "schmitt trigger",
  ],
  "Clock & timing": [
    "oscillator",
    "ring oscillator",
    "lc oscillator",
    "relaxation oscillator",
    "vco",
    "pll",
    "dll",
    "cdr",
    "frequency divider",
    "phase detector",
    "phase frequency detector",
    "charge pump",
    "delay cell",
    "clock buffer",
    "pulse generator",
    "clock multiplier",
    "cml divider",
  ],
  "Logic & memory": [
    "logic",
    "inverter",
    "nand",
    "nor",
    "and",
    "or",
    "xor",
    "multiplexer",
    "latch",
    "flip flop",
    "d latch",
    "d flip flop",
    "tspc",
    "cml",
    "level shifter",
    "sense amplifier",
    "sram",
    "dram",
    "memory cell",
  ],
  Power: [
    "regulator",
    "ldo",
    "dc-dc",
    "buck",
    "boost",
    "buck boost",
    "rectifier",
    "voltage multiplier",
    "load switch",
    "power detector",
    "protection",
  ],
  "RF & communications": [
    "mixer",
    "balun",
    "matching network",
    "frequency multiplier",
    "detector",
    "modulator",
    "demodulator",
    "rf switch",
    "transmitter",
    "receiver",
  ],
  Sampling: [
    "switch",
    "transmission gate",
    "sample and hold",
    "track and hold",
    "bootstrap",
    "charge transfer switch",
    "switched capacitor",
    "peak detector",
  ],
  Sensors: [
    "sensor interface",
    "image sensor",
    "pixel",
    "photodiode",
    "tia",
    "readout",
    "temperature sensor",
    "touch sensor",
  ],
  "Devices & models": [
    "mos",
    "bjt",
    "diode",
    "resistor network",
    "capacitor network",
    "inductor network",
    "transformer",
    "t coil",
    "characterization",
    "operating point",
    "small signal model",
    "equivalent circuit",
    "testbench",
    "passive network",
  ],
  Computing: [
    "analog multiplier",
    "analog divider",
    "summing amplifier",
    "log amplifier",
    "absolute value",
    "computing in memory",
    "winner take all",
  ],
  "Design Attributes": [
    "single ended",
    "fully differential",
    "pseudo differential",
    "multi circuit",
    "feedback",
    "feedforward",
    "continuous time",
    "discrete time",
    "dynamic",
    "static",
    "cmos",
    "bipolar",
    "b icmos",
    "nmos only",
    "pmos only",
    "rf",
    "low voltage",
    "high voltage",
    "low power",
    "bootstrapped",
    "chopper",
    "auto zero",
    "frequency compensation",
  ],
};
export const CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP = "Custom & legacy";
const CIRCUIT_LIBRARY_TAG_ALIASES = new Map(
  Object.entries({
    op: "operational amplifier",
    osc: "oscillator",
    bgr: "bandgap",
    dcdc: "dc-dc",
    "d-latch": "d latch",
    levelshifter: "level shifter",
    sha: "sample and hold",
    "switch capacitor": "switched capacitor",
    cts: "charge transfer switch",
    "v-i": "voltage to current",
    vtc: "voltage to time",
    tdc: "time to digital",
    "gain-boost": "gain boosting",
    "low-dropout": "ldo",
    dropout: "ldo",
    "linear regulator": "regulator",
    "bootstrapped cts": "charge transfer switch",
  }),
);
export function circuitTagGroup(tag: string) {
  const name = normalizeCircuitSearchText(tag);
  const key = CIRCUIT_LIBRARY_TAG_ALIASES.get(name) ?? name;
  return (
    Object.entries(CIRCUIT_LIBRARY_TAG_GROUPS).find(([, tags]) =>
      tags.includes(key),
    )?.[0] ?? CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP
  );
}
const VALID_CIRCUIT_TAG_GROUPS = new Set<string>([
  ...Object.keys(CIRCUIT_LIBRARY_TAG_GROUPS),
  CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP,
]);
const KNOWN_TAGS_BY_GROUP = (() => {
  const byGroup = new Map<string, Set<string>>();
  const register = (tag: string) => {
    const group = circuitTagGroup(tag);
    if (group === CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP) return;
    let members = byGroup.get(group);
    if (!members) {
      members = new Set<string>();
      byGroup.set(group, members);
    }
    members.add(tag);
  };
  for (const tags of Object.values(CIRCUIT_LIBRARY_TAG_GROUPS)) {
    for (const tag of tags) register(tag);
  }
  for (const alias of CIRCUIT_LIBRARY_TAG_ALIASES.keys()) register(alias);
  return new Map([...byGroup].map(([group, members]) => [group, [...members]]));
})();
export const ALL_KNOWN_CIRCUIT_LIBRARY_TAGS: readonly string[] = [
  ...new Set([...KNOWN_TAGS_BY_GROUP.values()].flat()),
];
export function knownTagsForCircuitGroup(group: string): readonly string[] {
  return KNOWN_TAGS_BY_GROUP.get(group) ?? [];
}
export function sanitizeCircuitTagGroups(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const groups = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (VALID_CIRCUIT_TAG_GROUPS.has(trimmed)) groups.add(trimmed);
  }
  return [...groups];
}
export function normalizeCircuitSearchText(value: string) {
  return value.trim().toLowerCase().replace(/\s+/gu, " ");
}
export function sanitizeCircuitTags(value: unknown, limit = 12): string[] {
  if (!Array.isArray(value)) return [];
  const tags = new Set<string>();
  for (const raw of value) {
    if (tags.size >= limit) break;
    if (typeof raw !== "string") continue;
    const cleaned = normalizeCircuitSearchText(
      raw.replace(/[^\p{L}\p{N}\s+/-]/gu, ""),
    );
    const tag = Array.from(cleaned).slice(0, 32).join("").trim();
    if (tag) tags.add(tag);
  }
  return [...tags];
}
export function parseCsvParam(raw: string | undefined) {
  return (
    raw
      ?.split(",")
      .map((x) => x.trim())
      .filter(Boolean) ?? []
  );
}
export function requestedComponentRanges(value: unknown) {
  const keys = new Set(Array.isArray(value) ? value : []);
  return CIRCUIT_LIBRARY_COMPONENT_RANGES.filter((r) => keys.has(r.key));
}
export function expandCircuitSearchTokens(query: string) {
  const tokens = normalizeCircuitSearchText(query).split(" ").filter(Boolean);
  return tokens.map((token, index) => {
    const variants = new Set([token]);
    // Phrase aliases can satisfy both words while literal words can still
    // match independently in different fields.
    for (const candidate of [
      token,
      [tokens[index - 1], token].join(" "),
      [token, tokens[index + 1]].join(" "),
    ]) {
      const alias = CIRCUIT_LIBRARY_TAG_ALIASES.get(candidate);
      if (alias) variants.add(alias);
    }
    return [...variants];
  });
}
export type CircuitLibraryOrder =
  "newest" | "oldest" | "parts" | "fewest" | "name" | "name-desc";
export function parseCircuitLibraryOrder(value: unknown): CircuitLibraryOrder {
  switch (value) {
    case "oldest":
    case "parts":
    case "fewest":
    case "name":
    case "name-desc":
      return value;
    default:
      return "newest";
  }
}
