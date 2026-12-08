import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createRoutePath } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  placement,
  withPlacements,
} from "../../../../../packages/auto-layout/src/geometry.js";
import { classifyNets } from "../../../../../packages/auto-layout/src/net-roles.js";
import { readabilityNetlist } from "../../../../../packages/auto-layout/src/readability-netlist.js";
import { netlistMirrorPairs } from "../../../../../packages/auto-layout/src/readability-netlist-symmetry.js";
import {
  hasMatchedRcReference,
  seriesRcAlignment,
} from "../../../../../packages/auto-layout/src/series-rc-layout.js";
import { resolvedSymmetry } from "../../../../../packages/auto-layout/src/symmetry.js";
import { importNetlistProject } from "./netlist-import.test-support";

it.each([false, true])(
  "requires independent evidence for compensation peers split across stages (extra gate load %s)",
  async (extraLoad) => {
    const file = "compensated-amplifier.cir";
    const text = readFileSync(
      new URL("./fixtures/" + file, import.meta.url),
      "utf8",
    );
    // The unilateral load at M1.G breaks the reflection while leaving the R145
    // R1/R2 pairing in one stage and C1/C2 pairing in the other.
    const input = extraLoad
      ? text.replace(".ends dut", "Rasym net8 VSS 5k\n.ends dut")
      : text;
    const project = await importNetlistProject(input, file, (name) =>
      name.toLowerCase(),
    );
    const source = project.documents.find((d) => d.netlist?.name === "dut")!;
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    const seats = new Map(
      source.instances.map((i, index) => [i.id, placement(index * 100, 400)]),
    );
    seats.set("C1", placement(350, 90, "none", 90));
    seats.set("R1", placement(410, 90, "none", 90));
    seats.set("C2", placement(670, 90, "none", 270));
    seats.set("R2", placement(610, 90, "none", 180));
    const d = withPlacements(source, seats);
    const net = d.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === "R1" && t.pinName === "2"),
    )!;
    d.routes = [
      createRoutePath({
        id: "left-wire",
        netId: net.id,
        start: { kind: "terminal", instanceId: "R1", pinName: "2" },
        end: { kind: "terminal", instanceId: "C1", pinName: "1" },
        bends: [],
        modes: ["manual"],
      }),
    ];
    expect(seriesRcAlignment(d, resolver)).toEqual({
      opportunities: 2,
      aligned: 1,
    });
    const correspondence = (pairs: readonly (readonly [string, string])[]) =>
      ["R", "C"].filter((k) =>
        pairs.some(
          ([a, b]) => [a, b].includes(k + "1") && [a, b].includes(k + "2"),
        ),
      );
    const stages = resolvedSymmetry(
      d,
      resolver,
      classifyNets(d, resolver),
    ).components.map((s) => correspondence(s.pairs));
    expect(stages).toEqual(expect.arrayContaining([["R"], ["C"]]));
    expect(stages).not.toContainEqual(["R", "C"]);
    const mirror = [
      ...netlistMirrorPairs(readabilityNetlist(d, resolver)),
    ].some((m) => correspondence(m.pairs).length === 2);
    expect(mirror).toBe(!extraLoad);
    expect(hasMatchedRcReference(d, resolver)).toBe(!extraLoad);
  },
);
