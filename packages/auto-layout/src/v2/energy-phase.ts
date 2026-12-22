import {
  deriveElectricalTopologyProjection,
  deriveProjectNetNameProjection,
  drawnSwitchPhase,
  endpointKey,
  resolveCommittedDocumentLogicalNets,
} from "@icm/derived";
import {
  createReferenceIndex,
  deviceDescriptor,
  drawnSwitchControl,
  instanceBuiltInSubcircuit,
  libraryGateTerminals,
  nextReference,
} from "@icm/devices";
import {
  createEmptyProject,
  deriveStableId,
  foldNetName,
  projectScalarCellInterface,
  spellGreekLetters,
  type CircuitProject,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import type {
  SymbolResolver,
  SymbolResolverProjectContext,
} from "@icm/symbols";
import {
  addsGroundPin,
  cellReachesGround,
  encodeNetName,
  groundPinNameForDocument,
  implicitSupplyNetId,
  netCollisionKey,
  projectInstanceUsesDrawnPhase,
  reachableDocumentIds,
  spellPortCase,
  withImplicitMosSupplies,
  withPowerMarkerClaims,
  withRetargetBindings,
  type PortCaseMode,
} from "./energy-implicit-supplies.js";

type InternalTarget =
  | { kind: "cell-net"; netKey: string }
  | { kind: "no-connect"; endpoint: string; initialName: string }
  | { kind: "undriven-phase"; name: string }
  | { kind: "ground-passthrough"; name: string };

interface ExtractedNet {
  netKey: string;
  name: string;
  scope: "local" | "global";
  logicalId: string;
  baseNetIds: string[];
  implicitTags: string[];
}

interface ExtractedPort {
  id: string;
  name: string;
  netName: string;
  logicalNetId: string;
}

interface PinBinding {
  phaseControl?: boolean;
  target: InternalTarget;
  tag: string;
}

interface CellAnalysis {
  docId: string;
  ports: ExtractedPort[];
  nets: ExtractedNet[];
  noConnects: { endpoint: string; name: string }[];
  bubbledPhaseTokens: string[];
  pinBindings: PinBinding[];
  switchErrors: string[];
}

const GROUND_PORT_NAME = "VSS";

// The same order is used for every export mode. Reuse its collator
// across instance comparisons, including ties on case and accents.
const compareText = new Intl.Collator("en", { sensitivity: "base" }).compare;

export function instanceUsesDrawnPhase(
  inst: Instance,
  resolver: SymbolResolver,
  project?:
    Pick<CircuitProject, "componentDefinitions"> | SymbolResolverProjectContext,
): boolean {
  if (project && "documents" in project) {
    return projectInstanceUsesDrawnPhase(
      project as SymbolResolverProjectContext,
      inst,
    );
  }
  if (!project && resolver.projectContext) {
    return projectInstanceUsesDrawnPhase(resolver.projectContext, inst);
  }
  if (!project && resolver.resolvePhaseControl) {
    return resolver.resolvePhaseControl(inst);
  }
  const effectiveProject = project ?? resolver.projectContext;
  const binding = inst.netlist?.binding;
  if (
    binding?.kind === "subcircuit" ||
    binding?.kind === "external-subcircuit"
  ) {
    return resolver.resolvePhaseControl
      ? resolver.resolvePhaseControl(inst)
      : libraryGateTerminals(inst.symbolId).some((t) => Boolean(t.clock));
  }
  if (instanceBuiltInSubcircuit(effectiveProject ?? {}, inst)) {
    return false;
  }
  const desc = deviceDescriptor(inst.symbolId, effectiveProject);
  const ctrl = desc ? drawnSwitchControl(desc) : null;
  return ctrl === "phase" || ctrl === "chopper";
}

export function resolveDocumentImplicitNetlistSignatures(
  document: SchematicDocument,
  proj: ReturnType<typeof deriveElectricalTopologyProjection>,
  logicalNetIdentityForBaseNet: (
    proj: ReturnType<typeof deriveElectricalTopologyProjection>,
    doc: SchematicDocument,
    baseNetId: string,
  ) => unknown,
  resolver: SymbolResolver,
  project?: Pick<CircuitProject, "componentDefinitions">,
  phaseNets?: Set<string>,
): Record<string, unknown> {
  const fullContext =
    project && "documents" in project
      ? (project as SymbolResolverProjectContext)
      : resolver.projectContext;
  const effectiveProject = project ?? fullContext;
  const origBaseNetIds = new Set(document.nets.map((n) => n.id));
  const origDocIdentity = (baseNetId: string) => {
    if (!origBaseNetIds.has(baseNetId)) return undefined;
    return logicalNetIdentityForBaseNet(proj, document, baseNetId);
  };

  const baseDocsRaw = fullContext
    ? fullContext.documents.some((d) => d.id === document.id)
      ? fullContext.documents.map((d) => (d.id === document.id ? document : d))
      : [...fullContext.documents, document]
    : [document];
  const topId = fullContext?.topDocumentId ?? document.id;
  const baseProjectRaw: CircuitProject = {
    ...createEmptyProject(document.id, document.name),
    ...(fullContext?.externalSubcircuitDefinitions
      ? {
          externalSubcircuitDefinitions:
            fullContext.externalSubcircuitDefinitions,
        }
      : {}),
    ...(effectiveProject?.componentDefinitions
      ? { componentDefinitions: effectiveProject.componentDefinitions }
      : {}),
    topDocumentId: topId,
    documents: baseDocsRaw,
  };
  const retargetedProject = withRetargetBindings(baseProjectRaw);
  const rawDocsById = new Map(
    retargetedProject.documents.map((d) => [d.id, d]),
  );
  const reachableFromTop =
    topId !== document.id &&
    reachableDocumentIds(rawDocsById, topId).includes(document.id);
  const exportRootIds = reachableFromTop ? [document.id, topId] : [document.id];

  const signaturesByMode: Record<string, unknown> = {};

  for (const format of ["spice", "spectre"] as const) {
    for (const profile of ["native", "cadence-bang"] as const) {
      for (const groundMode of ["global", "pin"] as const) {
        for (const exportRootId of exportRootIds) {
          const modeKey =
            exportRootId === document.id
              ? `${format}:${profile}:${groundMode}`
              : `${format}:${profile}:${groundMode}:top`;
          const suppResult = withImplicitMosSupplies(retargetedProject, {
            format,
            rootDocumentId: exportRootId,
            rootAsTopLevel: groundMode === "global",
            groundPin: groundMode,
          });
          const docsWithMarkers = suppResult.project.documents.map((d) =>
            withPowerMarkerClaims(d, effectiveProject),
          );
          const documentsById = new Map(docsWithMarkers.map((d) => [d.id, d]));
          const projectForProjection: CircuitProject = {
            ...suppResult.project,
            topDocumentId: exportRootId,
            documents: docsWithMarkers,
          };
          const projectedByDoc =
            deriveProjectNetNameProjection(projectForProjection).byDocumentId;
          const reachableOrder = reachableDocumentIds(
            documentsById,
            exportRootId,
          );
          const analyzedById = new Map<string, CellAnalysis>();

          for (const docId of reachableOrder) {
            const cellDoc = documentsById.get(docId)!;
            const printedAsSubcircuit = !(
              groundMode === "global" && docId === exportRootId
            );
            const projectedNames = projectedByDoc.get(docId) ?? new Map();
            const logicalNets = resolveCommittedDocumentLogicalNets(cellDoc);
            const referenceIndex = createReferenceIndex(
              cellDoc,
              effectiveProject,
            );
            const syntheticReferences = new Map<string, string>();
            const reservedReferences = new Set(
              referenceIndex.byReference.keys(),
            );
            for (const inst of [...cellDoc.instances].sort((a, b) =>
              a.id.localeCompare(b.id),
            )) {
              if (inst.reference) continue;
              const policy = referenceIndex.policyByInstanceId.get(inst.id);
              if (!policy) continue;
              const ref = nextReference(referenceIndex, policy, {
                reservedReferences,
              });
              if (!ref) continue;
              syntheticReferences.set(inst.id, ref);
              reservedReferences.add(ref.toLowerCase());
            }
            const sortedInstances = [...cellDoc.instances].sort((a, b) => {
              const left = a.reference ?? syntheticReferences.get(a.id) ?? a.id;
              const right =
                b.reference ?? syntheticReferences.get(b.id) ?? b.id;
              return compareText(left, right) || a.id.localeCompare(b.id);
            });
            const scalarInterface = projectScalarCellInterface(cellDoc.netlist);
            const cellPinInstanceIds = new Set(
              scalarInterface.ports.flatMap(
                (port) => port.interfaceInstanceIds,
              ),
            );

            const occupiedNames = new Map<string, string>();
            const formalTerminalByLogicalId = new Map<string, string>();
            for (const port of scalarInterface.ports) {
              for (const netId of port.netIds) {
                const logicalId =
                  logicalNets.byBaseNetId.get(netId)?.id ?? netId;
                const prior = formalTerminalByLogicalId.get(logicalId);
                if (prior && foldNetName(prior) !== port.key) continue;
                formalTerminalByLogicalId.set(logicalId, port.name);
              }
            }
            for (const logicalNet of logicalNets.groups) {
              const projectedName = projectedNames.get(logicalNet.id);
              const authoritativeName =
                logicalNet.scope === "global"
                  ? (projectedName?.preferredSpelling ?? logicalNet.name)
                  : (formalTerminalByLogicalId.get(logicalNet.id) ??
                    (logicalNet.name
                      ? (projectedName?.preferredSpelling ?? logicalNet.name)
                      : undefined));
              if (!authoritativeName) continue;
              const encoded = encodeNetName(
                authoritativeName,
                logicalNet.scope ?? "local",
                format,
                profile,
              );
              if (encoded.ok && !occupiedNames.has(encoded.collisionKey)) {
                occupiedNames.set(encoded.collisionKey, logicalNet.id);
              }
            }

            const nameByBaseNetId = new Map<string, string>();
            let generatedIndex = 0;
            for (const logicalNet of logicalNets.groups) {
              const projectedName = projectedNames.get(logicalNet.id);
              let name =
                logicalNet.scope === "global"
                  ? (projectedName?.preferredSpelling ?? logicalNet.name)
                  : (formalTerminalByLogicalId.get(logicalNet.id) ??
                    (logicalNet.name
                      ? (projectedName?.preferredSpelling ?? logicalNet.name)
                      : undefined));
              if (!name) {
                const memberNetIds = new Set(logicalNet.baseNetIds);
                const hints = cellDoc.connectivityEvidence.filter(
                  (
                    ev,
                  ): ev is Extract<
                    SchematicDocument["connectivityEvidence"][number],
                    { kind: "net-name-hint" }
                  > =>
                    ev.kind === "net-name-hint" && memberNetIds.has(ev.netId),
                );
                const namesByFolded = new Map<string, string>();
                for (const hint of hints) {
                  const folded = foldNetName(hint.sourceName);
                  if (!namesByFolded.has(folded)) {
                    namesByFolded.set(folded, hint.sourceName);
                  }
                }
                if (namesByFolded.size === 1) {
                  const preferredName = [...namesByFolded.values()][0]!;
                  const encodedHint = encodeNetName(
                    preferredName,
                    logicalNet.scope ?? "local",
                    format,
                    profile,
                  );
                  if (encodedHint.ok) {
                    name = preferredName;
                    let encodedName = encodedHint;
                    let suffix = 2;
                    while (occupiedNames.has(encodedName.collisionKey)) {
                      name = `${preferredName}__${suffix}`;
                      suffix += 1;
                      const nextEncoded = encodeNetName(
                        name,
                        logicalNet.scope ?? "local",
                        format,
                        profile,
                      );
                      if (!nextEncoded.ok) break;
                      encodedName = nextEncoded;
                    }
                  }
                }
              }
              if (!name && logicalNet.scope !== "global") {
                let encodedGenerated: ReturnType<typeof encodeNetName>;
                do {
                  name = `net${generatedIndex}`;
                  generatedIndex += 1;
                  encodedGenerated = encodeNetName(
                    name,
                    "local",
                    format,
                    profile,
                  );
                } while (
                  encodedGenerated.ok &&
                  occupiedNames.has(encodedGenerated.collisionKey)
                );
              }
              if (!name) continue;
              const encoded = encodeNetName(
                name,
                logicalNet.scope ?? "local",
                format,
                profile,
              );
              if (!encoded.ok) continue;
              if (!occupiedNames.has(encoded.collisionKey)) {
                occupiedNames.set(encoded.collisionKey, logicalNet.id);
              }
              for (const netId of logicalNet.baseNetIds) {
                nameByBaseNetId.set(netId, encoded.token);
              }
            }

            const implicitMap = suppResult.implicitTerminalTagsByDoc.get(docId);
            const implicitVddId = implicitSupplyNetId(docId, "VDD");
            const implicitZeroId = implicitSupplyNetId(docId, "0");

            const extractedNets: ExtractedNet[] = [];
            const emittedNames = new Set<string>();
            const targetByAuthoredName = new Map<string, InternalTarget>();
            const netEntries: {
              getName: () => string;
              target: InternalTarget;
            }[] = [];

            for (const logicalNet of logicalNets.groups) {
              const baseNetId = logicalNet.baseNetIds[0]!;
              const token = nameByBaseNetId.get(baseNetId);
              if (!token) continue;
              const target: InternalTarget = {
                kind: "cell-net",
                netKey: logicalNet.id,
              };
              if (
                logicalNet.name &&
                !targetByAuthoredName.has(foldNetName(logicalNet.name))
              ) {
                targetByAuthoredName.set(foldNetName(logicalNet.name), target);
              }
              const cKey = netCollisionKey(token, format);
              if (emittedNames.has(cKey)) continue;
              emittedNames.add(cKey);
              const tags = new Set<string>();
              for (const bid of logicalNet.baseNetIds) {
                for (const tag of implicitMap?.get(bid) ?? []) tags.add(tag);
                if (bid === implicitVddId) tags.add("implicit-supply:VDD");
                if (bid === implicitZeroId) tags.add("implicit-supply:0");
              }
              const enet: ExtractedNet = {
                netKey: logicalNet.id,
                name: token,
                scope: logicalNet.scope ?? "local",
                logicalId: logicalNet.id,
                baseNetIds: [...logicalNet.baseNetIds],
                implicitTags: [...tags].sort(),
              };
              extractedNets.push(enet);
              netEntries.push({ getName: () => enet.name, target });
            }

            const ports: ExtractedPort[] = scalarInterface.ports.flatMap(
              (port) => {
                const rep = port.netIds[0];
                if (!rep) return [];
                const logicalNet = logicalNets.byBaseNetId.get(rep);
                const encodedPort = encodeNetName(
                  port.name,
                  logicalNet?.scope ?? "local",
                  format,
                  profile,
                );
                if (!encodedPort.ok) return [];
                return [
                  {
                    id: rep,
                    name: encodedPort.token,
                    netName: nameByBaseNetId.get(rep) ?? port.name,
                    logicalNetId: logicalNet?.id ?? rep,
                  },
                ];
              },
            );

            const noConnects: { endpoint: string; name: string }[] = [];
            let noConnectIndex = 1;
            for (const nc of [...cellDoc.noConnects].sort((a, b) =>
              a.id.localeCompare(b.id),
            )) {
              let generated = "";
              let encodedGenerated: ReturnType<typeof encodeNetName>;
              do {
                generated = `NC${String(noConnectIndex).padStart(4, "0")}`;
                noConnectIndex += 1;
                encodedGenerated = encodeNetName(
                  generated,
                  "local",
                  format,
                  profile,
                );
              } while (
                encodedGenerated.ok &&
                occupiedNames.has(encodedGenerated.collisionKey)
              );
              if (encodedGenerated.ok) {
                occupiedNames.set(encodedGenerated.collisionKey, nc.id);
                generated = encodedGenerated.token;
              }
              const endpoint = endpointKey(nc.endpoint);
              noConnects.push({ endpoint, name: generated });
              netEntries.push({
                getName: () => generated,
                target: {
                  kind: "no-connect",
                  endpoint,
                  initialName: generated,
                },
              });
            }

            if (
              groundMode === "pin" &&
              printedAsSubcircuit &&
              cellReachesGround(docId, documentsById, effectiveProject)
            ) {
              const groundRaw = groundPinNameForDocument(cellDoc);
              const encodedGround = encodeNetName(
                groundRaw,
                "local",
                format,
                profile,
              );
              const groundToken = encodedGround.ok
                ? encodedGround.token
                : groundRaw;
              const groundNet = extractedNets.find((n) => n.name === "0");
              const authoredPin = groundNet
                ? ports.find((p) => p.netName === groundNet.name)
                : undefined;
              if (authoredPin && groundNet) {
                groundNet.name = authoredPin.name;
                groundNet.scope = "local";
                authoredPin.netName = authoredPin.name;
                targetByAuthoredName.set(foldNetName("0"), {
                  kind: "cell-net",
                  netKey: groundNet.netKey,
                });
              } else if (groundNet) {
                groundNet.name = groundToken;
                groundNet.scope = "local";
                targetByAuthoredName.set(foldNetName("0"), {
                  kind: "cell-net",
                  netKey: groundNet.netKey,
                });
                ports.push({
                  id: groundNet.baseNetIds[0]!,
                  name: groundToken,
                  netName: groundToken,
                  logicalNetId: groundNet.logicalId,
                });
              } else {
                const target: InternalTarget = {
                  kind: "ground-passthrough",
                  name: groundToken,
                };
                netEntries.push({ getName: () => groundToken, target });
                targetByAuthoredName.set(foldNetName("0"), target);
                ports.push({
                  id: deriveStableId(
                    "netlist",
                    "ground-port",
                    docId,
                    GROUND_PORT_NAME,
                  ),
                  name: groundToken,
                  netName: groundToken,
                  logicalNetId: deriveStableId(
                    "netlist",
                    "ground-port",
                    docId,
                    GROUND_PORT_NAME,
                  ),
                });
              }
            }

            const existingTarget = (
              candidateName: string,
            ): InternalTarget | undefined => {
              const authored = targetByAuthoredName.get(
                foldNetName(candidateName),
              );
              if (authored) return authored;
              const encoded = encodeNetName(
                candidateName,
                "local",
                format,
                profile,
              );
              if (!encoded.ok) return undefined;
              return netEntries.find(
                (entry) =>
                  entry.getName().toLowerCase() === encoded.token.toLowerCase(),
              )?.target;
            };

            const pinBindings: PinBinding[] = [];
            const switchErrors: string[] = [];
            const ownUndrivenTokens: string[] = [];
            const ownUndrivenSet = new Set<string>();

            for (const inst of sortedInstances) {
              if (cellPinInstanceIds.has(inst.id)) continue;
              if (!projectInstanceUsesDrawnPhase(projectForProjection, inst))
                continue;
              const authoredRef =
                inst.reference ?? syntheticReferences.get(inst.id);
              const spelledRef =
                authoredRef === undefined
                  ? undefined
                  : spellGreekLetters(authoredRef);
              const drawnPhase = drawnSwitchPhase(cellDoc, inst);
              const phase = drawnPhase
                ? ([drawnPhase.drawnName, drawnPhase.name].find(
                    (candidate) =>
                      candidate !== undefined &&
                      existingTarget(candidate) !== undefined,
                  ) ?? drawnPhase.name)
                : spelledRef;

              const desc = deviceDescriptor(inst.symbolId, effectiveProject);
              const ctrl = desc ? drawnSwitchControl(desc) : null;
              if (ctrl !== "chopper" && docId === document.id) {
                const cnTarget: InternalTarget = targetByAuthoredName.get(
                  foldNetName("0"),
                ) ?? { kind: "ground-passthrough", name: "0" };
                pinBindings.push({
                  target: cnTarget,
                  tag: `sw:${inst.id}:CN`,
                });
              }
              if (phase === undefined) {
                if (docId === document.id) {
                  switchErrors.push(`${inst.id}:missing-reference`);
                }
                continue;
              }
              const encoded = encodeNetName(phase, "local", format, profile);
              if (!encoded.ok) {
                if (docId === document.id) {
                  switchErrors.push(`${inst.id}:unreadable:${phase}`);
                }
                continue;
              }
              let hit = existingTarget(phase);
              if (!hit) {
                const token = encoded.token;
                hit = { kind: "undriven-phase", name: token };
                netEntries.push({ getName: () => token, target: hit });
                if (!ownUndrivenSet.has(token)) {
                  ownUndrivenSet.add(token);
                  ownUndrivenTokens.push(token);
                }
              }
              if (docId === document.id) {
                pinBindings.push({
                  phaseControl: true,
                  target: hit,
                  tag: `sw:${inst.id}:CP`,
                });
              }
            }

            const bubbledPhaseTokens: string[] = [];
            const bubbledSet = new Set<string>();
            if (printedAsSubcircuit) {
              for (const token of ownUndrivenTokens) {
                bubbledPhaseTokens.push(token);
                bubbledSet.add(token);
                ports.push({
                  id: deriveStableId("netlist", "switch-phase", docId, token),
                  name: token,
                  netName: token,
                  logicalNetId: deriveStableId(
                    "netlist",
                    "switch-phase",
                    docId,
                    token,
                  ),
                });
              }
            }

            for (const inst of sortedInstances) {
              if (cellPinInstanceIds.has(inst.id)) continue;
              const binding = inst.netlist?.binding;
              if (binding?.kind !== "subcircuit") continue;
              const child = analyzedById.get(binding.childDocumentId);
              if (!child) continue;
              if (
                groundMode === "pin" &&
                docId === document.id &&
                addsGroundPin(child.docId, documentsById, effectiveProject)
              ) {
                const callerGnd = targetByAuthoredName.get(foldNetName("0"));
                if (callerGnd) {
                  pinBindings.push({
                    target: callerGnd,
                    tag: `sub:${inst.id}:ground`,
                  });
                }
              }
              for (const token of child.bubbledPhaseTokens) {
                let existing = netEntries.find(
                  (entry) =>
                    entry.getName().toLowerCase() === token.toLowerCase(),
                )?.target;
                if (!existing) {
                  existing = { kind: "undriven-phase", name: token };
                  netEntries.push({ getName: () => token, target: existing });
                  if (printedAsSubcircuit && !bubbledSet.has(token)) {
                    bubbledSet.add(token);
                    bubbledPhaseTokens.push(token);
                    ports.push({
                      id: deriveStableId(
                        "netlist",
                        "switch-phase",
                        docId,
                        token,
                      ),
                      name: token,
                      netName: token,
                      logicalNetId: deriveStableId(
                        "netlist",
                        "switch-phase",
                        docId,
                        token,
                      ),
                    });
                  }
                }
                if (docId === document.id) {
                  pinBindings.push({
                    phaseControl: true,
                    target: existing,
                    tag: `sub:${inst.id}:${token}`,
                  });
                }
              }
            }

            if (groundMode === "pin" && printedAsSubcircuit) {
              const rank = (port: ExtractedPort) => {
                const domain = logicalNets.byId.get(
                  port.logicalNetId,
                )?.powerDomain;
                if (domain === "vdd" || port.name.toUpperCase() === "VDD") {
                  return 0;
                }
                if (domain === "ground" || port.name.toUpperCase() === "VSS") {
                  return 1;
                }
                return 2;
              };
              for (const port of ports) {
                if (rank(port) === 2) continue;
                const match = extractedNets.find(
                  (n) => n.name === port.netName,
                );
                if (match) match.scope = "local";
              }
              ports.sort((left, right) => rank(left) - rank(right));
            }

            analyzedById.set(docId, {
              docId,
              ports,
              nets: extractedNets,
              noConnects,
              bubbledPhaseTokens,
              pinBindings,
              switchErrors,
            });
          }

          const globalCollisionKeys = new Set<string>(["0"]);
          for (const cell of analyzedById.values()) {
            for (const net of cell.nets) {
              if (net.scope === "global") {
                globalCollisionKeys.add(netCollisionKey(net.name, format));
              }
            }
          }

          const rootCell = analyzedById.get(document.id)!;
          const portCases: readonly PortCaseMode[] =
            rootCell.ports.length > 0 ? ["none", "upper", "lower"] : ["none"];

          for (const portCase of portCases) {
            const netRenames = new Map<string, string>();
            const finalPorts = rootCell.ports.map((p) => {
              const nextName = spellPortCase(p.name, portCase);
              netRenames.set(p.netName, nextName);
              return nextName;
            });
            const renamed = (rawName: string) =>
              netRenames.get(rawName) ?? rawName;
            const netByKey = new Map(rootCell.nets.map((n) => [n.netKey, n]));

            const resolveTargetName = (target: InternalTarget): string => {
              if (target.kind === "cell-net") {
                return renamed(netByKey.get(target.netKey)!.name);
              }
              if (target.kind === "no-connect")
                return renamed(target.initialName);
              return renamed(target.name);
            };

            interface Bucket {
              origNets: Set<string>;
              noConnects: Set<string>;
              portRefs: Set<string>;
              implicitPins: Set<string>;
              globalToken: string | null;
              hasUndrivenPhase: boolean;
            }
            const buckets = new Map<string, Bucket>();
            const ensureBucket = (rawName: string): Bucket => {
              const fKey = netCollisionKey(rawName, format);
              let b = buckets.get(fKey);
              if (!b) {
                b = {
                  origNets: new Set(),
                  noConnects: new Set(),
                  portRefs: new Set(),
                  implicitPins: new Set(),
                  globalToken: globalCollisionKeys.has(fKey) ? fKey : null,
                  hasUndrivenPhase: false,
                };
                buckets.set(fKey, b);
              }
              return b;
            };

            for (const net of rootCell.nets) {
              const fName = renamed(net.name);
              const b = ensureBucket(fName);
              const seenIdent = new Set<string>();
              for (const bid of net.baseNetIds) {
                const idObj = origDocIdentity(bid);
                if (idObj === undefined) continue;
                const str = JSON.stringify(idObj);
                if (!seenIdent.has(str)) {
                  seenIdent.add(str);
                  b.origNets.add(str);
                }
              }
              for (const tag of net.implicitTags) b.implicitPins.add(tag);
            }
            for (const nc of rootCell.noConnects) {
              ensureBucket(renamed(nc.name)).noConnects.add(nc.endpoint);
            }
            finalPorts.forEach((pName, idx) => {
              ensureBucket(pName).portRefs.add(`${idx}:${pName}`);
            });
            for (const binding of rootCell.pinBindings) {
              // A drawn clock can name a physical bias net without a
              // terminal on it. Collect the union over export modes.
              if (
                phaseNets &&
                binding.phaseControl &&
                binding.target.kind === "cell-net"
              ) {
                for (const id of netByKey.get(binding.target.netKey)!
                  .baseNetIds)
                  phaseNets.add(id);
              }
              const b = ensureBucket(resolveTargetName(binding.target));
              b.implicitPins.add(binding.tag);
              if (binding.target.kind === "undriven-phase") {
                b.hasUndrivenPhase = true;
              }
            }

            const keptBuckets = [...buckets.entries()]
              .filter(
                ([, b]) =>
                  b.globalToken !== null ||
                  b.portRefs.size > 0 ||
                  b.implicitPins.size > 0 ||
                  b.origNets.size + b.noConnects.size > 1,
              )
              .map(([fKey, b]) => ({
                externalToken:
                  b.globalToken !== null
                    ? b.globalToken
                    : b.hasUndrivenPhase && b.portRefs.size === 0
                      ? fKey
                      : null,
                origNets: [...b.origNets].sort(),
                noConnects: [...b.noConnects].sort(),
                portRefs: [...b.portRefs].sort(),
                implicitPins: [...b.implicitPins].sort(),
              }))
              .sort((a, b) =>
                JSON.stringify(a).localeCompare(JSON.stringify(b)),
              );

            signaturesByMode[`${modeKey}:${portCase}`] = {
              ports: finalPorts,
              switchErrors: [...rootCell.switchErrors].sort(),
              buckets: keptBuckets,
            };
          }
        }
      }
    }
  }

  return signaturesByMode;
}
