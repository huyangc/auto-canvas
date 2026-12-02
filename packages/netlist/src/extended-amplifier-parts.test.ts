import { describe, expect, it } from "vitest";

import { createEmptyProject, type CircuitProject } from "@icm/model";
import { subcircuitDescriptor } from "@icm/devices";

import { findBuiltInBodies } from "./built-in-bodies.js";
import { createDesignNetlistExport } from "./export.js";
import { analyzeDesignNetlist } from "./extract.js";

function amplifierCell(
  symbolId: string,
  options: {
    wireOptional?: boolean;
    parameters?: Record<string, string>;
    target?: string;
  } = {},
): CircuitProject {
  const project = createEmptyProject(`amp-${symbolId}`, symbolId, "dut");
  const document = project.documents[0]!;
  document.netlist!.name = "dut";
  const descriptor = subcircuitDescriptor(symbolId)!;
  document.instances.push({
    id: "amp",
    symbolId,
    reference: "X1",
    placement: null,
    netlist: {
      binding: {
        kind: "unresolved-subcircuit",
        name: options.target ?? descriptor.target,
      },
      parameters: options.parameters ?? {},
    },
  });
  for (const port of descriptor.ports) {
    if (port.optional && !options.wireOptional) continue;
    const pinName = port.pinName ?? port.supply!;
    document.instances.push({
      id: `pin-${port.name}`,
      symbolId: "port",
      placement: null,
    });
    document.nets.push({
      id: port.name,
      terminals: [
        { instanceId: `pin-${port.name}`, pinName: "P" },
        { instanceId: "amp", pinName },
      ],
    });
    document.netlist!.terminals.push({
      id: `terminal-${port.name}`,
      name: port.name,
      netId: port.name,
      direction: "inout",
      interfaceInstanceIds: [`pin-${port.name}`],
    });
  }
  return project;
}

function exported(project: CircuitProject) {
  const spiceResult = createDesignNetlistExport(project, {
    format: "spice",
    portCase: "upper",
  });
  expect(spiceResult.status, JSON.stringify(spiceResult.diagnostics)).toBe(
    "ready",
  );
  const spectreResult = createDesignNetlistExport(project, {
    format: "spectre",
    portCase: "upper",
  });
  expect(spectreResult.status, JSON.stringify(spectreResult.diagnostics)).toBe(
    "ready",
  );
  const analysis = analyzeDesignNetlist(project, { format: "spice" });
  expect(analysis.ir).not.toBeNull();
  return {
    spice: spiceResult.status === "ready" ? spiceResult.file.text : "",
    spectre: spectreResult.status === "ready" ? spectreResult.file.text : "",
  };
}

