import { parseProject, serializeProject } from "@icm/project-protocol";
import { importSpiceSources } from "../../spice/src/importer.js";

// M1 and M3 have a separate body bias. M2 uses the PMOS default rail.
export async function mixedMosProject() {
  const path = "body-bias.sp";
  const deck = [
    ".model p PMOS",
    ".model n NMOS",
    "M1 d g vdd well p",
    "M2 d g vdd vdd p",
    "M3 d g 0 well n",
    "R1 well 0 1k",
    ".end",
  ].join("\n");
  const imported = await importSpiceSources(
    [{ path, bytes: Buffer.from(deck) }],
    path,
  );
  const project = parseProject(serializeProject(imported.project!));
  const doc = project.documents[0]!;
  const sourceNet = (instanceId: string) =>
    doc.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === instanceId && t.pinName === "S"),
    )!.id;
  doc.mosBulkDefaults = {
    nmosNetId: sourceNet("M3"),
    pmosNetId: sourceNet("M2"),
  };
  return project;
}
