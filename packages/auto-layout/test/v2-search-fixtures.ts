import type { SchematicDocument } from "@icm/model";
import { circuit } from "./document-fixture.js";

export function cascade(cells: number, tap?: number) {
  const parts: Record<string, string> = {
    supply: "vdd-port",
    ground: "ground",
    input: "port",
    output: "port",
  };
  const nets: Record<string, string[]> = {
    power: ["supply.P"],
    return: ["ground.0"],
    drive: ["input.P", "p0.G", "n0.G"],
  };
  for (let i = 0; i < cells; i++) {
    parts[`p${i}`] = "pmos";
    parts[`n${i}`] = "nmos";
    nets.power?.push(`p${i}.S`);
    nets.return?.push(`n${i}.S`);
    nets[`link-${i}`] = [
      `p${i}.D`,
      `n${i}.D`,
      ...(i === cells - 1 ? ["output.P"] : [`p${i + 1}.G`, `n${i + 1}.G`]),
    ];
  }
  if (tap !== undefined) {
    // Monitor terminals increase the degree of the one shared inter-block net.
    for (let i = 0; i < 3; i++) {
      parts[`monitor-${i}`] = "port";
      nets[`link-${tap}`]?.push(`monitor-${i}.P`);
    }
  }
  const document = circuit(parts, nets);
  document.netlist = {
    name: "cascade",
    formalParameters: [],
    terminals: [
      {
        id: "in",
        name: "in",
        direction: "input",
        netId: "drive",
        interfaceInstanceIds: ["input"],
      },
      {
        id: "out",
        name: "out",
        direction: "output",
        netId: `link-${cells - 1}`,
        interfaceInstanceIds: ["output"],
      },
    ],
  };
  if (tap !== undefined) {
    document.netlist.terminals.push(
      ...Array.from({ length: 3 }, (_, i) => ({
        id: `observe-${i}`,
        name: `observe-${i}`,
        direction: "output" as const,
        netId: `link-${tap}`,
        interfaceInstanceIds: [`monitor-${i}`],
      })),
    );
  }
  return document;
}

export function namedPorts(
  document: SchematicDocument,
  ports: [
    netId: string,
    direction: "input" | "output",
    id: string,
    name?: string,
  ][],
) {
  document.netlist = {
    name: "crossing_fixture",
    formalParameters: [],
    terminals: ports.map(([netId, direction, id, name = netId]) => ({
      id: `terminal-${netId}`,
      name,
      direction,
      netId,
      interfaceInstanceIds: [id],
    })),
  };
  return document;
}

export function analogLogic() {
  const document = circuit(
    {
      drive: "port",
      clock: "port",
      output: "port",
      ground: "ground",
      power: "vdd-port",
      first: "nmos",
      steer: "nmos",
      load1: "resistor",
      load2: "resistor",
      X1: "nor-gate",
      X2: "inverter",
      X3: "inverter",
    },
    {
      vin: ["drive.P", "first.G"],
      clk: ["clock.P", "X1.B"],
      signal: ["first.D", "load1.2", "steer.G"],
      data: ["steer.D", "load2.2", "X1.A"],
      next: ["X1.Y", "X2.A"],
      last: ["X2.Y", "X3.A"],
      out: ["X3.Y", "output.P"],
      gnd: ["ground.P", "first.S", "steer.S"],
      vdd: ["power.P", "load1.1", "load2.1"],
    },
  );
  return namedPorts(document, [
    ["vin", "input", "drive"],
    ["clk", "input", "clock"],
    ["out", "output", "output"],
  ]);
}

export function clockBooster() {
  const document = circuit(
    {
      M1: "nmos",
      M2: "pmos",
      M3: "nmos",
      M4: "pmos",
      C1: "capacitor",
      bias: "port",
      input: "port",
      signal: "port",
      supply: "vdd-port",
      localSupply: "vdd-port",
      ground: "ground",
      output: "port",
    },
    {
      drive: ["input.P", "M1.G", "M2.G"],
      clock: ["M1.D", "M2.D", "C1.1"],
      vdd: ["supply.P", "localSupply.P", "M2.S", "M3.G"],
      gnd: ["ground.0", "M1.S"],
      boost: ["M3.D", "M4.S", "C1.2"],
      sourceSignal: ["signal.P", "M3.S"],
      pumped: ["M4.D", "output.P"],
      gateBias: ["bias.P", "M4.G"],
    },
  );
  document.netlist = {
    name: "clock_booster",
    formalParameters: [],
    terminals: (
      [
        ["input", "drive", "input", "CLK"],
        ["signal", "sourceSignal", "input", "Vin"],
        ["bias", "gateBias", "input", "Vbias"],
        ["output", "pumped", "output", "Vout"],
      ] as const
    ).map(([id, netId, direction, name]) => ({
      id: `terminal-${id}`,
      name,
      netId,
      direction,
      interfaceInstanceIds: [id],
    })),
  };
  document.presentation.grid = 5;
  return document;
}
