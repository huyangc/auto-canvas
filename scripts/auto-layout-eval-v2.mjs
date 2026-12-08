#!/usr/bin/env node
/**
 * First-principles Human-anchored A/B evaluation benchmark (T213).
 *
 * Compares Human references, legacy `v1` engine, and clean-room `v2` engine
 * across BOTH:
 *   - Mode A: Drawing re-layout (existing schematics)
 *   - Mode B: SPICE netlist-to-schematic (`createDesignNetlistExport` + `importSpiceSources` -> `presentation: "netlist"`)
 *   - Scale Stress: >40-instance multi-stage circuit (checking absence of N=40 cliff)
 *
 * Usage:
 *   node scripts/auto-layout-eval-v2.mjs [--quick | --search <seconds>] [--seed <n>] [--out <dir>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import {
  checkGate0Integrity,
  compareEnergyV2,
  compareWithHumanReference,
  computeEnergyV2,
  defaultLayoutSearch,
  planAutoLayout,
} from "../packages/auto-layout/dist/index.js";
import { netlistPresentation } from "../packages/auto-layout/dist/netlist-presentation.js";
import { executeTransaction } from "../packages/edit-engine/dist/index.js";
import { parseProject } from "../packages/project-protocol/dist/index.js";
import { renderDocumentSvg } from "../packages/render-svg/dist/index.js";
import { importSpiceSources } from "../packages/spice/dist/index.js";
import {
  builtInSymbols,
  createProjectSymbolResolver,
} from "../packages/symbols/dist/index.js";
import { bundleImportDisplay } from "./lib/import-display-bundle.mjs";
import { convertProject } from "./netlist-input.mjs";

const args = process.argv.slice(2);
const flags = new Map();
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--quick") {
    flags.set("--quick", "true");
    continue;
  }
  if (
    !["--search", "--seed", "--out"].includes(a) ||
    args[i + 1] === undefined
  ) {
    throw new Error(
      "Usage: auto-layout-eval-v2.mjs [--quick | --search <seconds>] [--seed <n>] [--out <dir>]",
    );
  }
  flags.set(a, args[++i]);
}

const quickMode = flags.has("--quick");
const seconds = Number(flags.get("--search") ?? 0);
const seed = Number(flags.get("--seed") ?? 1);
const outDir = flags.get("--out") ?? "tmp/auto-layout-eval-v2";
mkdirSync(outDir, { recursive: true });

const corpus = JSON.parse(
  readFileSync("packages/auto-layout/test/corpus-cases.json", "utf8"),
);
const heldOut = JSON.parse(
  readFileSync("packages/auto-layout/test/held-out-cases.json", "utf8"),
);

const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function runEngine(document, resolver, engine, extraOptions = {}) {
  const baseBudget = quickMode
    ? 0
    : seconds > 0
      ? 1_000_000_000
      : defaultLayoutSearch(document, extraOptions).evaluations;
  const search = {
    seed,
    evaluations:
      engine === "v2" && quickMode
        ? 0
        : engine === "v2"
          ? Math.min(16, Math.max(8, baseBudget))
          : baseBudget,
    ...(seconds > 0 ? { deadline: Date.now() + seconds * 1000 } : {}),
  };
  const t0 = performance.now();
  const plan = planAutoLayout(document, resolver, {
    ...extraOptions,
    engine,
    search,
  });
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  const fallbackUsed = plan.diagnostics.some(
    (d) => d.code === "AUTO_LAYOUT_V2_FALLBACK",
  );
  const errors = plan.diagnostics.filter((d) => d.severity === "error");
  const refused = errors.length > 0 && plan.edits.length === 0;
  const refusalCodes = refused ? errors.map((d) => d.code) : [];
  if (errors.length > 0) {
    return {
      ok: false,
      refused,
      refusalCodes,
      ms,
      fallbackUsed,
      diagnostics: plan.diagnostics,
      document: null,
      gate0: null,
      energy: null,
    };
  }
  let finalDocument = document;
  if (plan.edits.length > 0) {
    const tx = executeTransaction(
      document,
      {
        transactionId: `eval-v2-${document.id}-${engine}`,
        documentId: document.id,
        expectedRevision: document.revision,
        actor: { kind: "agent", id: "auto-layout-eval-v2" },
        edits: plan.edits,
      },
      { symbolResolver: resolver },
    );
    if (!tx.ok || !tx.applied) {
      return {
        ok: false,
        refused: false,
        refusalCodes: [],
        ms,
        fallbackUsed,
        diagnostics: tx.diagnostics ?? plan.diagnostics,
        document: null,
        gate0: null,
        energy: null,
      };
    }
    finalDocument = tx.document;
  }
  const gateSource =
    extraOptions.presentation === "netlist"
      ? (netlistPresentation(document, resolver).document ?? document)
      : document;
  const gate0 = checkGate0Integrity(
    gateSource,
    finalDocument,
    resolver,
    extraOptions.project,
  );
  const energy = computeEnergyV2(finalDocument, resolver);
  return {
    ok: gate0.ok,
    refused: false,
    refusalCodes: [],
    ms,
    fallbackUsed,
    diagnostics: plan.diagnostics,
    document: finalDocument,
    gate0,
    energy,
  };
}

function renderCard(
  label,
  document,
  resolver,
  energy,
  gate0,
  ms,
  fallbackUsed,
) {
  const header = `${escapeHtml(label)} · ${ms}ms${fallbackUsed ? " · FALLBACK" : ""}${
    gate0
      ? gate0.ok
        ? " · Gate0 PASS"
        : label === "Human Reference"
          ? ` · Gate0 legacy · Gate0 FAIL: ${escapeHtml(gate0.reasons.map((reason) => reason.replace("VISUAL_WIRE_THROUGH_SYMBOL", "wire-thru-symbol")).join(", "))}`
          : ` · Gate0 FAIL (${escapeHtml(gate0.reasons[0] ?? "")})`
      : ""
  }`;
  if (!document) {
    return `<div class="card"><h4>${header}</h4><p class="fail">Failed to produce document</p></div>`;
  }
  const stats = energy
    ? `E=${energy.total.toFixed(1)} (T=${energy.topo.toFixed(0)} S=${energy.struct.toFixed(0)} R=${energy.route.toFixed(1)}) · x=${energy.details.crossings} env=${energy.details.envelopeBreaches} labels=${energy.details.upsideDownLabels} vc=${energy.details.visibleCorners} stk=${energy.details.brokenStacks} sym=${energy.details.symmetryViolations} pot=${energy.details.potentialInversions}`
    : "";
  const svg = renderDocumentSvg(document, resolver, {
    background: "#fff",
    padding: 24,
  });
  return `<div class="card"><h4>${header}</h4><div class="stats">${escapeHtml(stats)}</div><div class="svgwrap">${svg}</div></div>`;
}

function energyOutcome(result, reference) {
  const order = compareEnergyV2(result, reference);
  return order < 0 ? "better" : order > 0 ? "worse" : "tie";
}

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const fmt = (v, d = 1) => (v === null || v === undefined ? "-" : v.toFixed(d));

// ---------------- Mode A: Drawing Re-Layout ----------------
const modeARows = [];
const htmlSections = ["<h2>Mode A: Drawing Re-Layout (Human vs v1 vs v2)</h2>"];

for (const fixture of [...corpus, ...heldOut]) {
  const split = corpus.includes(fixture) ? "corpus" : "held-out";
  const project = parseProject(readFileSync(fixture.file, "utf8"));
  const document = project.documents.find(
    (d) => d.id === (fixture.documentId ?? project.topDocumentId),
  );
  if (!document) throw new Error(`Missing document for ${fixture.id}`);
  const resolver = createProjectSymbolResolver(project, builtInSymbols);

  const humanEnergy = computeEnergyV2(document, resolver);
  const humanGate0 = checkGate0Integrity(document, document, resolver, project);
  const rV1 = runEngine(document, resolver, "v1", { project });
  const rV2 = runEngine(document, resolver, "v2", { project });
  console.error(
    `[ModeA] ${fixture.id}: v1=${rV1.ms}ms (${rV1.gate0?.ok ?? false}), v2=${rV2.ms}ms (${rV2.gate0?.ok ?? false}${rV2.fallbackUsed ? ", FB" : ""})`,
  );

  const cmpV1 = rV1.document
    ? compareWithHumanReference(document, rV1.document, resolver, project)
    : null;
  const cmpV2 = rV2.document
    ? compareWithHumanReference(document, rV2.document, resolver, project)
    : null;

  modeARows.push({
    id: fixture.id,
    split,
    instances: document.instances.length,
    human: {
      gate0: humanGate0.ok,
      gate0Reasons: humanGate0.reasons,
      energy: humanEnergy.total,
      tiers: {
        topo: humanEnergy.topo,
        struct: humanEnergy.struct,
        route: humanEnergy.route,
        space: humanEnergy.space,
      },
      envelopeBreaches: humanEnergy.details.envelopeBreaches,
      upsideDownLabels: humanEnergy.details.upsideDownLabels,
      crossings: humanEnergy.details.crossings,
      visibleCorners: humanEnergy.details.visibleCorners,
      signalCrossings: humanEnergy.details.signalCrossings,
      railCrossings: humanEnergy.details.railCrossings,
      wireLength: humanEnergy.details.wireLength,
      aspectRatio: humanEnergy.details.aspectRatio,
      symmetryViolations: humanEnergy.details.symmetryViolations,
      brokenStacks: humanEnergy.details.brokenStacks,
    },
    v1: rV1.energy
      ? {
          gate0: rV1.gate0.ok,
          refused: rV1.refused,
          refusalCodes: rV1.refusalCodes,
          gate0Reasons: rV1.gate0.reasons,
          ms: rV1.ms,
          energy: rV1.energy.total,
          tiers: {
            topo: rV1.energy.topo,
            struct: rV1.energy.struct,
            route: rV1.energy.route,
            space: rV1.energy.space,
          },
          envelopeBreaches: rV1.energy.details.envelopeBreaches,
          upsideDownLabels: rV1.energy.details.upsideDownLabels,
          crossings: rV1.energy.details.crossings,
          visibleCorners: rV1.energy.details.visibleCorners,
          signalCrossings: rV1.energy.details.signalCrossings,
          railCrossings: rV1.energy.details.railCrossings,
          wireLength: rV1.energy.details.wireLength,
          aspectRatio: rV1.energy.details.aspectRatio,
          brokenStacks: rV1.energy.details.brokenStacks,
          symmetryViolations: rV1.energy.details.symmetryViolations,
          potentialInversions: rV1.energy.details.potentialInversions,
          outcomeVsHuman: cmpV1?.outcome ?? "worse",
          energyVsHuman: energyOutcome(rV1.energy, humanEnergy),
          fidelity: cmpV1?.fidelity ?? null,
        }
      : {
          gate0: false,
          refused: rV1.refused,
          refusalCodes: rV1.refusalCodes,
          ms: rV1.ms,
          outcomeVsHuman: "worse",
          energyVsHuman: null,
        },
    v2: rV2.energy
      ? {
          gate0: rV2.gate0.ok,
          refused: rV2.refused,
          refusalCodes: rV2.refusalCodes,
          gate0Reasons: rV2.gate0.reasons,
          fallbackUsed: rV2.fallbackUsed,
          ms: rV2.ms,
          energy: rV2.energy.total,
          tiers: {
            topo: rV2.energy.topo,
            struct: rV2.energy.struct,
            route: rV2.energy.route,
            space: rV2.energy.space,
          },
          envelopeBreaches: rV2.energy.details.envelopeBreaches,
          upsideDownLabels: rV2.energy.details.upsideDownLabels,
          crossings: rV2.energy.details.crossings,
          visibleCorners: rV2.energy.details.visibleCorners,
          signalCrossings: rV2.energy.details.signalCrossings,
          railCrossings: rV2.energy.details.railCrossings,
          wireLength: rV2.energy.details.wireLength,
          aspectRatio: rV2.energy.details.aspectRatio,
          brokenStacks: rV2.energy.details.brokenStacks,
          symmetryViolations: rV2.energy.details.symmetryViolations,
          potentialInversions: rV2.energy.details.potentialInversions,
          outcomeVsHuman: cmpV2?.outcome ?? "worse",
          energyVsHuman: energyOutcome(rV2.energy, humanEnergy),
          fidelity: cmpV2?.fidelity ?? null,
        }
      : {
          gate0: false,
          refused: rV2.refused,
          refusalCodes: rV2.refusalCodes,
          fallbackUsed: rV2.fallbackUsed,
          ms: rV2.ms,
          outcomeVsHuman: "worse",
          energyVsHuman: null,
        },
    v2VsV1: rV2.fallbackUsed
      ? "n/a"
      : rV2.gate0?.ok && rV1.gate0?.ok
        ? (() => {
            const cmp = compareEnergyV2(rV2.energy, rV1.energy);
            return cmp < 0 ? "better" : cmp > 0 ? "worse" : "tie";
          })()
        : rV1.refused && rV2.refused
          ? "n/a"
          : !rV1.gate0?.ok && !rV2.gate0?.ok
            ? "both-invalid"
            : rV2.gate0?.ok
              ? "better"
              : "worse",
  });

  htmlSections.push(
    `<section><h3>${escapeHtml(fixture.id)} (${split}, n=${document.instances.length})</h3><div class="row">${renderCard("Human Reference", document, resolver, humanEnergy, humanGate0, 0, false)}${renderCard("v1", rV1.document, resolver, rV1.energy, rV1.gate0, rV1.ms, false)}${renderCard("v2", rV2.document, resolver, rV2.energy, rV2.gate0, rV2.ms, rV2.fallbackUsed)}</div></section>`,
  );
}

// ---------------- Mode B: SPICE Netlist-to-Schematic ----------------
const bundlePath = await bundleImportDisplay();
const importStep = await import(new URL(`file://${bundlePath}`).href);
const modeBRows = [];
htmlSections.push(
  "<h2>Mode B: SPICE Netlist-to-Schematic (presentation: netlist)</h2>",
);

for (const fixture of [...corpus, ...heldOut]) {
  const split = corpus.includes(fixture) ? "corpus" : "held-out";
  const parsedSrc = parseProject(readFileSync(fixture.file, "utf8"));
  const targetDocId = fixture.documentId ?? parsedSrc.topDocumentId;
  if (!parsedSrc.documents.some((d) => d.id === targetDocId)) {
    throw new Error(`Missing document ${targetDocId} in ${fixture.file}`);
  }
  const srcProject = { ...parsedSrc, topDocumentId: targetDocId };
  let converted = await convertProject(
    srcProject,
    fixture.id,
    "global",
    importStep,
  );
  if (converted.meta.stage !== "converted") {
    converted = await convertProject(srcProject, fixture.id, "vss", importStep);
  }
  if (converted.meta.stage !== "converted" || !converted.project) {
    modeBRows.push({
      id: fixture.id,
      documentId: targetDocId,
      split,
      converted: false,
      stage: converted.meta.stage,
    });
    continue;
  }
  const nlProject = parseProject(converted.project);
  const nlDoc = nlProject.documents.find(
    (d) => d.id === nlProject.topDocumentId,
  );
  const nlResolver = createProjectSymbolResolver(nlProject, builtInSymbols);

  const rV1 = runEngine(nlDoc, nlResolver, "v1", {
    presentation: "netlist",
    project: nlProject,
  });
  const rV2 = runEngine(nlDoc, nlResolver, "v2", {
    presentation: "netlist",
    project: nlProject,
  });
  console.error(
    `[ModeB] ${fixture.id}: v1=${rV1.ms}ms (${rV1.gate0?.ok ?? false}), v2=${rV2.ms}ms (${rV2.gate0?.ok ?? false}${rV2.fallbackUsed ? ", FB" : ""})`,
  );

  modeBRows.push({
    id: fixture.id,
    documentId: targetDocId,
    split,
    converted: true,
    instances: nlDoc.instances.length,
    v1: rV1.energy
      ? {
          gate0: rV1.gate0.ok,
          refused: rV1.refused,
          refusalCodes: rV1.refusalCodes,
          gate0Reasons: rV1.gate0.reasons,
          ms: rV1.ms,
          energy: rV1.energy.total,
          tiers: {
            topo: rV1.energy.topo,
            struct: rV1.energy.struct,
            route: rV1.energy.route,
            space: rV1.energy.space,
          },
          envelopeBreaches: rV1.energy.details.envelopeBreaches,
          upsideDownLabels: rV1.energy.details.upsideDownLabels,
          crossings: rV1.energy.details.crossings,
          visibleCorners: rV1.energy.details.visibleCorners,
          brokenStacks: rV1.energy.details.brokenStacks,
          symmetryViolations: rV1.energy.details.symmetryViolations,
          potentialInversions: rV1.energy.details.potentialInversions,
        }
      : {
          gate0: false,
          refused: rV1.refused,
          refusalCodes: rV1.refusalCodes,
          ms: rV1.ms,
        },
    v2: rV2.energy
      ? {
          gate0: rV2.gate0.ok,
          refused: rV2.refused,
          refusalCodes: rV2.refusalCodes,
          gate0Reasons: rV2.gate0.reasons,
          fallbackUsed: rV2.fallbackUsed,
          ms: rV2.ms,
          energy: rV2.energy.total,
          tiers: {
            topo: rV2.energy.topo,
            struct: rV2.energy.struct,
            route: rV2.energy.route,
            space: rV2.energy.space,
          },
          envelopeBreaches: rV2.energy.details.envelopeBreaches,
          upsideDownLabels: rV2.energy.details.upsideDownLabels,
          crossings: rV2.energy.details.crossings,
          visibleCorners: rV2.energy.details.visibleCorners,
          brokenStacks: rV2.energy.details.brokenStacks,
          symmetryViolations: rV2.energy.details.symmetryViolations,
          potentialInversions: rV2.energy.details.potentialInversions,
        }
      : {
          gate0: false,
          refused: rV2.refused,
          refusalCodes: rV2.refusalCodes,
          fallbackUsed: rV2.fallbackUsed,
          ms: rV2.ms,
        },
    v2VsV1: rV2.fallbackUsed
      ? "n/a"
      : rV2.gate0?.ok && rV1.gate0?.ok
        ? (() => {
            const cmp = compareEnergyV2(rV2.energy, rV1.energy);
            return cmp < 0 ? "better" : cmp > 0 ? "worse" : "tie";
          })()
        : rV1.refused && rV2.refused
          ? "n/a"
          : !rV1.gate0?.ok && !rV2.gate0?.ok
            ? "both-invalid"
            : rV2.gate0?.ok
              ? "better"
              : "worse",
  });

  htmlSections.push(
    `<section><h3>${escapeHtml(fixture.id)} SPICE Netlist (${split}, n=${nlDoc.instances.length})</h3><div class="row">${renderCard("v1 (netlist)", rV1.document, nlResolver, rV1.energy, rV1.gate0, rV1.ms, false)}${renderCard("v2 (netlist)", rV2.document, nlResolver, rV2.energy, rV2.gate0, rV2.ms, rV2.fallbackUsed)}</div></section>`,
  );
}

// ---------------- Scale Stress Check (>40 instances, no N=40 cliff) ----------------
function buildLargeDiffChainSpice(stages = 10) {
  const lines = [
    "* Multi-stage differential & mirror scale stress (>40 devices)",
    ".model nmos_1v8 nmos",
    ".model pmos_1v8 pmos",
  ];
  for (let s = 0; s < stages; s++) {
    const inp = s === 0 ? "vinp" : `n_outp_${s - 1}`;
    const inn = s === 0 ? "vinn" : `n_outn_${s - 1}`;
    const outp = s === stages - 1 ? "voutp" : `n_outp_${s}`;
    const outn = s === stages - 1 ? "voutn" : `n_outn_${s}`;
    const tail = `n_tail_${s}`;
    lines.push(`MN_L_${s} ${outn} ${inp} ${tail} gnd nmos_1v8 w=2u l=0.18u`);
    lines.push(`MN_R_${s} ${outp} ${inn} ${tail} gnd nmos_1v8 w=2u l=0.18u`);
    lines.push(`MN_T_${s} ${tail} vbias gnd gnd nmos_1v8 w=4u l=0.5u`);
    lines.push(`MP_L_${s} ${outn} ${outn} vdd vdd pmos_1v8 w=4u l=0.3u`);
    lines.push(`MP_R_${s} ${outp} ${outn} vdd vdd pmos_1v8 w=4u l=0.3u`);
  }
  lines.push("MN_BIAS vbias vbias gnd gnd nmos_1v8 w=4u l=0.5u");
  lines.push("R_REF vdd vbias resistor r=10k");
  lines.push(".end");
  return lines.join("\n");
}

const largeSpiceText = buildLargeDiffChainSpice(10);
const largeImp = await importSpiceSources(
  [{ path: "large_chain.sp", bytes: new TextEncoder().encode(largeSpiceText) }],
  "large_chain.sp",
  {},
  { namingProfile: "native" },
);
let scaleStress = { ok: false, instances: 0 };
if (largeImp.project && largeImp.successful) {
  const lDoc = largeImp.project.documents.find(
    (d) => d.id === largeImp.project.topDocumentId,
  );
  const lRes = createProjectSymbolResolver(largeImp.project, builtInSymbols);
  const lV1 = runEngine(lDoc, lRes, "v1", {
    presentation: "netlist",
    project: largeImp.project,
  });
  const lV2 = runEngine(lDoc, lRes, "v2", {
    presentation: "netlist",
    project: largeImp.project,
  });
  scaleStress = {
    instances: lDoc.instances.length,
    v1: {
      gate0: lV1.gate0?.ok ?? false,
      ms: lV1.ms,
      energy: lV1.energy?.total ?? null,
      crossings: lV1.energy?.details.crossings ?? null,
      envelopeBreaches: lV1.energy?.details.envelopeBreaches ?? null,
      upsideDownLabels: lV1.energy?.details.upsideDownLabels ?? null,
      errors: lV1.diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => d.code),
    },
    v2: {
      gate0: lV2.gate0?.ok ?? false,
      fallbackUsed: lV2.fallbackUsed,
      ms: lV2.ms,
      energy: lV2.energy?.total ?? null,
      crossings: lV2.energy?.details.crossings ?? null,
      envelopeBreaches: lV2.energy?.details.envelopeBreaches ?? null,
      upsideDownLabels: lV2.energy?.details.upsideDownLabels ?? null,
      gate0Reasons: lV2.gate0?.reasons ?? [],
    },
  };
}

// ---------------- Console Tables ----------------
console.log("\n=== Mode A: Drawing Re-Layout (Human vs v1 vs v2) ===");
console.log(
  "case                       | n  | v1 Gate0 | v2 Gate0 | fb | Hum E  | v1 E   | v2 E   | x(v1/v2) | vc(v1/v2) | v2 vs v1",
);
for (const r of modeARows) {
  console.log(
    `${r.id.padEnd(26)} | ${String(r.instances).padStart(2)} | ${String(r.v1.gate0).padEnd(8)} | ${String(r.v2.gate0).padEnd(8)} | ${r.v2.fallbackUsed ? "Y " : "N "} | ${fmt(r.human.energy).padStart(6)} | ${fmt(r.v1.energy ?? null).padStart(6)} | ${fmt(r.v2.energy ?? null).padStart(6)} | ${String(r.v1.crossings ?? "-").padStart(3)}/${String(r.v2.crossings ?? "-").padEnd(4)} | ${String(r.v1.visibleCorners ?? "-").padStart(3)}/${String(r.v2.visibleCorners ?? "-").padEnd(5)} | ${r.v2VsV1}`,
  );
  if (!r.v2.gate0)
    console.log(
      `   -> v2 refused=${Boolean(r.v2.refused)} refusalCodes=${JSON.stringify(r.v2.refusalCodes ?? [])} gate0Reasons=${JSON.stringify(r.v2.gate0Reasons ?? [])}`,
    );
}

console.log("\n=== Mode B: SPICE Netlist-to-Schematic ===");
console.log(
  "case                       | n  | v1 Gate0 | v2 Gate0 | fb | v1 E   | v2 E   | x(v1/v2) | vc(v1/v2) | pot(v1/v2) | v2 vs v1",
);
for (const r of modeBRows) {
  if (!r.converted) {
    console.log(`${r.id.padEnd(26)} | skipped (${r.stage})`);
    continue;
  }
  console.log(
    `${r.id.padEnd(26)} | ${String(r.instances).padStart(2)} | ${String(r.v1.gate0).padEnd(8)} | ${String(r.v2.gate0).padEnd(8)} | ${r.v2.fallbackUsed ? "Y " : "N "} | ${fmt(r.v1.energy ?? null).padStart(6)} | ${fmt(r.v2.energy ?? null).padStart(6)} | ${String(r.v1.crossings ?? "-").padStart(3)}/${String(r.v2.crossings ?? "-").padEnd(4)} | ${String(r.v1.visibleCorners ?? "-").padStart(3)}/${String(r.v2.visibleCorners ?? "-").padEnd(5)} | ${String(r.v1.potentialInversions ?? "-").padStart(4)}/${String(r.v2.potentialInversions ?? "-").padEnd(5)} | ${r.v2VsV1}`,
  );
  if (!r.v2.gate0)
    console.log(
      `   -> v2 refused=${Boolean(r.v2.refused)} refusalCodes=${JSON.stringify(r.v2.refusalCodes ?? [])} gate0Reasons=${JSON.stringify(r.v2.gate0Reasons ?? [])}`,
    );
}

console.log("\n=== Scale Stress (>40 instances) ===");
console.log(JSON.stringify(scaleStress, null, 2));

const nativeModeARows = modeARows.filter(
  (r) => r.v2.gate0 && !r.v2.fallbackUsed,
);
const nativeModeBRows = modeBRows.filter(
  (r) => r.converted && r.v2.gate0 && !r.v2.fallbackUsed,
);
const pairedEngineRows = nativeModeARows.filter((r) => r.v1.gate0);
const threeWayValidRows = pairedEngineRows.filter((r) => r.human.gate0);
const pairedModeBRows = nativeModeBRows.filter((r) => r.v1.gate0);

const summary = {
  modeA: {
    cases: modeARows.length,
    bothRefused: modeARows.filter((r) => r.v1.refused && r.v2.refused).length,
    bothFailedGate0: modeARows.filter(
      (r) => !r.v1.gate0 && !r.v2.gate0 && !(r.v1.refused && r.v2.refused),
    ).length,
    v1Gate0Pass: modeARows.filter((r) => r.v1.gate0).length,
    v2NativeGate0Pass: nativeModeARows.length,
    v2Fallbacks: modeARows.filter((r) => r.v2.fallbackUsed).length,
    pairedEngineValid: {
      count: pairedEngineRows.length,
      humanMedianEnergy: median(pairedEngineRows.map((r) => r.human.energy)),
      v1MedianEnergy: median(pairedEngineRows.map((r) => r.v1.energy)),
      v2MedianEnergy: median(pairedEngineRows.map((r) => r.v2.energy)),
      v2VsV1: {
        better: pairedEngineRows.filter((r) => r.v2VsV1 === "better").length,
        tie: pairedEngineRows.filter((r) => r.v2VsV1 === "tie").length,
        worse: pairedEngineRows.filter((r) => r.v2VsV1 === "worse").length,
      },
    },
    threeWayGate0Valid: {
      count: threeWayValidRows.length,
      humanMedianEnergy: median(threeWayValidRows.map((r) => r.human.energy)),
      v1MedianEnergy: median(threeWayValidRows.map((r) => r.v1.energy)),
      v2MedianEnergy: median(threeWayValidRows.map((r) => r.v2.energy)),
      v2VsV1: {
        better: threeWayValidRows.filter((r) => r.v2VsV1 === "better").length,
        tie: threeWayValidRows.filter((r) => r.v2VsV1 === "tie").length,
        worse: threeWayValidRows.filter((r) => r.v2VsV1 === "worse").length,
      },
      v2VsHuman: {
        better: threeWayValidRows.filter(
          (r) => r.v2.outcomeVsHuman === "better",
        ).length,
        tie: threeWayValidRows.filter((r) => r.v2.outcomeVsHuman === "tie")
          .length,
        worse: threeWayValidRows.filter((r) => r.v2.outcomeVsHuman === "worse")
          .length,
      },
    },
  },
  modeB: {
    converted: modeBRows.filter((r) => r.converted).length,
    v1Gate0Pass: modeBRows.filter((r) => r.converted && r.v1.gate0).length,
    v2NativeGate0Pass: nativeModeBRows.length,
    v2Fallbacks: modeBRows.filter((r) => r.converted && r.v2.fallbackUsed)
      .length,
    v1MedianEnergy: median(pairedModeBRows.map((r) => r.v1.energy)),
    v2MedianEnergy: median(pairedModeBRows.map((r) => r.v2.energy)),
    v2VsV1: {
      better: pairedModeBRows.filter((r) => r.v2VsV1 === "better").length,
      tie: pairedModeBRows.filter((r) => r.v2VsV1 === "tie").length,
      worse: pairedModeBRows.filter((r) => r.v2VsV1 === "worse").length,
    },
  },
  scaleStress,
};

console.log("\n=== Summary ===");
console.log(JSON.stringify(summary, null, 2));

writeFileSync(
  `${outDir}/report.json`,
  `${JSON.stringify({ summary, modeARows, modeBRows, scaleStress }, null, 2)}\n`,
);
writeFileSync(
  `${outDir}/index.html`,
  `<!doctype html><meta charset="utf-8"><title>auto-layout-eval-v2</title><style>body{font-family:system-ui,sans-serif;margin:20px;background:#f7f7f7}section{margin-bottom:28px;background:#fff;padding:14px;border-radius:8px;box-shadow:0 1px 3px rgba(0,0,0,.08)}.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px}.card{border:1px solid #e0e0e0;border-radius:6px;padding:8px}.card h4{margin:0 0 4px;font-size:13px}.stats{font-size:11px;color:#555;margin-bottom:6px;font-family:monospace}.svgwrap svg{max-width:100%;height:auto;max-height:360px}.fail{color:#b00020;font-weight:600}</style><h1>auto-layout-eval-v2 (Human Reference vs v1 vs v2)</h1><pre>${escapeHtml(JSON.stringify(summary, null, 2))}</pre>${htmlSections.join("\n")}`,
);
console.log(`Wrote ${outDir}/report.json and ${outDir}/index.html`);
