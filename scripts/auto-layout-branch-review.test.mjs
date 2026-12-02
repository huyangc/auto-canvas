import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JSDOM } from "jsdom";
import { it, expect } from "vitest";
it("aligns both viewports, keeps only final symbols in the middle, and lets a reader revise or clear feedback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "branch-review-"));
  const svg = (left, marker) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${left} 0 100 90"><g data-layer="formal"><g data-layer="routes"><path/></g><g data-layer="junctions"><circle/></g><g data-layer="symbols"><g id="${marker}"/></g><g data-layer="annotations"><text data-kind="instance-label">R1</text><text>signal</text></g></g></svg>`;
  let dom;
  try {
    writeFileSync(join(dir, "source.svg"), svg(-30, "original"));
    writeFileSync(join(dir, "a.svg"), svg(10, "old"));
    writeFileSync(join(dir, "b.svg"), svg(30, "moved"));
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        cases: [
          {
            id: "case",
            title: "R1 < C1",
            baseline: "a.svg",
            candidate: "b.svg",
            detail: [20, 4, 25, 30],
            rcReadings: [
              {
                label: "R1 / C1",
                before: { bends: null, spacingGrid: 9 },
                after: { bends: 0, spacingGrid: 6 },
                sameGeometry: null,
              },
            ],
          },
          {
            id: "authored",
            title: "三张已布线图",
            source: "source.svg",
            baseline: "a.svg",
            candidate: "b.svg",
            detail: [20, 4, 25, 30],
          },
        ],
      }),
    );
    execFileSync(process.execPath, [
      "scripts/auto-layout-branch-review.mjs",
      join(dir, "manifest.json"),
      join(dir, "index.html"),
    ]);
    const html = readFileSync(join(dir, "index.html"), "utf8");
    let download;
    dom = new JSDOM(html, {
      url: "https://example.test",
      runScripts: "dangerously",
      beforeParse(w) {
        w.Blob = Blob;
        w.URL.createObjectURL = (b) => {
          download = b;
          return "blob:test";
        };
        w.URL.revokeObjectURL = () => {};
        w.HTMLAnchorElement.prototype.click = () => {};
      },
    });
    const { document, Event, localStorage } = dom.window;
    expect(document.querySelector("details").open).toBe(false);
    expect(
      [...document.querySelectorAll("tbody td")].map(
        (cell) => cell.textContent,
      ),
    ).toEqual(["无法测量 → 0", "9 → 6", "内线无法核对"]);
    const decode = (section) =>
      [...document.querySelectorAll("#case-" + section + " img")].map((img) =>
        new dom.window.DOMParser().parseFromString(
          Buffer.from(img.src.split(",")[1], "base64").toString(),
          "image/svg+xml",
        ),
      );
    const authored = decode("authored");
    expect(
      authored
        .slice(0, 3)
        .map((s) => s.documentElement.getAttribute("viewBox")),
    ).toEqual(Array(3).fill("-30 0 160 90"));
    expect(
      authored.map((s) => s.querySelector('[data-layer="symbols"] g').id),
    ).toEqual(["original", "old", "moved", "original", "old", "moved"]);
    expect(
      authored.every((s) => s.querySelector('[data-layer="routes"] path')),
    ).toBe(true);
    const scenes = decode("case");
    expect(
      scenes.map((s) => s.documentElement.getAttribute("viewBox")),
    ).toEqual([
      ...Array(3).fill("10 0 120 90"),
      ...Array(3).fill("20 4 25 30"),
    ]);
    const [before, seats, after] = scenes;
    expect(before.querySelector("#old")).toBeTruthy();
    expect(seats.querySelector("#moved")).toBeTruthy();
    expect(
      seats.querySelector('[data-layer="routes"],[data-layer="junctions"]'),
    ).toBeNull();
    expect(seats.querySelector('[data-layer="annotations"]').textContent).toBe(
      "R1",
    );
    expect(after.querySelector("path")).toBeTruthy();
    const choice = document.querySelector("select"),
      note = document.querySelector("textarea");
    for (const p of ["baseline", "candidate"]) {
      choice.value = p;
      choice.dispatchEvent(new Event("change"));
    }
    note.value = "less clutter";
    note.dispatchEvent(new Event("input"));
    expect(JSON.parse(localStorage.getItem(localStorage.key(0))).case).toEqual({
      preference: "candidate",
      note: "less clutter",
    });
    document.querySelector("#export").click();
    expect(JSON.parse(await download.text()).results).toEqual([
      { id: "case", preference: "candidate", note: "less clutter" },
    ]);
    document.querySelector("fieldset button").click();
    expect(choice.value).toBe("");
    expect(JSON.parse(localStorage.getItem(localStorage.key(0)))).toEqual({});
  } finally {
    dom?.window.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
