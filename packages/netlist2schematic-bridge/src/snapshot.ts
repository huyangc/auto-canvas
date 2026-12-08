import { classifyNets } from "@icm/auto-layout";
import {
  isVisibleEndpoint,
  resolveEndpointConnection,
  resolveCommittedDocumentLogicalNets,
} from "@icm/derived";
import {
  hasBuiltInSubcircuitInterface,
  subcircuitDescriptor,
} from "@icm/devices";
import {
  CURRENT_MODEL_SCHEMA_VERSION,
  type CircuitProject,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import {
  builtInSymbols,
  createProjectSymbolResolver,
  drawnPinNames,
  type ResolvedSymbol,
} from "@icm/symbols";
import { sha256 } from "./python-json.js";

export const directions = {
  east: [1, 0],
  west: [-1, 0],
  north: [0, -1],
  south: [0, 1],
} as const;
export type Direction = keyof typeof directions;
export function compass(x?: number, y?: number): Direction | undefined {
  return (Object.keys(directions) as Direction[]).find(
    (k) => directions[k][0] === x && directions[k][1] === y,
  );
}

function symbolData(found: ResolvedSymbol) {
  return { definition: found.definition, variant: found.variant ?? null };
}

type SymbolData = {
  definition: ResolvedSymbol["definition"];
  variant:
    | (NonNullable<ResolvedSymbol["variant"]> & {
        primitives?: ResolvedSymbol["definition"]["primitives"];
      })
    | null;
};
export interface Snapshot {
  protocolVersion: number;
  nativeModelVersion: number;
  source: { path: string; sha256: string };
  documentId: string;
  project: CircuitProject;
  symbols: Record<
    string,
    SymbolData & {
      pins: {
        name: string;
        at: { x: number; y: number };
        landing: { x: number; y: number };
        direction: Direction;
      }[];
      builtInSubcircuit?: NonNullable<ReturnType<typeof subcircuitDescriptor>>;
    }
  >;
  markerSymbols: Record<
    string,
    SymbolData & {
      contact?: {
        at: { x: number; y: number };
        landing: { x: number; y: number };
      };
    }
  >;
  logicalNets: ReturnType<typeof resolveCommittedDocumentLogicalNets>["groups"];
  netRoles: Record<string, string>;
}

export function snapshotDocument(
  project: CircuitProject,
  documentId: string,
  sourceBytes: Uint8Array,
  sourcePath = "<memory>",
): Snapshot {
  const document = project.documents.find((d) => d.id === documentId);
  if (!document) throw new Error(`Unknown Document ${documentId}`);
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const symbolSnapshot = (instance: Instance) => {
    const found = resolver.resolve(instance.symbolId, instance.symbolVariantId);
    if (!found) throw new Error(`Unresolved symbol ${instance.symbolId}`);
    const local: SchematicDocument = {
      ...document,
      instances: document.instances.map((i) =>
        i.id !== instance.id
          ? i
          : {
              ...i,
              placement: {
                position: { x: 0, y: 0 },
                rotation: 0,
                mirror: "none",
              },
            },
      ),
    };
    const pins = drawnPinNames(found).flatMap((name) => {
      const endpoint = {
        kind: "terminal",
        instanceId: instance.id,
        pinName: name,
      } as const;
      if (!isVisibleEndpoint(local, resolver, endpoint)) return [];
      const geometry = resolveEndpointConnection(local, resolver, endpoint);
      if (!geometry) return [];
      const direction = compass(geometry.outward?.x, geometry.outward?.y);
      if (!direction)
        throw new Error(`Nonorthogonal pin ${instance.id}.${name}`);
      return [
        {
          name,
          at: geometry.contactPoint,
          landing: geometry.gridLanding,
          direction,
        },
      ];
    });
    const definition = project.componentDefinitions?.find(
      (d) => d.symbol.id === instance.symbolId,
    );
    const descriptor =
      (!definition || hasBuiltInSubcircuitInterface(definition)) &&
      subcircuitDescriptor(instance.symbolId, project);
    return {
      ...symbolData(found),
      pins,
      ...(descriptor ? { builtInSubcircuit: descriptor } : {}),
    };
  };
  const markerSymbols: Snapshot["markerSymbols"] = {};
  for (const id of ["ground", "vdd-port"]) {
    const found = resolver.resolve(id);
    if (!found) continue;
    const pin = found.definition.pins[0];
    const placement = {
      position: { x: 0, y: 0 },
      rotation: 0,
      mirror: "none",
    } as const;
    const geometry =
      pin &&
      resolveEndpointConnection(
        { ...document, instances: [{ id, symbolId: id, placement }] },
        resolver,
        { kind: "terminal", instanceId: id, pinName: pin.name },
      );
    markerSymbols[id] = {
      ...symbolData(found),
      ...(geometry?.escapePath.length && {
        contact: { at: geometry.contactPoint, landing: geometry.gridLanding },
      }),
    };
  }
  return {
    protocolVersion: 1,
    nativeModelVersion: CURRENT_MODEL_SCHEMA_VERSION,
    source: { path: sourcePath, sha256: sha256(sourceBytes) },
    documentId,
    project,
    symbols: Object.fromEntries(
      document.instances.map((i) => [i.id, symbolSnapshot(i)]),
    ),
    markerSymbols,
    logicalNets: resolveCommittedDocumentLogicalNets(document).groups,
    netRoles: Object.fromEntries(classifyNets(document, resolver).byNet),
  };
}
