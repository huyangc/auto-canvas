// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NotebookMcpDialog } from "./notebook-mcp-dialog";
import { createScopedFetch } from "./scoped-fetch";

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
const originalFetch = globalThis.fetch;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  globalThis.fetch = originalFetch;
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
    // Guides users to hidden-input env setup rather than echoing tokens in shell history.
    expect(host.textContent).toContain("read -rs SILICON_NOTEBOOK_AGENT_TOKEN");
    expect(host.textContent).not.toContain(
      'export SILICON_NOTEBOOK_AGENT_TOKEN="snm_',
    );
    // Plain-HTTP endpoints show the trusted-intranet transport notice.
    expect(
      host.querySelector('[data-testid="notebook-mcp-http-note"]'),
    ).not.toBeNull();
  });

  it("omits the plain-HTTP transport notice for HTTPS endpoints", async () => {
    const { host } = await mount({
      open: true,
      onClose: vi.fn(),
      origin: "https://notebook.example.com",
      baseUrl: "/canvas/",
    });
    expect(
      host.querySelector('[data-testid="notebook-mcp-http-note"]'),
    ).toBeNull();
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
    const dialogCard = host.querySelector<HTMLElement>(".notebook-mcp-dialog")!;
    await act(async () => {
      dialogCard.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      dialogCard.click();
    });
    expect(onClose).not.toHaveBeenCalled();

    // Dragging a selection from inside the dialog and releasing on the backdrop
    // targets click at <dialog>; it must stay open to avoid discarding selection.
    const backdrop = host.querySelector<HTMLDialogElement>(
      '[data-testid="notebook-mcp-dialog"]',
    )!;
    expect(backdrop.tagName).toBe("DIALOG");
    await act(async () => {
      dialogCard.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      backdrop.click();
    });
    expect(onClose).not.toHaveBeenCalled();

    // A genuine click starting and ending on the backdrop dismisses.
    await act(async () => {
      backdrop.dispatchEvent(new Event("pointerdown", { bubbles: true }));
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

  it("moves focus inside on open, traps Tab/Shift+Tab, and restores trigger focus on close", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Trigger";
    document.body.append(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const onClose = vi.fn();
    const { host } = await mount({
      open: true,
      onClose,
      origin: "http://10.10.1.5:3000",
      baseUrl: "/canvas/",
    });

    const dialog = host.querySelector<HTMLDialogElement>(
      '[data-testid="notebook-mcp-dialog"]',
    )!;
    const closeButton = host.querySelector<HTMLButtonElement>(
      '[data-testid="notebook-mcp-close"]',
    )!;
    const copyCommand = host.querySelector<HTMLButtonElement>(
      '[data-testid="notebook-mcp-copy-command"]',
    )!;

    // Focus moved inside the dialog on open.
    expect(document.activeElement).toBe(closeButton);

    // Shift+Tab on the first focusable element wraps to the last focusable element.
    await act(async () => {
      closeButton.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(document.activeElement).toBe(copyCommand);

    // Tab on the last focusable element wraps back to the first focusable element.
    await act(async () => {
      copyCommand.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(document.activeElement).toBe(closeButton);

    // Closing restores focus to the trigger outside the dialog.
    expect(dialog.open).toBe(true);
    await act(async () => {
      root!.render(
        <NotebookMcpDialog
          open={false}
          onClose={onClose}
          origin="http://10.10.1.5:3000"
          baseUrl="/canvas/"
        />,
      );
    });
    expect(document.activeElement).toBe(trigger);
  });

  it("withholds token handoff guidance while checking and when the onboarding probe fails", async () => {
    let resolveProbe!: (value: Response) => void;
    globalThis.fetch = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          resolveProbe = resolve;
        }),
    );

    const { host } = await mount({
      open: true,
      onClose: vi.fn(),
      origin: "http://10.10.1.5:3000",
      baseUrl: "/canvas/",
    });

    // While checking, do not recommend handing over a bearer token yet.
    expect(
      host.querySelector('[data-testid="notebook-mcp-onboarding-checking"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-testid="notebook-mcp-onboarding-guidance"]'),
    ).toBeNull();
    expect(host.querySelector("h3")?.textContent).not.toContain("推荐");

    // Non-2xx response transitions to unavailable and directs to manual setup.
    await act(async () => {
      resolveProbe(new Response("error", { status: 503 }));
      await Promise.resolve();
    });
    expect(
      host.querySelector('[data-testid="notebook-mcp-origin-unavailable"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-testid="notebook-mcp-onboarding-guidance"]'),
    ).toBeNull();
    expect(
      host
        .querySelector('[data-testid="notebook-mcp-copy-command"]')
        ?.classList.contains("notebook-mcp-action-primary"),
    ).toBe(true);
  });

  it("warns and withholds token handoff guidance when server onboarding publishes a loopback or different endpoint", async () => {
    for (const published of [
      "http://127.0.0.1:4310/canvas/mcp",
      "http://10.10.1.5:3000/canvas/mcp-preview/mcp",
    ]) {
      const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          `# Analog Canvas MCP\n- MCP endpoint: \`${published}\`\n`,
          {
            status: 200,
            headers: { "content-type": "text/markdown; charset=utf-8" },
          },
        ),
      );
      globalThis.fetch = fetchSpy;

      const { host } = await mount({
        open: true,
        onClose: vi.fn(),
        origin: "http://10.10.1.5:3000",
        baseUrl: "/canvas/",
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(fetchSpy).toHaveBeenCalledWith(
        "/canvas/api/mcp/onboarding",
        expect.objectContaining({ credentials: "omit" }),
      );
      expect(
        host.querySelector('[data-testid="notebook-mcp-origin-warning"]'),
        published,
      ).not.toBeNull();
      expect(
        host.querySelector('[data-testid="notebook-mcp-onboarding-guidance"]'),
      ).toBeNull();
      expect(host.querySelector("h3")?.textContent).not.toContain("推荐");
      expect(
        host
          .querySelector('[data-testid="notebook-mcp-copy-command"]')
          ?.classList.contains("notebook-mcp-action-primary"),
      ).toBe(true);

      await act(async () => root?.unmount());
      root = undefined;
      document.body.innerHTML = "";
    }
  });

  it("treats non-markdown responses as unavailable instead of verified", async () => {
    globalThis.fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          "<html>- MCP endpoint: `http://10.10.1.5:3000/canvas/mcp`</html>",
          { status: 200, headers: { "content-type": "text/html" } },
        ),
      );

    const { host } = await mount({
      open: true,
      onClose: vi.fn(),
      origin: "http://10.10.1.5:3000",
      baseUrl: "/canvas/",
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      host.querySelector('[data-testid="notebook-mcp-origin-unavailable"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-testid="notebook-mcp-onboarding-guidance"]'),
    ).toBeNull();
  });

  it("shows token handoff guidance and recommended badge only after confirming onboarding matches browser origin", async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        "# Analog Canvas MCP\n- MCP endpoint: `http://10.10.1.5:3000/canvas/mcp` — configure this exact URL\n",
        {
          status: 200,
          headers: { "content-type": "text/markdown; charset=utf-8" },
        },
      ),
    );

    const { host } = await mount({
      open: true,
      onClose: vi.fn(),
      origin: "http://10.10.1.5:3000",
      baseUrl: "/canvas/",
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      host.querySelector('[data-testid="notebook-mcp-origin-warning"]'),
    ).toBeNull();
    expect(
      host.querySelector('[data-testid="notebook-mcp-onboarding-guidance"]'),
    ).not.toBeNull();
    expect(host.querySelector("h3")?.textContent).toContain("推荐");
    expect(
      host
        .querySelector('[data-testid="notebook-mcp-copy-onboarding"]')
        ?.classList.contains("notebook-mcp-action-primary"),
    ).toBe(true);
  });

  it("bypasses notebook scoped-fetch Authorization injection when publicFetch is provided", async () => {
    const receivedAuthHeaders: Array<string | null> = [];
    const nativeFetch = vi.fn<typeof fetch>(async (input, init) => {
      const headers = new Headers(
        input instanceof Request ? input.headers : init?.headers,
      );
      const auth = headers.get("Authorization");
      receivedAuthHeaders.push(auth);
      if (auth !== null) {
        return new Response("Do not send credentials", { status: 400 });
      }
      return new Response(
        "# Analog Canvas MCP\n- MCP endpoint: `http://10.10.1.5:3000/canvas/mcp` — configure this exact URL\n",
        {
          status: 200,
          headers: { "content-type": "text/markdown; charset=utf-8" },
        },
      );
    });
    const scoped = createScopedFetch({
      native: nativeFetch,
      token: "notebook-session-token",
      origin: "http://10.10.1.5:3000",
      apiPrefix: "/canvas/api/",
      onUnauthorized: vi.fn(),
    });
    globalThis.fetch = scoped.fetch;

    const { host } = await mount({
      open: true,
      onClose: vi.fn(),
      publicFetch: nativeFetch,
      origin: "http://10.10.1.5:3000",
      baseUrl: "/canvas/",
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(receivedAuthHeaders).toEqual([null]);
    expect(
      host.querySelector('[data-testid="notebook-mcp-onboarding-guidance"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-testid="notebook-mcp-origin-unavailable"]'),
    ).toBeNull();
  });
});
