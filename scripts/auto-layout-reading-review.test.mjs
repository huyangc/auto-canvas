import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

it("records one unseen drawing per question and decodes the reader's blind vote on export", async () => {
  const path = mkdtempSync(join(tmpdir(), "reading-review-"));
  let dom;
  try {
    const cases = ["one", "two"].map((id) => ({
      id,
      title: "</script> case",
      question: "Trace the input",
      baseline: "base.svg",
      candidate: "new.svg",
      answers: ["M1"],
    }));
    writeFileSync(join(path, "manifest.json"), JSON.stringify({ cases }));
    for (const file of ["base", "new"])
      writeFileSync(
        join(path, file + ".svg"),
        '<svg xmlns="http://www.w3.org/2000/svg"><title>' +
          file +
          "</title></svg>",
      );
    execFileSync(process.execPath, [
      "scripts/auto-layout-reading-review.mjs",
      join(path, "manifest.json"),
      join(path, "sheet.html"),
    ]);
    let output;
    dom = new JSDOM(readFileSync(join(path, "sheet.html"), "utf8"), {
      runScripts: "dangerously",
      pretendToBeVisual: true,
      beforeParse(w) {
        w.HTMLImageElement.prototype.decode = async () => {};
        w.Blob = Blob;
        w.URL.createObjectURL = (blob) => {
          output = blob;
          return "blob:test";
        };
        w.URL.revokeObjectURL = () => {};
        w.HTMLAnchorElement.prototype.click = () => {};
      },
    });
    const get = (id) => dom.window.document.getElementById(id);
    const submit = new dom.window.Event("submit", { cancelable: true });
    for (let i = 0; i < 2; i++) {
      expect(get("done").hidden).toBe(true);
      await get("begin").onclick();
      expect(get("name").textContent).toBe("</script> case");
      expect(get("compare").hidden).toBe(true);
      get("answer").value = i === 0 ? "ｍ１" : "不确定";
      await get("reading").onsubmit(submit);
      expect(get("imgA").src).not.toBe(get("imgB").src);
      get("vote").querySelector(
        'input[value="' + (i === 0 ? "A" : "tie") + '"]',
      ).checked = true;
      get("vote").dispatchEvent(submit);
    }
    expect(get("done").hidden).toBe(false);
    get("export").click();
    const record = JSON.parse(await output.text());
    expect(record.sheetId).toMatch(/^[a-f0-9]{64}$/);
    expect(new Set(record.results.map((r) => r.first)).size).toBe(2);
    expect(new Set(record.results.map((r) => r.left)).size).toBe(2);
    expect(record.results.map((r) => r.correct)).toEqual([true, false]);
    expect(record.results[0].preference).toBe(record.results[0].left);
    expect(record.results[1].preference).toBe("tie");
  } finally {
    dom?.window.close();
    rmSync(path, { recursive: true, force: true });
  }
});
