// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AutoNewProjectDialog } from "./auto-new-project-dialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("AutoNewProjectDialog", () => {
  it("renders a native modal dialog, traps Tab focus, handles choices/Escape/backdrop, and restores trigger focus", async () => {
    const onClose = vi.fn();
    const onImportNetlist = vi.fn();
    const onDrawManually = vi.fn();
    const trigger = document.createElement("button");
    trigger.textContent = "New";
    document.body.append(trigger);
    trigger.focus();

    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(
        <AutoNewProjectDialog
          open
          onClose={onClose}
          onImportNetlist={onImportNetlist}
          onDrawManually={onDrawManually}
        />,
      );
    });

    const dialog = host.querySelector<HTMLDialogElement>(
      'dialog[data-testid="auto-new-project-dialog"]',
    )!;
    expect(dialog).not.toBeNull();
    const importBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="new-project-import-netlist"]',
    )!;
    const drawBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="new-project-draw"]',
    )!;
    const closeBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Close"]',
    )!;
    expect(document.activeElement).toBe(importBtn);

    // Tab wraps from the last focusable button back to the first inside the dialog.
    drawBtn.focus();
    await act(async () => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab wraps from the first focusable button to the last.
    await act(async () => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
        }),
      );
    });
    expect(document.activeElement).toBe(drawBtn);

    await act(async () => {
      importBtn.click();
    });
    expect(onImportNetlist).toHaveBeenCalledTimes(1);

    await act(async () => {
      drawBtn.click();
    });
    expect(onDrawManually).toHaveBeenCalledTimes(1);

    await act(async () => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      dialog.click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Closing restores focus back to the original trigger button.
    await act(async () => {
      root!.render(
        <AutoNewProjectDialog
          open={false}
          onClose={onClose}
          onImportNetlist={onImportNetlist}
          onDrawManually={onDrawManually}
        />,
      );
    });
    expect(document.activeElement).toBe(trigger);
  });
});
