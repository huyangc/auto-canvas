import { importSpiceSources } from "@icm/spice";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";

/** Differential pairs with mirror loads, a common bias and distinct tail nodes. */
export async function differentialChain(
  stages: number,
  capacitiveLoads = false,
) {
  const lines = [
    "* Differential chain",
    ".model nmos_1v8 nmos",
    ".model pmos_1v8 pmos",
  ];
  for (let i = 0; i < stages; i++) {
    const left = i ? `p${i - 1}` : "vinp";
    const right = i ? `n${i - 1}` : "vinn";
    if (capacitiveLoads)
      lines.push(
        `CLA${i} n${i} gnd capacitor c=1p`,
        `CRA${i} p${i} gnd capacitor c=1p`,
      );
    lines.push(
      `ML${i} n${i} ${left} t${i} gnd nmos_1v8 w=2u l=0.18u`,
      `MR${i} p${i} ${right} t${i} gnd nmos_1v8 w=2u l=0.18u`,
      `MT${i} t${i} vbias gnd gnd nmos_1v8 w=4u l=0.5u`,
      `MP${i} n${i} n${i} vdd vdd pmos_1v8 w=4u l=0.3u`,
      `MQ${i} p${i} n${i} vdd vdd pmos_1v8 w=4u l=0.3u`,
    );
  }
  lines.push(
    "MB vbias vbias gnd gnd nmos_1v8 w=4u l=0.5u",
    "R1 vdd vbias resistor r=10k",
    ".end",
  );
  const path = "chain.sp";
  const { project } = await importSpiceSources(
    [{ path, bytes: new TextEncoder().encode(lines.join("\n")) }],
    path,
    {},
    { namingProfile: "native" },
  );
  if (!project) throw new Error("SPICE import failed");
  const document = project.documents.find(
    (d) => d.id === project.topDocumentId,
  )!;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  return { document, resolver, project };
}