describe("extended op-amp and amplifier variants (#2443)", () => {
  it("exports single-to-diff-amplifier symmetrically about vocm in SPICE and Spectre", () => {
    const { spice, spectre } = exported(
      amplifierCell("single-to-diff-amplifier", {
        parameters: { gain: "10", vocm: "0.9" },
      }),
    );
    expect(spice).toContain(
      ".subckt single_to_diff_amplifier VDD VSS VIN VOP VON params: gain=10 vocm=0",
    );
    expect(spice).toContain("EPLUS VOP ncm VIN 0 {gain/2}");
    expect(spice).toContain("EMINUS VON ncm 0 VIN {gain/2}");
    expect(spectre).toContain(
      "subckt single_to_diff_amplifier (VDD VSS VIN VOP VON)",
    );
  });

  it("exports fully-differential-transconductance with complementary gm/2 branches", () => {
    const { spice, spectre } = exported(
      amplifierCell("fully-differential-transconductance", {
        parameters: { gm: "2m" },
      }),
    );
    expect(spice).toContain(
      ".subckt fully_differential_transconductance VDD VSS VIP VIN VOP VON params: gm=1m",
    );
    expect(spice).toContain("GPLUS 0 VOP VIP VIN {gm/2}");
    expect(spice).toContain("GMINUS 0 VON VIN VIP {gm/2}");
    expect(spectre).toContain("GPLUS (0 VOP VIP VIN) vccs gm=gm/2");
  });

  it("exports opamp-compensated for 1 or 2 compensation pins and recognizes both on import", () => {
    const single = exported(amplifierCell("opamp-compensated"));
    expect(single.spice).toContain(
      ".subckt opamp_compensated VDD VSS VIP VIN VOUT COMP1 params: gain=1e6 vhigh=5 vlow=-5",
    );
    expect(single.spice).toContain("Rcomp1 COMP1 0 1G");
    expect(single.spice).not.toContain("icm_opamp_compensated_2");
    expect(
      findBuiltInBodies(single.spice, "spice", "dut.sp").bodies,
    ).toContainEqual(
      expect.objectContaining({
        name: "opamp_compensated",
        symbolId: "opamp-compensated",
      }),
    );

    const dual = exported(
      amplifierCell("opamp-compensated", { wireOptional: true }),
    );
    expect(dual.spice).toContain(
      ".subckt icm_opamp_compensated_2 VDD VSS VIP VIN VOUT COMP1 COMP2 params: gain=1e6 vhigh=5 vlow=-5",
    );
    expect(dual.spice).toContain("Rcomp2 COMP2 0 1G");
    expect(dual.spectre).toContain(
      "subckt icm_opamp_compensated_2 (VDD VSS VIP VIN VOUT COMP1 COMP2)",
    );
    expect(
      findBuiltInBodies(dual.spice, "spice", "dut.sp").bodies,
    ).toContainEqual(
      expect.objectContaining({
        name: "icm_opamp_compensated_2",
        symbolId: "opamp-compensated",
      }),
    );
  });

  it("exports opamp-enable with and without optional GND and preserves custom targets", () => {
    const base = exported(amplifierCell("opamp-enable"));
    expect(base.spice).toContain(
      ".subckt opamp_enable VDD VSS VIP VIN VOUT EN params:",
    );
    const withGnd = exported(
      amplifierCell("opamp-enable", { wireOptional: true }),
    );
    expect(withGnd.spice).toContain(
      ".subckt icm_opamp_enable_gnd VDD VSS VIP VIN VOUT EN GND params:",
    );
    expect(withGnd.spice).toContain("Rgnd GND 0 1G");
    expect(
      findBuiltInBodies(withGnd.spectre, "spectre", "dut.scs").bodies,
    ).toContainEqual(
      expect.objectContaining({
        name: "icm_opamp_enable_gnd",
        symbolId: "opamp-enable",
      }),
    );

    const retargeted = exported(
      amplifierCell("opamp-enable", { wireOptional: true, target: "lm3876" }),
    );
    expect(retargeted.spice).toContain("X1 VDD VSS VIP VIN VOUT EN GND lm3876");
    expect(retargeted.spice).not.toContain("icm_opamp_enable_gnd");
  });

  it("exports opamp-bias with VBIAS and optional EN gating", () => {
    const base = exported(
      amplifierCell("opamp-bias", { parameters: { vbias: "0.75" } }),
    );
    expect(base.spice).toContain(
      ".subckt opamp_bias VDD VSS VIP VIN VOUT VBIAS params:",
    );
    expect(base.spice).toContain("Bbias nbias 0 V={vbias}");

    const withEn = exported(
      amplifierCell("opamp-bias", { wireOptional: true }),
    );
    expect(withEn.spice).toContain(
      ".subckt icm_opamp_bias_en VDD VSS VIP VIN VOUT VBIAS EN params:",
    );
    expect(
      findBuiltInBodies(withEn.spice, "spice", "dut.sp").bodies,
    ).toContainEqual(
      expect.objectContaining({
        name: "icm_opamp_bias_en",
        symbolId: "opamp-bias",
      }),
    );
  });

  it("exports differential-video-amplifier with DC-referenced G1/G2 pins", () => {
    const { spice, spectre } = exported(
      amplifierCell("differential-video-amplifier", {
        parameters: { gain: "100", vocm: "2.5" },
      }),
    );
    expect(spice).toContain(
      ".subckt differential_video_amplifier VDD VSS VIP VIN VOP VON G1 G2 params: gain=100 vocm=0",
    );
    expect(spice).toContain("RG1 G1 0 1G");
    expect(spice).toContain("RG2 G2 0 1G");
    expect(spectre).toContain("RG1 (G1 0) resistor r=1G");
  });

  it("exports differential-line-driver with complementary tri-state outputs", () => {
    const { spice, spectre } = exported(
      amplifierCell("differential-line-driver"),
    );
    expect(spice).toContain(
      ".subckt differential_line_driver VDD VSS VIN VOP VON EN params: vhigh=3.3 vlow=0 vt=1.5 ven=0.5 ron=50 roff=1e12",
    );
    expect(spectre).toContain(
      "subckt differential_line_driver (VDD VSS VIN VOP VON EN)",
    );
  });
});
