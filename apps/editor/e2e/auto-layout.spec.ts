import { expect, test } from "@playwright/test";

import { refusedFrameProject } from "../src/features/auto-layout/auto-layout-fixture.test-support";
import {
  expectStatus,
  exportedProject,
  openEditor,
  openProject,
} from "./editor-fixtures";

/** Each Document without its revision: Undo restores content, not revision. */
function documentsWithoutRevision(project: {
  documents: { revision: number }[];
}) {
  return project.documents.map(({ revision: _, ...rest }) => rest);
}

async function runAutoLayout(page: import("@playwright/test").Page) {
  const button = page.getByTestId("auto-layout-button");
  await expect(button).toBeEnabled();
  await button.click();
}

// The real Worker path: plan off the main thread, apply as one transaction,
// and one Undo restores the drawing exactly.
test("Auto Layout applies a plan in one Undo step", async ({ page }) => {
  test.setTimeout(120_000);
  await openEditor(page, "/editor?example=two-stage-op-amp");
  const before = await exportedProject(page);

  await runAutoLayout(page);
  await expectStatus(page, /^Auto Layout applied \(revision \d+\)/);
  await expect(page.getByTestId("auto-layout-cancel")).toHaveCount(0);

  const after = await exportedProject(page);
  expect(documentsWithoutRevision(after)).not.toEqual(
    documentsWithoutRevision(before),
  );

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  const undone = await exportedProject(page);
  expect(documentsWithoutRevision(undone)).toEqual(
    documentsWithoutRevision(before),
  );
});

// A refusal leaves the drawing alone and names the planner's diagnostic.
test("Auto Layout shows a refusal and its Details", async ({ page }) => {
  test.setTimeout(120_000);
  await openProject(page, refusedFrameProject(), "framed-block.icproj.json");
  const before = await exportedProject(page);
  // With everything selected, Delete would remove the drawing.
  await page.locator("body").press("ControlOrMeta+a");

  await runAutoLayout(page);
  await expectStatus(page, /^Auto Layout left the drawing unchanged: /);
  const chip = page.getByTestId("auto-layout-status");
  await expect(chip).toContainText("Auto Layout: refused");
  await chip.getByTestId("auto-layout-details").click();
  const report = page.getByTestId("auto-layout-report");
  await expect(report).toBeVisible();
  await expect(report).toContainText(
    "AUTO_LAYOUT_DRAFTING_INTERFACE_UNSUPPORTED",
  );
  // The dialog owns the keyboard: no Undo or Delete reaches the drawing.
  for (const key of ["Delete", "Control+z", "Meta+z"])
    await page.keyboard.press(key);
  await expect(report).toBeVisible();
  // Escape is the dialog's own: it closes the report, nothing else.
  await page.keyboard.press("Escape");
  await expect(report).toHaveCount(0);
  await expect(page.getByTestId("auto-layout-status")).toHaveCount(0);

  expect(documentsWithoutRevision(await exportedProject(page))).toEqual(
    documentsWithoutRevision(before),
  );
});

async function dragHeaderBy(
  page: import("@playwright/test").Page,
  header: import("@playwright/test").Locator,
  dx: number,
  dy: number,
) {
  const box = (await header.boundingBox())!;
  const startX = box.x + box.width * 0.4;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 5 });
  await page.mouse.up();
}

