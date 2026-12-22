import type { DerivedRect, Point, SchematicDocument } from "@icm/model";
import type {
  AutoLayoutDiagnostic,
  Placement,
  RecognizedGroup,
} from "../types.js";

/** Hard electrical, ERC, and geometric safety invariants for Gate 0. */
export interface Gate0Report {
  ok: boolean;
  missingConnections: number;
  floatingPins: number;
  unplacedInstances: number;
  unsafeProblems: number;
  terminalEquivalent: boolean;
  logicalTerminalEquivalent: boolean;
  electricalDefinitionEquivalent: boolean;
  lostNameClaim: string | undefined;
  criticalVisualViolations: Record<string, number>;
  introducedLabelOwnership: number;
  introducedErcCount: number;
  reasons: string[];
}

/** Four-tier scale-normalized layout energy anchored to analog first principles. */
export interface EnergyBreakdownV2 extends RoutingEnergyV2 {
  details: RoutingEnergyV2["details"] & {
    displacedBridges: number;
    crowdedCrossings: number;
    controlCrossings: number;
    splitDividers: number;
    splitMirrorPairs: number;
    splitOutputColumns: number;
    seriesSeparation: number;
    parallelSeparation: number;
    misalignedDrives: number;
    reverseControls: number;
    misalignedLoads: number;
    tailOffset: number;
    wireStruckLabels: number;
    wireSeparatedLabels: number;
    elevatedGroundMarkers: number;
    buriedRailSources: number;
    openInteriorPorts: number;
    tightGrazedPorts: number;
    fourWayJunctions: number;
    crowdedJunctions: number;
    offCenterPassives: number;
    standaloneRightGates: number;
    tightSymbolWires: number;
  };
}

export interface RoutingEnergyV2 {
  total: number;
  topo: number;
  struct: number;
  route: number;
  space: number;
  details: {
    envelopeBreaches: number;
    upsideDownLabels: number;
    crossings: number;
    signalCrossings: number;
    railCrossings: number;
    crossCoupledExemptCrossings: number;
    potentialInversions: number;
    transistorOrientationViolations: number;
    forwardFlowInversions: number;
    forwardFlowOpportunities: number;
    symmetryViolations: number;
    brokenStacks: number;
    unalignedMirrorGates: number;
    motifIntrusions: number;
    buriedSupplyMarkers: number;
    interiorSignalPorts: number;
    enclosedSignalPorts: number;
    diffPassiveAsymmetry: number;
    bends: number;
    sidewaysDepartures: number;
    visibleCorners: number;
    wireLength: number;
    normalizedDetour: number;
    outOfCorridorGrids: number;
    collinearAbutments: number;
    labelClearance: number;
    labelOverlaps: number;
    labelOwnerDistance: number;
    aspectRatio: number;
    voidRatio: number;
  };
}

/** Structural fidelity and paired energy comparison against a human reference drawing. */
export interface HumanComparisonMetricsV2 {
  outcome: "better" | "tie" | "worse";
  humanEnergy: EnergyBreakdownV2;
  resultEnergy: EnergyBreakdownV2;
  deltas: {
    energy: number;
    crossings: number;
    visibleCorners: number;
    brokenStacks: number;
    symmetryViolations: number;
    potentialInversions: number;
  };
  fidelity: {
    potentialOrderAgreement: number | null;
    potentialPairs: number;
    signalFlowAgreement: number | null;
    signalPairs: number;
    symmetryRetention: number | null;
    humanSymmetricPairs: number;
    dcColumnRetention: number | null;
    humanDcColumns: number;
  };
}

export interface PoseOptionV2 {
  rotation: Placement["rotation"];
  mirror: Placement["mirror"];
  /** Pin local offsets at origin (0, 0) after rotation/mirror, integer-rounded. */
  pinOffsets: ReadonlyMap<
    string,
    {
      contact: Point;
      landing: Point;
      outward: Point;
      finePitch: boolean;
      role: string;
      visible: boolean;
    }
  >;
  inkBounds: DerivedRect;
  hitBounds: DerivedRect;
  strokes: readonly (readonly [Point, Point])[];
}

export interface CompiledInstanceV2 {
  id: string;
  symbolId: string;
  reference: string | undefined;
  deviceClass?: ReturnType<
    typeof import("./energy-net-conventions.js").deviceClassV2
  >;
  kind:
    | "mos"
    | "bjt"
    | "passive"
    | "diode"
    | "source"
    | "block"
    | "port"
    | "ground"
    | "vdd"
    | "other";
  fixed: boolean;
  poses: readonly PoseOptionV2[];
  /** Approximate reserved label ink box size (width, height) for unlocked instance labels. */
  labelSize: { width: number; height: number };
  /** Preferred side for label reservation relative to body box. */
  preferredLabelSide: "left" | "right" | "top" | "bottom";
  /** Preferred gate or signed-input facing for directed signal flow. */
  rightFacing: boolean;
  polarity?: "n" | "p";
  channel?: { drain: string; gate: string; source: string };
  conductingChannel?: readonly [string, string];
}

export interface VerticalColumnV2 {
  id: string;
  members: string[];
  parallelPassives?: true;
  role: "bias" | "signal" | "load" | "tail" | "other";
}

