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
  it("offers netlist import and manual drawing choices and closes on Escape or backdrop click", async () => {
    const onClose = vi.fn();
    const onImportNetlist = vi.fn();
    const onDrawManually = vi.fn();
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

    expect(
      host.querySelector('[data-testid="auto-new-project-dialog"]'),
    ).not.toBeNull();
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>(
          '[data-testid="new-project-import-netlist"]',
        )!
        .click();
    });
    expect(onImportNetlist).toHaveBeenCalledTimes(1);

    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="new-project-draw"]')!
        .click();
    });
    expect(onDrawManually).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      host
        .querySelector<HTMLElement>(
          '[data-testid="auto-new-project-backdrop"]',
        )!
        .click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