test("Compare dialog and its zoomed preview lightbox are draggable and zoomable", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.route("**/api/layout-engine", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        engine: "both",
        netlist2schematic: { available: true },
      }),
    });
  });
  await page.route("**/api/netlist2schematic/jobs", async (route) => {
    const body = route.request().postDataJSON() as {
      runId: number;
      documentIds: string[];
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        jobId: "compare-e2e-job",
        runId: body.runId,
        status: "succeeded",
        results: body.documentIds.map((documentId) => ({
          documentId,
          milliseconds: 12,
          result: { edits: [], groups: [], diagnostics: [] },
        })),
      }),
    });
  });

  await openEditor(page, "/editor?example=two-stage-op-amp");

  // Other modal dialogs (e.g. Change Log) also drag from their header.
  await page.getByTestId("statusbar-change-log").click();
  const changeLog = page.getByRole("dialog", { name: "Change Log" });
  await expect(changeLog).toBeVisible();
  const changeLogBefore = (await changeLog.boundingBox())!;
  await dragHeaderBy(
    page,
    changeLog.locator("[data-dialog-drag-handle]"),
    35,
    25,
  );
  const changeLogAfter = (await changeLog.boundingBox())!;
  expect(Math.round(changeLogAfter.x - changeLogBefore.x)).toBe(35);
  expect(Math.round(changeLogAfter.y - changeLogBefore.y)).toBe(25);
  await page.keyboard.press("Escape");
  await expect(changeLog).toHaveCount(0);

  // Trigger Compare mode: Algorithm A (v2) runs in the real Worker, Algorithm B uses the stubbed job.
  await runAutoLayout(page);
  const compareDialog = page.getByRole("dialog", {
    name: "Compare Auto Layout results",
  });
  await expect(compareDialog).toBeVisible({ timeout: 60_000 });

  const compareBefore = (await compareDialog.boundingBox())!;
  await dragHeaderBy(
    page,
    compareDialog.locator("[data-dialog-drag-handle]"),
    30,
    20,
  );
  const compareAfter = (await compareDialog.boundingBox())!;
  expect(Math.round(compareAfter.x - compareBefore.x)).toBe(30);
  expect(Math.round(compareAfter.y - compareBefore.y)).toBe(20);

  // Open the zoomed lightbox from Algorithm A's preview.
  await compareDialog
    .locator(".engine-comparison-preview-trigger")
    .first()
    .click();
  const lightbox = page.getByTestId("engine-comparison-lightbox");
  await expect(lightbox).toBeVisible();
  await expect(lightbox.getByTestId("engine-comparison-zoom-value")).toHaveText(
    "100%",
  );

  // Drag the lightbox by its header.
  const lightboxBefore = (await lightbox.boundingBox())!;
  await dragHeaderBy(
    page,
    lightbox.locator("[data-dialog-drag-handle]"),
    -20,
    15,
  );
  const lightboxAfter = (await lightbox.boundingBox())!;
  expect(Math.round(lightboxAfter.x - lightboxBefore.x)).toBe(-20);
  expect(Math.round(lightboxAfter.y - lightboxBefore.y)).toBe(15);

  // Zoom in with button and real wheel gesture (non-passive wheel stops native scroll drift).
  await lightbox.getByRole("button", { name: "Zoom in" }).click();
  await expect(lightbox.getByTestId("engine-comparison-zoom-value")).toHaveText(
    "125%",
  );
  const viewport = lightbox.getByTestId("engine-comparison-lightbox-viewport");
  const viewportBox = (await viewport.boundingBox())!;
  await page.mouse.move(viewportBox.x + 24, viewportBox.y + 24);
  await page.mouse.wheel(0, -120);
  await expect(lightbox.getByTestId("engine-comparison-zoom-value")).toHaveText(
    "156%",
  );
  // Start with a non-zero scroll offset, then wheel down (zoom out):
  // native scroll would push scrollTop higher, whereas non-passive wheel zoom
  // cancels native scroll and shrinks scrollTop toward the top-left anchor.
  await viewport.evaluate((el) => {
    el.scrollTop = 100;
  });
  await page.mouse.wheel(0, 120);
  await expect(lightbox.getByTestId("engine-comparison-zoom-value")).toHaveText(
    "125%",
  );
  const scrollAfterWheelOut = await viewport.evaluate((el) => el.scrollTop);
  expect(scrollAfterWheelOut).toBeLessThan(100);
  await lightbox.getByRole("button", { name: "Algorithm B" }).click();
  await expect(
    lightbox.getByRole("button", { name: "Algorithm B" }),
  ).toHaveAttribute("aria-pressed", "true");
  await lightbox.getByRole("button", { name: "Reset zoom" }).click();
  await expect(lightbox.getByTestId("engine-comparison-zoom-value")).toHaveText(
    "100%",
  );

  // Escape closes only the lightbox, keeping the comparison dialog open.
  await page.keyboard.press("Escape");
  await expect(lightbox).toHaveCount(0);
  await expect(compareDialog).toBeVisible();

  await compareDialog.getByRole("button", { name: "Keep Algorithm A" }).click();
  await expectStatus(page, /^Auto Layout applied \(revision \d+\)/);
});