export interface SymmetryUnitV2 {
  id: string;
  pairs: readonly [string, string][];
  axis: readonly string[];
  /** Optional mirror-facing convention ("outward" for diff pair, "inward" for mirror/cross-coupled). */
  defaultLeftPoseMirror: Placement["mirror"];
  tailSubpairs?: readonly import("./tail-subpairs.js").TailSubpairsV2[];
}

export interface MirrorGroupV2 {
  id: string;
  diodeId?: string;
  memberIds: readonly string[];
  gateNetId: string;
}

export interface PassiveModuleV2 {
  id: string;
  kind: "two-port-bridge" | "rail-attachment";
  memberIds: string[];
  netA: string;
  netB: string;
  isFeedback: boolean;
}

export interface StageNodeV2 {
  id: string;
  role: "bias" | "input" | "gain" | "output" | "passive" | "other";
  rank: number;
  columns: VerticalColumnV2[];
  symmetry?: SymmetryUnitV2;
  memberIds: string[];
}

export interface CompiledNetV2 {
  netId: string;
  logicalNetId: string;
  hasNonDiodeDriver: boolean;
  diodeOnlyDriver: boolean;
  role: "supply" | "ground" | "input" | "output" | "internal";
  isRail: boolean;
  /** Visible non-bulk terminals that must be physically joined (or cluster-decoupled). */
  terminals: { instanceId: string; pinName: string; role: string }[];
  policy: "wire-tree" | "rail-trunk" | "local-markers" | "local-port-clusters";
  hasPowerClaim: boolean;
  markerSymbolId?: "ground" | "vdd-port";
}

export interface CompiledCircuitIR {
  source: SchematicDocument;
  /** Document after netlist presentation (if any), before route cleanup. */
  presentedSource: SchematicDocument;
  /** Document after netlist presentation (if any) and route/junction cleanup. */
  cleaned: SchematicDocument;
  cleanupEdits: readonly import("@icm/edit-engine").SchematicEdit[];
  freedAnnotations: readonly import("@icm/model").Annotation[];
  frozenPinGroups: ReturnType<typeof import("../route.js").freezePinGroups>;
  roles: import("../net-roles.js").NetRoles;
  groups: RecognizedGroup[];
  instances: ReadonlyMap<string, CompiledInstanceV2>;
  nets: ReadonlyMap<string, CompiledNetV2>;
  stages: StageNodeV2[];
  sharedStageAxes: ReadonlyMap<string, string>;
  feedbackModules: PassiveModuleV2[];
  bridgeModules: PassiveModuleV2[];
  attachmentModules: PassiveModuleV2[];
  stacks: readonly import("../stack-snap.js").Stack[];
  columnAlignmentStacks: readonly import("../stack-snap.js").Stack[];
  sourceOnlyNets: ReadonlySet<string>;
  columnStackPassiveIds: ReadonlySet<string>;
  mirrorGroups: readonly MirrorGroupV2[];
  crossCoupledPairs: readonly [string, string][];
  potentialRanks: ReadonlyMap<string, number>;
  forwardRanks: ReadonlyMap<string, number>;
  feedbackDevices: ReadonlySet<string>;
  passSwitches: {
    ids: ReadonlySet<string>;
    complements: ReadonlyMap<string, string>;
  };
  flowPairs: readonly { aId: string; bId: string; sign: 1 | -1 }[];
  nonPolarPassiveIds: ReadonlySet<string>;
  effectiveRails: ReadonlyMap<string, "supply" | "ground">;
  logicalRoles: import("../net-roles.js").NetRoles;
  /** Extra ground/vdd markers synthesized for local-rail exploration, if authorized. */
  localRailEligible: ReadonlySet<string>;
  /** Initial source diagnostics (e.g. from netlist presentation or lock conflict). */
  earlyDiagnostics: AutoLayoutDiagnostic[];
  blockedError?: AutoLayoutDiagnostic;
  grid: number;
  /** Source envelope top-left corner for R10 anchor preservation. */
  sourceAnchor: Point;
}

export interface PlacementCandidateV2 {
  requiredSeed?: boolean;
  compactSpacing?: boolean;
  alignedStageRowIds?: ReadonlySet<string>;
  bandByInstance?: ReadonlyMap<string, number>;
  placements: Map<string, Placement>;
  /** Independent terminal groups on an authored Base Net with multiple markers. */
  localRailClusters?: ReadonlyMap<string, CompiledNetV2["terminals"][]>;
  /** Extra rail markers materialized for local-rail mode (if chosen). */
  addedMarkers: {
    id: string;
    symbolId: "ground" | "vdd-port";
    netId: string;
    hostInstanceId: string;
    hostPinName: string;
    placement: Placement;
  }[];
  /** Label boxes reserved around placed instances (used by router soft avoidance). */
  reservedLabelBoxes: DerivedRect[];
  proxyEnergy: number;
  tag: string;
}

export interface RoutedNetResultV2 {
  netId: string;
  /** Terminal ownership for a local tree on a shared Base Net. */
  terminals?: CompiledNetV2["terminals"];
  polylines: Point[][];
  junctions: Point[];
  octilinear: Point[][];
}

export interface RoutedLayoutV2 {
  candidate: PlacementCandidateV2;
  envelopeBreaches: number;
  routes: RoutedNetResultV2[];
  crossings: number;
  railCrossings: number;
  bends: number;
  sidewaysDepartures: number;
  wireLength: number;
  unroutedNets: string[];
  /** Approximate routed energy used to rank finalist routed layouts. */
  routedEnergy: number;
}
