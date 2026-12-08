import { readFileSync } from "node:fs";
import { parseProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import corpusCases from "./corpus-cases.json";

export { corpusCases };

export function loadCorpusFixture(fixture: (typeof corpusCases)[number]) {
  const project = parseProject(readFileSync(fixture.file, "utf8"));
  const document = project.documents.find(
    (doc) => doc.id === (fixture.documentId ?? project.topDocumentId),
  );
  if (!document) throw new Error(`Missing document in ${fixture.file}`);
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  return { project, document, resolver };
}

function loadNamedCorpusFixture(id: string) {
  const fixture = corpusCases.find((entry) => entry.id === id);
  if (!fixture) throw new Error(`Missing corpus entry ${id}`);
  return loadCorpusFixture(fixture);
}

export function loadDifferentialPairFixture() {
  return {
    ...loadNamedCorpusFixture("five-t-ota"),
    probes: {
      referenceDevice: "M1",
      unplacedDevice: "M2",
      rotatedDevice: "M3",
      fixedDevices: ["M3", "M5"],
      inputPort: "P1",
      inputNet: "net-contact-p1",
      outputLabel: "instance-label-P3",
      crossingNets: ["net-ui-7", "net-ui-8"],
      cornerRoute: "route-ui-14",
    } as const,
  };
}

export const loadCommonSourceFixture = () =>
  loadNamedCorpusFixture("common-source");
export const loadLowPassFixture = () => loadNamedCorpusFixture("rc-lowpass");
export const loadInverterChainFixture = () =>
  loadNamedCorpusFixture("two-inverters");
