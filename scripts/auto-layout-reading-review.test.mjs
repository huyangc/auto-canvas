import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

it.each([false, true])(
  "preserves the first exposure on export (paired decode failure: %s)",
  async (failPair) => {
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
      let now = 0;
      let focused = true;
      let hidden = false;
      let failNextPair = false;
      let exposures = 0;
      dom = new JSDOM(readFileSync(join(path, "sheet.html"), "utf8"), {
        runScripts: "dangerously",
        pretendToBeVisual: true,
        beforeParse(w) {
          w.performance.now = () => now;
          w.document.hasFocus = () => focused;
          Object.defineProperty(w.document, "hidden", { get: () => hidden });
          w.HTMLImageElement.prototype.decode = async function () {
            if (this.id === "single") exposures++;
            if (this.id === "imgB" && failNextPair) {
              failNextPair = false;
              throw Error("decode failed");
            }
          };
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
        now += 500;
        focused = false;
        dom.window.dispatchEvent(new dom.window.Event("blur"));
        now += 2000;
        // Returning to a visible tab before the window gains focus must not restart the clock.
        const visibility = new dom.window.Event("visibilitychange");
        hidden = true;
        dom.window.document.dispatchEvent(visibility);
        hidden = false;
        dom.window.document.dispatchEvent(visibility);
        now += 3000;
        focused = true;
        dom.window.dispatchEvent(new dom.window.Event("focus"));
        now += 500 + i * 1000;
        failNextPair = failPair;
        await get("reading").onsubmit(submit);
        if (failPair) {
          expect(get("pairError").hidden).toBe(false);
          expect(get("read").hidden).toBe(true);
          now += 8000;
          if (i === 1) {
            get("skipPair").click();
            continue;
          }
          await get("retryPair").onclick();
          expect(get("compare").hidden).toBe(false);
        }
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
      expect(record.results.map((r) => r.answer)).toEqual(["ｍ１", "不确定"]);
      expect(record.results.map((r) => r.activeSeconds)).toEqual([1, 2]);
      expect(exposures).toBe(2);
      expect(record.results[0].preference).toBe(record.results[0].left);
      if (failPair) {
        expect(record.results[1].comparisonSkipped).toBe("image-error");
        expect(record.results[1]).not.toHaveProperty("preference");
        expect(record.results[1]).not.toHaveProperty("skipped");
      } else expect(record.results[1].preference).toBe("tie");
    } finally {
      dom?.window.close();
      rmSync(path, { recursive: true, force: true });
    }
  },
);
