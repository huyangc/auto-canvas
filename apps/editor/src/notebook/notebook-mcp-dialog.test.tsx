// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NotebookMcpDialog } from "./notebook-mcp-dialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
const originalClipboard = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);
const originalExecCommand = Object.getOwnPropertyDescriptor(
  document,
  "execCommand",
);

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  if (originalClipboard) {
    Object.defineProperty(navigator, "clipboard", originalClipboard);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
  if (originalExecCommand) {
    Object.defineProperty(document, "execCommand", originalExecCommand);
  } else {
    Reflect.deleteProperty(document, "execCommand");
  }
});

async function mount(props: ComponentProps<typeof NotebookMcpDialog>) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<NotebookMcpDialog {...props} />));
  return { host };
}

describe("NotebookMcpDialog", () => {
  it("renders nothing when closed", async () => {
    const { host } = await mount({ open: false, onClose: vi.fn() });
    expect(
      host.querySelector('[data-testid="notebook-mcp-dialog"]'),
    ).toBeNull();
  });

  it("renders intranet plain-HTTP onboarding URL, MCP endpoint, /agents link and single-quoted Claude command", async () => {
    const { host } = await mount({
      open: true,
      onClose: vi.fn(),
      origin: "http://10.10.1.5:3000",
      baseUrl: "/canvas/",
    });

    const onboardingInput = host.querySelector<HTMLInputElement>(
      '[data-testid="notebook-mcp-onboarding-url"]',
    );
    const endpointInput = host.querySelector<HTMLInputElement>(
      '[data-testid="notebook-mcp-endpoint-url"]',
    );
    const commandArea = host.querySelector<HTMLTextAreaElement>(
      '[data-testid="notebook-mcp-claude-command"]',
    );
    const openLink = host.querySelector<HTMLAnchorElement>(
      '[data-testid="notebook-mcp-open-onboarding"]',
    );
    const agentsLink = host.querySelector<HTMLAnchorElement>(
      '[data-testid="notebook-mcp-agents-link"]',
    );

    expect(onboardingInput?.value).toBe(
      "http://10.10.1.5:3000/canvas/api/mcp/onboarding",
    );
    expect(endpointInput?.value).toBe("http://10.10.1.5:3000/canvas/mcp");
    expect(commandArea?.value).toBe(
      "claude mcp add --transport http analog-canvas 'http://10.10.1.5:3000/canvas/mcp' --header 'Authorization: Bearer ${SILICON_NOTEBOOK_AGENT_TOKEN}'",
    );
    expect(openLink?.getAttribute("href")).toBe(
      "http://10.10.1.5:3000/canvas/api/mcp/onboarding",
    );
    expect(openLink?.getAttribute("target")).toBe("_blank");
    expect(agentsLink?.getAttribute("href")).toBe("/agents");
    expect(agentsLink?.getAttribute("target")).toBe("_blank");
  });

  it("copies onboarding URL, endpoint, and Claude command via clipboard API", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const { host } = await mount({
      open: true,
      onClose: vi.fn(),
      origin: "http://10.10.1.5:3000",
      baseUrl: "/canvas/",
    });

    const copyOnboarding = host.querySelector<HTMLButtonElement>(
      '[data-testid="notebook-mcp-copy-onboarding"]',
    )!;
    await act(async () => {
      copyOnboarding.click();
    });
    expect(writeText).toHaveBeenLastCalledWith(
      "http://10.10.1.5:3000/canvas/api/mcp/onboarding",
    );
    expect(copyOnboarding.textContent).toBe("已复制");

    const copyEndpoint = host.querySelector<HTMLButtonElement>(
      '[data-testid="notebook-mcp-copy-endpoint"]',
    )!;
    await act(async () => {
      copyEndpoint.click();
    });
    expect(writeText).toHaveBeenLastCalledWith(
      "http://10.10.1.5:3000/canvas/mcp",
    );
    expect(copyEndpoint.textContent).toBe("已复制");

    const copyCommand = host.querySelector<HTMLButtonElement>(
      '[data-testid="notebook-mcp-copy-command"]',
    )!;
    await act(async () => {
      copyCommand.click();
    });
    expect(writeText).toHaveBeenLastCalledWith(
      "claude mcp add --transport http analog-canvas 'http://10.10.1.5:3000/canvas/mcp' --header 'Authorization: Bearer ${SILICON_NOTEBOOK_AGENT_TOKEN}'",
    );
    expect(copyCommand.textContent).toBe("已复制");
    expect(
      host.querySelector('[data-testid="notebook-mcp-copy-fallback"]'),
    ).toBeNull();
  });

  it("falls back gracefully on plain HTTP when navigator.clipboard is blocked", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error("insecure context")),
      },
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn().mockReturnValue(false),
    });

    const { host } = await mount({
      open: true,
      onClose: vi.fn(),
      origin: "http://10.10.1.5:3000",
      baseUrl: "/canvas/",
    });

    const copyOnboarding = host.querySelector<HTMLButtonElement>(
      '[data-testid="notebook-mcp-copy-onboarding"]',
    )!;
    await act(async () => {
      copyOnboarding.click();
    });
    expect(
      host.querySelector('[data-testid="notebook-mcp-copy-fallback"]'),
    ).not.toBeNull();

    // When execCommand succeeds, fallback alert clears and button marks copied.
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn().mockReturnValue(true),
    });
    await act(async () => {
      copyOnboarding.click();
    });
    expect(
      host.querySelector('[data-testid="notebook-mcp-copy-fallback"]'),
    ).toBeNull();
    expect(copyOnboarding.textContent).toBe("已复制");
  });

  it("dismisses via close button, backdrop click, and Escape key", async () => {
    const onClose = vi.fn();
    const { host } = await mount({
      open: true,
      onClose,
      origin: "http://10.10.1.5:3000",
      baseUrl: "/canvas/",
    });

    // Clicking inside the dialog card must not dismiss.
    const dialogCard = host.querySelector<HTMLElement>('[role="dialog"]')!;
    await act(async () => {
      dialogCard.click();
    });
    expect(onClose).not.toHaveBeenCalled();

    // Clicking the backdrop dismisses.
    const backdrop = host.querySelector<HTMLElement>(
      '[data-testid="notebook-mcp-dialog"]',
    )!;
    await act(async () => {
      backdrop.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Close button dismisses.
    const closeButton = host.querySelector<HTMLButtonElement>(
      '[data-testid="notebook-mcp-close"]',
    )!;
    await act(async () => {
      closeButton.click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Escape key dismisses.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
