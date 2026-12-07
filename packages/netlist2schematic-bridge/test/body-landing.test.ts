import {
  hasExplicitMosBulkRoute,
  isVisibleEndpoint,
  resolveRouteGeometry,
} from "@icm/derived";
import { createRoutePath, routeEndpoints, transformPoint } from "@icm/model";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { importSpiceSources } from "../../spice/src/importer.js";
import {
  applyNativePlan,
  buildNativePlan,
  compileSnapshot,
  snapshotDocument,
  type WirePlan,
} from "../src/index.js";

it.each([false, true])(
  "draws a trunkless body escape to a shared landing (default-bound peer: %s)",
  async (defaultBody) => {
    const path = "body.sp";
    const deck = [
      ".model n NMOS",
      ".model p PMOS",
      "M1 d g s well n",
      defaultBody ? "M2 d2 g2 s2 well p" : "R2 well r 1k",
      ".end",
    ].join("\n");
    const imported = await importSpiceSources(
      [{ path, bytes: Buffer.from(deck) }],
      path,
    );
    const project = parseProject(serializeProject(imported.project!));
    const doc = project.documents[0]!;
    const body = { kind: "terminal", instanceId: "M1", pinName: "B" } as const;
    const peer = {
      kind: "terminal",
      instanceId: defaultBody ? "M2" : "R2",
      pinName: defaultBody ? "B" : "1",
    } as const;
    const well = doc.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === "M1" && t.pinName === "B"),
    )!;
    const first = doc.instances.find((i) => i.id === body.instanceId)!;
    delete first.mosBulkBinding;
    doc.mosBulkDefaults = {
      nmosNetId: well.id,
      ...(defaultBody && { pmosNetId: well.id }),
    };
    const mos = project.componentDefinitions!.find(
      (d) => d.symbol.id === first.symbolId,
    )!.symbol;
    const auxiliary = mos.variants.find((v) => v.id === mos.defaultVariantId)!
      .auxiliaryPins![0]!;
    auxiliary.at = { x: 20, y: 0 };
    auxiliary.routing = {
      escape: "outward",
      preferredLanding: { ...auxiliary.at },
    };
    const second = doc.instances.find((i) => i.id === peer.instanceId)!;
    const symbol = project.componentDefinitions!.find(
      (d) => d.symbol.id === second.symbolId,
    )!.symbol;
    symbol.variants.push({
      id: "offset",
      hiddenPinNames: [],
      auxiliaryPins: [
        {
          name: peer.pinName,
          direction: "west",
          at: { x: -38, y: 0 },
          routing: { escape: "outward", preferredLanding: { x: -40, y: 0 } },
        },
      ],
    });
    second.symbolVariantId = "offset";
    if (defaultBody)
      second.mosBulkBinding = { origin: "cell-default", netId: well.id };
    doc.junctions.push({
      id: "old-junction",
      netId: well.id,
      position: { x: 0, y: 0 },
    });
    doc.routes.push(
      createRoutePath({
        id: "old-body-lead",
        netId: well.id,
        start: body,
        end: { kind: "junction", junctionId: "old-junction" },
        bends: [],
        modes: ["auto"],
        presentation: "bulk-dashed",
      }),
    );
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, bytes);
    const profile = compileSnapshot(snapshot);
    // The engine lands both pins at (120, 100), so it returns no trunk.
    const wire: WirePlan = {
      protocolVersion: 1,
      power: [],
      metrics: {},
      validation: { valid: true },
      negativeSymbol: null,
      selected_candidate: null,
      routing_stage: "complete",
      candidate_pipeline: null,
      routes: Object.fromEntries(
        Object.values(profile.net_names).map((net) => [net, []]),
      ),
      components: Object.entries(profile.components).map(
        ([engine_id, { instance_id }]) => {
          const position = {
            x: instance_id === body.instanceId ? 100 : 160,
            y: 100,
          };
          return {
            engine_id,
            instance_id,
            position,
            rotation: 0,
            mirror: "none",
            pins: snapshot.symbols[instance_id]!.pins.map((pin) => {
              const net = doc.nets.find((n) =>
                n.terminals.some(
                  (t) => t.instanceId === instance_id && t.pinName === pin.name,
                ),
              )!;
              const at = transformPoint(pin.landing, position, {
                rotation: 0,
                mirror: "none",
              });
              return {
                name: pin.name,
                net: profile.net_names[net.id]!,
                at: [at.x, at.y],
                direction: pin.direction,
              };
            }),
          };
        },
      ),
    };
    const plan = buildNativePlan(snapshot, profile, wire);
    const result = applyNativePlan({
      project,
      bytes,
      documentId: doc.id,
      plan,
      svg: false,
    });
    expect(result.report).toMatchObject({
      complete: true,
      electricalEquivalent: true,
      visibleSignals: { status: "valid" },
    });
    const saved = result.project.documents[0]!;
    const resolver = createProjectSymbolResolver(
      result.project,
      builtInSymbols,
    );
    expect(isVisibleEndpoint(saved, resolver, body)).toBe(true);
    const lead = saved.routes.find((r) =>
      routeEndpoints(r).some(
        (e) =>
          e.kind === "terminal" &&
          e.instanceId === body.instanceId &&
          e.pinName === "B",
      ),
    )!;
    expect(lead.presentation).toBe("bulk-dashed");
    expect(resolveRouteGeometry(saved, resolver, lead)!.centerline).toEqual(
      expect.arrayContaining([
        { x: 120, y: 100 },
        { x: 122, y: 100 },
      ]),
    );
    if (defaultBody) {
      expect(hasExplicitMosBulkRoute(saved, peer.instanceId)).toBe(false);
      expect(
        saved.instances.find((i) => i.id === peer.instanceId)!.mosBulkBinding,
      ).toEqual(second.mosBulkBinding);
    }
  },
);
