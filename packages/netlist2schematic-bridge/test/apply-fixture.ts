import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseWirePlan, type Snapshot, type Profile } from "../src/index.js";

export const ota = "sky130-ota-5t-gain40-pm60-noise50uv-pvt";
export function fixture(name = "native-rc-filters") {
  const folder = join(import.meta.dirname, "fixtures", name);
  const read = (file: string) => readFileSync(join(folder, file), "utf8");
  const snapshot: Snapshot = JSON.parse(read("snapshot.json")),
    profile: Profile = JSON.parse(read("profile.json"));
  return {
    snapshot,
    profile,
    wire: parseWirePlan(read("engine-wire-plan.json")),
    read,
  };
}
