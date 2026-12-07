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
  browserResult,
  buildNativePlan,
  compileSnapshot,
  snapshotDocument,
  type WirePlan,
} from "../src/index.js";

it.each([
  {
    defaultBody: false,
    landing: "outside",
    twoBodies: false,
    gateOnSpan: false,
  },
  {
    defaultBody: true,
    landing: "outside",
    twoBodies: false,
    gateOnSpan: false,
  },
  { defaultBody: true, landing: "edge", twoBodies: false, gateOnSpan: false },
  { defaultBody: true, landing: "edge", twoBodies: false, gateOnSpan: true },
  {
    defaultBody: false,
    landing: "outside",
    twoBodies: true,
    gateOnSpan: false,
  },
  {
    defaultBody: true,
    landing: "extended",
    twoBodies: false,
    gateOnSpan: false,
  },
  {
    defaultBody: true,
    landing: "subgrid",
    twoBodies: false,
    gateOnSpan: false,
  },
  {
    defaultBody: true,
    landing: "subgrid with marker repair",
    twoBodies: false,
    gateOnSpan: false,
  },
])(
  "lays out trunkless body leads (default peer $defaultBody, landing $landing, two bodies $twoBodies, gate on span $gateOnSpan)",
  async ({ defaultBody, landing, twoBodies, gateOnSpan }) => {
    const inset = landing !== "outside";
    const repair = landing === "subgrid with marker repair";
    const subgrid = landing === "subgrid" || repair;
    const extended = landing === "extended" || subgrid;
    const peerLandingX = extended ? -60 : inset ? -20 : -40;
    const path = "body.sp";
    const deck = [
      ".model n NMOS",
      ".model p PMOS",
      "M1 d g s well n",
      defaultBody ? "M2 d2 g2 s2 well p" : "R2 well r 1k",
      ...(twoBodies ? ["M3 d3 g3 s3 well n"] : []),
      ...(repair
        ? ["R1 host 0 1k", "R3 cross left 1k", "R4 right cross 1k"]
        : []),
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
    doc.mosBulkDefaults = {
      ...(!extended && { nmosNetId: well.id }),
      ...(defaultBody && { pmosNetId: well.id }),
    };
    const mos = project.componentDefinitions!.find(
      (d) => d.symbol.id === first.symbolId,
    )!.symbol;
    const auxiliary = mos.variants.find((v) => v.id === mos.defaultVariantId)!
      .auxiliaryPins![0]!;
    auxiliary.at = { x: twoBodies ? 60 : 20, y: 0 };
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
          at: { x: inset ? -18 : -38, y: 0 },
          routing: {
            escape: "outward",
            preferredLanding: { x: peerLandingX, y: 0 },
          },
        },
      ],
    });
    // Keep the gate off the peer's outward escape.
    if (inset && !gateOnSpan) {
      const gate = symbol.pins.find((p) => p.name === "G")!;
      gate.at.y = -10;
      // The peer's left edge at x=124 leaves only the electrical subgrid
      // between its envelope and the shared landing at x=120.
      if (subgrid) gate.at.x = -56;
    }
    second.symbolVariantId = "offset";
    if (defaultBody)
      second.mosBulkBinding = { origin: "cell-default", netId: well.id };
    doc.junctions.push({
      id: "old-junction",
      netId: well.id,
      position: { x: 0, y: 0 },
    });
    const bodies = twoBodies ? [body, { ...body, instanceId: "M3" }] : [body];
    for (const endpoint of bodies) {
      delete doc.instances.find((i) => i.id === endpoint.instanceId)!
        .mosBulkBinding;
      doc.routes.push(
        createRoutePath({
          id: "old-body-lead-" + endpoint.instanceId,
          netId: well.id,
          start: endpoint,
          end: { kind: "junction", junctionId: "old-junction" },
          bends: [],
          modes: ["auto"],
          presentation: "bulk-dashed",
        }),
      );
    }
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, bytes);
    const profile = compileSnapshot(snapshot);
    const clockwise = {
      north: "east",
      east: "south",
      south: "west",
      west: "north",
    } as const;
    // The engine lands all well pins at (120, 100), so it returns no trunk.
    const resistors = new Map([
      ["R1", { position: { x: 0, y: -20 }, rotation: 0 as const }],
      ["R3", { position: { x: -120, y: 50 }, rotation: 90 as const }],
      ["R4", { position: { x: 120, y: 50 }, rotation: 90 as const }],
    ]);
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
          const placement =
            resistors.get(instance_id) ??
            (instance_id === "M3"
              ? { position: { x: 120, y: 40 }, rotation: 90 as const }
              : {
                  position: {
                    x:
                      instance_id === body.instanceId
                        ? 120 - auxiliary.at.x
                        : 120 - peerLandingX,
                    y: 100,
                  },
                  rotation: 0 as const,
                });
          return {
            engine_id,
            instance_id,
            ...placement,
            mirror: "none",
            pins: snapshot.symbols[instance_id]!.pins.map((pin) => {
              const net = doc.nets.find((n) =>
                n.terminals.some(
                  (t) => t.instanceId === instance_id && t.pinName === pin.name,
                ),
              )!;
              const at = transformPoint(pin.landing, placement.position, {
                rotation: placement.rotation,
                mirror: "none",
              });
              return {
                name: pin.name,
                net: profile.net_names[net.id]!,
                at: [at.x, at.y],
                direction:
                  placement.rotation === 90
                    ? clockwise[pin.direction]
                    : pin.direction,
              };
            }),
          };
        },
      ),
    };
    if (repair) {
      const host = wire.components.find((c) => c.instance_id === "R1")!;
      wire.power.push({
        component_id: host.engine_id,
        pin: "2",
        net: "0",
        symbol: "ground",
        origin: [0, 40],
        anchor: [0, 30],
        segments: [
          [
            [0, 0],
            [0, 30],
          ],
        ],
      });
      const cross = wire.components
        .find((c) => c.instance_id === "R3")!
        .pins.find((p) => p.name === "1")!;
      wire.routes[cross.net] = [
        [
          [-100, 50],
          [100, 50],
        ],
      ];
    }
    const plan = buildNativePlan(snapshot, profile, wire);
    const apply = () =>
      applyNativePlan({ project, bytes, documentId: doc.id, plan, svg: false });
    if (gateOnSpan) {
      expect(apply).toThrow(/touches pin M2.G of another Net/u);
      return;
    }
    // The shared routing audit sees a lead ending at a junction inside the
    // peer's envelope; B refuses rather than publish what the audit rejects.
    if (landing === "edge") {
      expect(apply).toThrow(/NATIVE_ROUTE_AUDIT_FAILED/u);
      return;
    }
    const result = apply();
    expect(result.report).toMatchObject({
      complete: true,
      electricalEquivalent: true,
      visibleSignals: { status: "valid" },
    });
    const savedProject = parseProject(result.serialized);
    const saved = savedProject.documents[0]!;
    const splitX = landing === "extended" ? 130 : 122;
    if (subgrid) {
      expect(saved.junctions.map((j) => j.position)).toContainEqual({
        x: 122,
        y: 100,
      });
      expect(saved.presentation.grid).toBe(repair ? 2 : 10);
      if (repair) {
        const browser = browserResult({
          bytes,
          project,
          documentId: doc.id,
          plan,
          expected: savedProject,
          validation: result.report,
        });
        expect(browser.result.edits).toContainEqual({
          kind: "set_document_grid",
          grid: 2,
        });
        const ground = saved.instances.find((i) => i.symbolId === "ground")!;
        expect(ground.placement?.position).toEqual({ x: 0, y: 38 });
        expect(result.report.nativeMarkerSeats.actions).toMatchObject([
          {
            instanceId: ground.id,
            previous: { x: 0, y: 40 },
            position: { x: 0, y: 38 },
          },
        ]);
      }
    }
    const resolver = createProjectSymbolResolver(savedProject, builtInSymbols);
    for (const body of bodies) {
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
          { x: splitX, y: 100 },
        ]),
      );
    }
    if (extended) {
      const escape = saved.routes.find((r) =>
        routeEndpoints(r).some(
          (e) =>
            e.kind === "terminal" && e.instanceId === "M2" && e.pinName === "B",
        ),
      )!;
      expect(escape.presentation).not.toBe("bulk-dashed");
      expect(resolveRouteGeometry(saved, resolver, escape)!.centerline).toEqual(
        expect.arrayContaining([
          { x: splitX, y: 100 },
          { x: 162, y: 100 },
        ]),
      );
    }
    if (defaultBody) {
      expect(hasExplicitMosBulkRoute(saved, peer.instanceId)).toBe(false);
      expect(
        saved.instances.find((i) => i.id === peer.instanceId)!.mosBulkBinding,
      ).toEqual(second.mosBulkBinding);
    }
  },
);
