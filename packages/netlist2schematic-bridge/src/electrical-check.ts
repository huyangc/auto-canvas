import { isDeepStrictEqual } from "node:util";
import type { CircuitProject } from "@icm/model";
import {
  analyzeDesignNetlistForAuthoring,
  compareElectricalGraphs,
  projectElectricalGraph,
} from "@icm/netlist";

// The generic graph flattener cannot expand parameterized models. For a
// generated ideal block, compare the complete ordered, unflattened export
// instead. Retain ids, targets, formal defaults, actual parameters, port
// order, internal devices, node bindings and external masters. Do not guess
// parameter values or relax the comparison for authored hierarchy.
function generatedModelExport(project: CircuitProject) {
  const { ir, diagnostics } = analyzeDesignNetlistForAuthoring(project, {
    format: "spectre",
    groundPin: "pin",
  });
  if (!ir || diagnostics.some((d) => d.severity === "error")) return;
  const models = new Set(
    ir.cells.filter((c) => c.origin === "generated-model").map((c) => c.name),
  );
  if (!models.size) return;
  for (const cell of ir.cells) {
    if (cell.formalParameters?.length && cell.origin !== "generated-model")
      return;
    for (const instance of cell.instances) {
      if (
        instance.deviceClass === "hierarchical" &&
        instance.parameters.length &&
        !models.has(instance.target ?? "")
      )
        return;
    }
  }
  return ir;
}

export function checkElectrical(a: CircuitProject, b: CircuitProject) {
  const before = projectElectricalGraph(a);
  const after = projectElectricalGraph(b);
  if (before.status === "ready" && after.status === "ready") {
    const status = compareElectricalGraphs(before.graph, after.graph);
    return {
      before,
      after,
      equal: status === "equal",
      status,
      method: "graph",
    };
  }
  if (
    before.status === "uncheckable" &&
    after.status === "uncheckable" &&
    before.reason === "Parameterized hierarchy needs manual comparison" &&
    after.reason === before.reason
  ) {
    const original = generatedModelExport(a);
    const replay = generatedModelExport(b);
    if (original && replay) {
      const equal = isDeepStrictEqual(original, replay);
      return {
        before,
        after,
        equal,
        status: equal ? "equal" : "different",
        method: "ordered-ir",
      };
    }
  }
  return {
    before,
    after,
    equal: false,
    status: "uncheckable",
    method: "graph",
  };
}
