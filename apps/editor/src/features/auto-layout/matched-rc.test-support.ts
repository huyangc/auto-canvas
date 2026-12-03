import { readFileSync } from "node:fs";
import { executeTransaction } from "@icm/edit-engine";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { expect } from "vitest";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  netlistPresentation,
  presentationChange,
} from "../../../../../packages/auto-layout/src/netlist-presentation.js";
import { seriesRcAlignment } from "../../../../../packages/auto-layout/src/series-rc-layout.js";
import {
  floatingPins,
  missingConnections,
} from "../../../../../packages/auto-layout/src/routing-audit.js";
import { equivalentTerminals } from "../../../../../packages/auto-layout/src/transaction.js";
import { runAutoLayout } from "./auto-layout-core";
import type { AutoLayoutWorkerMessage } from "./auto-layout-protocol";
import { netlistOnly } from "./netlist-layout";
import { importNetlistProject } from "./netlist-import.test-support";

export async function importFixture(filename: string, importName = filename) {
  const text = readFileSync(
    new URL("./fixtures/" + filename, import.meta.url),
    "utf8",
  );
  const project = await importNetlistProject(text, importName);
  const source = project.documents.find((d) => d.netlist?.name === "dut");
  if (!source) throw Error("Missing DUT in " + filename);
  return { project, source };
}

export async function editorDrawing(filename: string, importName = filename) {
  const { project, source } = await importFixture(filename, importName);
  expect(netlistOnly(source)).toBe(true);
  const messages: AutoLayoutWorkerMessage[] = [];
  runAutoLayout(
    {
      type: "plan",
      runId: 1,
      project,
      documentIds: [source.id],
      ...(netlistOnly(source) ? { presentation: "netlist" as const } : {}),
    },
    (message) => {
      if (message.type !== "progress") messages.push(message);
    },
  );
  const [message] = messages;
  if (message?.type !== "result")
    throw Error(
      message?.type === "failed" ? message.message : "No worker result",
    );
  const plan = message.results[0]!.result;
  expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const applied = executeTransaction(
    source,
    {
      documentId: source.id,
      expectedRevision: source.revision,
      transactionId: "matched-rc",
      actor: { kind: "agent", id: "auto-layout" },
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  if (!applied.ok || !applied.applied)
    throw Error(JSON.stringify(applied.diagnostics));
  const reopened = parseProject(
    serializeProject({
      ...project,
      documents: project.documents.map((d) =>
        d.id === source.id ? applied.document : d,
      ),
    }),
  );
  const final = reopened.documents.find((d) => d.id === source.id)!;
  const symbols = createProjectSymbolResolver(reopened, builtInSymbols);
  // R165 may redraw an existing VDD Cell Pin with a supply symbol. Check
  // that conversion independently, then compare the routed terminal groups.
  const presented = netlistPresentation(source, resolver).document;
  expect(presentationChange(source, presented, resolver)).toBeUndefined();
  expect(equivalentTerminals(presented, final, symbols)).toBe(true);
  expect(floatingPins(final, symbols)).toHaveLength(0);
  expect(missingConnections(final, symbols)).toBe(0);
  expect(seriesRcAlignment(final, symbols)).toEqual({
    opportunities: 2,
    aligned: 2,
  });
  return { final, symbols };
}
