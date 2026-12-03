import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildEndpointObjectLookup,
  deriveElectricalTopologyProjection,
  endpointKey,
  resolveEndpointConnection,
} from "@icm/derived";
import { executeTransaction } from "@icm/edit-engine";
import { parseProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { defaultLayoutSearch, planAutoLayout } from "../src/index.js";
import { netlistSymmetry } from "../src/readability-netlist-symmetry.js";
import { parallelWireClearance } from "../src/parallel-wire-clearance.js";
import { straightTrace } from "../src/readability-tasks.js";
import { refinementMetrics } from "../src/refine.js";
import { auditRouting, floatingPins } from "../src/routing-audit.js";
import { freezePinGroups } from "../src/route.js";
import { equivalentTerminals, lostNameClaim } from "../src/transaction.js";
import cases from "./held-out-cases.json";

describe.each(["omitted", "editor default"] as const)("%s search", (mode) => {
  const editor = mode === "editor default";
  it.each(cases)(
    "$id: commits without exceeding the crossing ceiling and preserves Nets",
    (fixture) => {
      const project = parseProject(readFileSync(fixture.file, "utf8"));
      const document = project.documents.find(
        (d) => d.id === (fixture.documentId ?? project.topDocumentId),
      )!;
      const resolver = createProjectSymbolResolver(project, builtInSymbols);
      // Calling directly also asserts that no held-out input throws.
      const plan = planAutoLayout(
        document,
        resolver,
        editor ? { search: defaultLayoutSearch(document) } : undefined,
      );
      // Work is bounded by R22's candidate limit, which holds on any machine; a
      // wall-clock limit here failed on the slower CI runner.
      expect(refinementMetrics(plan)?.candidates ?? 0).toBeLessThanOrEqual(24);
      const errors = plan.diagnostics.filter((d) => d.severity === "error");
      // R161: `skew` has a functional frame whose drawn interfaces layout would
      // detach, so it is refused with that single error and no edits. Every
      // other fixture must still plan and commit.
      if (
        fixture.id === "skew" &&
        errors.length === 1 &&
        errors[0]!.code === "AUTO_LAYOUT_DRAFTING_INTERFACE_UNSUPPORTED"
      ) {
        expect(plan.edits).toEqual([]);
        expect(plan.diagnostics).toEqual(errors);
        return;
      }
      expect(errors).toEqual([]);
      const result = executeTransaction(
        document,
        {
          transactionId: `held-${fixture.id}`,
          documentId: document.id,
          expectedRevision: document.revision,
          actor: { kind: "agent", id: "test" },
          edits: plan.edits,
        },
        { symbolResolver: resolver },
      );
      expect(result.applied, JSON.stringify(result.diagnostics)).toBe(true);
      if (!result.ok) return;
      expect(equivalentTerminals(document, result.document, resolver)).toBe(
        true,
      );
      expect(lostNameClaim(document, result.document)).toBeUndefined();
      const physical = deriveElectricalTopologyProjection(
        result.document,
        resolver,
      ).endpointToPhysicalComponent;
      for (const group of freezePinGroups(document, resolver))
        for (const [a, b] of group.contacts) {
          const component = physical.get(
            endpointKey({ kind: "terminal", ...a }),
          );
          expect(component, `${a.instanceId}.${a.pinName}`).toBeDefined();
          expect(physical.get(endpointKey({ kind: "terminal", ...b }))).toBe(
            component,
          );
        }
      const audit = auditRouting(result.document, resolver);
      expect(audit.unsafeProblems).toEqual([]);
      if (editor && fixture.id === "ltc3452") {
        const final = result.document;
        const ctx = buildEndpointObjectLookup(final);
        const upper = ctx.instancesById.get("R5")!.placement!.position;
        const lower = ctx.instancesById.get("R6")!.placement!.position;
        const grid = final.presentation.grid;
        expect(lower.x).toBe(upper.x);
        expect(lower.y - upper.y).toBeGreaterThan(0);
        expect(lower.y - upper.y).toBeLessThanOrEqual(8 * grid);
        const tip = (instanceId: string, pinName: string) =>
          resolveEndpointConnection(
            final,
            resolver,
            { kind: "terminal", instanceId, pinName },
            ctx,
          )!.contactPoint;
        const net = final.nets.find((n) =>
          n.terminals.some((t) => t.instanceId === "R5" && t.pinName === "2"),
        )!;
        expect(
          straightTrace(
            tip("R5", "2"),
            tip("R6", "1"),
            final.routes.filter((r) => r.netId === net.id),
            final,
            resolver,
            ctx,
          ),
        ).toBe(true);
        expect(audit.bends).toBeLessThanOrEqual(25);
        expect(
          parallelWireClearance(final, resolver).closeOverlapGrid,
        ).toBeLessThanOrEqual(40);
      }
      if (fixture.id === "fd-two-stage") {
        expect(netlistSymmetry(result.document, resolver)).toEqual({
          opportunities: 5,
          violations: 0,
        });
        expect(audit.bends).toBeLessThanOrEqual(13);
      }
      for (const pin of floatingPins(result.document, resolver))
        expect(
          plan.diagnostics.some(
            (d) =>
              d.rule === "R14" &&
              d.severity === "warning" &&
              d.message.includes(`${pin.instanceId}.${pin.pinName}`),
          ),
        ).toBe(true);
      const limit = editor
        ? fixture.editorCrossingLimit
        : fixture.crossingLimit;
      expect(limit).toBeTypeOf("number");
      expect(audit.crossings).toBeLessThanOrEqual(limit!);
    },
    // The timeout only guards against a hang. The editor takes about 37 s for ltc3452 alone.
    editor ? 300_000 : 60_000,
  );
});
