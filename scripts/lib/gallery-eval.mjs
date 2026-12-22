import assert from "node:assert/strict";
import { createAlgorithmAWorker } from "../../apps/editor/src/features/auto-layout/both-engines-worker.ts";
import { runAutoLayout } from "../../apps/editor/src/features/auto-layout/auto-layout-core.ts";
import {
  computeEnergyV2,
  compareEnergyV2,
  checkGate0Integrity,
  defaultLayoutSearch,
} from "../../packages/auto-layout/dist/index.js";
import {
  netlistPresentation,
  presentationChange,
} from "../../packages/auto-layout/dist/netlist-presentation.js";
import { executeTransaction } from "../../packages/edit-engine/dist/index.js";
import { parseProject } from "../../packages/project-protocol/dist/index.js";
import {
  builtInSymbols,
  createProjectSymbolResolver,
} from "../../packages/symbols/dist/index.js";
import {
  compareElectricalGraphs,
  projectElectricalGraph,
  createDesignNetlistExport,
} from "../../packages/netlist/dist/index.js";
import { renderDocumentSvg } from "../../packages/render-svg/dist/index.js";

function open(text) {
  const project = parseProject(text);
  const document = project.documents.find(
    (d) => d.id === project.topDocumentId,
  );
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  return { project, document, resolver };
}

// Exercise the actual editor defaults. Only the transport runs synchronously.
function editorPlan({ project, document }, seed) {
  const defaults = defaultLayoutSearch(document);
  const search = seed === undefined ? defaults : { ...defaults, seed };
  const delegate = {
    postMessage(request) {
      assert.equal(request.engine, "v2");
      runAutoLayout(request, (data) => delegate.onmessage({ data }));
    },
    terminate() {},
  };
  const worker = createAlgorithmAWorker(() => delegate);
  let plan;
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") {
      assert.equal(data.budget, search.evaluations);
      return;
    }
    assert.equal(data.type, "result", data.message);
    assert.equal(data.results.length, 1);
    assert.equal(data.results[0].documentId, document.id);
    plan = data.results[0].result;
  };
  worker.postMessage({
    type: "plan",
    runId: 1,
    project,
    documentIds: [document.id],
    presentation: "netlist",
    ...(seed === undefined ? {} : { search }),
  });
  worker.terminate();
  assert(plan);
  return { plan, search };
}

function graph(project) {
  const result = projectElectricalGraph(project);
  assert.equal(result.status, "ready");
  return result.graph;
}

function exportSpice(project) {
  const result = createDesignNetlistExport(project, {
    format: "spice",
    groundPin: "global",
  });
  assert.equal(result.status, "ready");
  return result.file.text;
}

export function evaluatePair({ input, original, spice }, seed) {
  const ref = open(original);
  const incoming = open(input);
  const { project, document: before, resolver } = incoming;
  assert(
    project.documents.every(
      (d) =>
        !d.routes.length && !d.layoutGroups.length && !d.constraints.length,
    ),
    "Unexpected input layout",
  );
  assert.equal(
    project.source.files[0].content.text,
    spice,
    "SPICE source changed",
  );
  assert.equal(exportSpice(ref.project), spice, "SPICE export changed");
  const referenceGraph = graph(ref.project);
  assert.equal(
    compareElectricalGraphs(referenceGraph, graph(project)),
    "equal",
  );
  const referenceOK = checkGate0Integrity(
    ref.document,
    ref.document,
    ref.resolver,
    ref.project,
  ).ok;
  const reference = computeEnergyV2(ref.document, ref.resolver, ref.project);
  const start = performance.now();
  const { plan, search } = editorPlan(incoming, seed);
  const ms = performance.now() - start;
  const errors = plan.diagnostics
    .filter((t) => t.severity === "error")
    .map((t) => t.code);
  const common = { referenceOK, reference, search, ms };
  if (errors.length) return { ...common, status: "refused", errors };
  const replay = executeTransaction(
    before,
    {
      documentId: before.id,
      expectedRevision: before.revision,
      actor: { kind: "agent", id: "eval" },
      transactionId: "eval",
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  if (plan.edits.length)
    assert(replay.applied && replay.ok, "V2 edit replay failed");
  const document = plan.edits.length ? replay.document : before;
  const gate = checkGate0Integrity(
    netlistPresentation(before, resolver).document,
    document,
    resolver,
  );
  const after = {
    ...project,
    documents: project.documents.map((d) =>
      d.id === before.id ? document : d,
    ),
  };
  assert.equal(presentationChange(before, document, resolver), undefined);
  assert.equal(compareElectricalGraphs(referenceGraph, graph(after)), "equal");
  assert.equal(
    exportSpice(project),
    exportSpice(after),
    "V2 changed the netlist",
  );
  const fallback = plan.diagnostics.some(
    (t) => t.code === "AUTO_LAYOUT_V2_FALLBACK",
  );
  const score = computeEnergyV2(document, resolver);
  assert(Number.isFinite(score.total) && Number.isFinite(reference.total));
  const order = compareEnergyV2(reference, score);
  return {
    ...common,
    preferred: order < 0 ? "reference" : order > 0 ? "v2" : "tie",
    status: !gate.ok ? "invalid" : fallback ? "fallback" : "ok",
    errors: gate.reasons,
    score,
    document,
    svg: renderDocumentSvg(document, resolver),
  };
}
