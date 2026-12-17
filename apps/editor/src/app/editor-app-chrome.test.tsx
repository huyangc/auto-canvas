// @vitest-environment jsdom
import { act, createRef, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EditorAppChrome } from "./editor-app-chrome";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function chromeProps(
  overrides: Partial<ComponentProps<typeof EditorAppChrome>> = {},
): ComponentProps<typeof EditorAppChrome> {
  return {
    projectName: "Alpha",
    hasUnsavedWork: false,
    onRenameProject: vi.fn(),
    onProjectNameEditingChange: vi.fn(),
    fileCommands: {
      canRevert: false,
      hasRecoverySessions: false,
      checkAndSave: { enabled: true, execute: vi.fn() },
      projectInputRef: createRef<HTMLInputElement>(),
      onNewProject: vi.fn(),
      onSave: vi.fn(),
      onImportProject: vi.fn(),
      onImportSpice: vi.fn(),
      onExportProject: vi.fn(),
      onExportSvg: vi.fn(),
      onExportRaster: vi.fn(),
      onExportNetlist: vi.fn(),
      onRevert: vi.fn(),
      onOpenRecovery: vi.fn(),
      onOpenInfo: vi.fn(),
      projectTabs: {
        busy: false,
        onNew: vi.fn(),
        onOpenFile: vi.fn(),
        onOpenCloudProjects: vi.fn(),
        onClose: vi.fn(),
      },
    },
    autoLayout: {
      start: { enabled: true, reason: undefined, execute: vi.fn() },
      cancel: null,
    },
    autoLayoutRun: {
      running: false,
      elapsedSeconds: 0,
      progress: null,
      report: null,
    },
    editorMode: "auto",
    onChangeMode: vi.fn(),
    coachVisible: false,
    onDismissCoach: vi.fn(),
    compactLayout: false,
    undo: { enabled: false, execute: vi.fn() },
    redo: { enabled: false, execute: vi.fn() },
    importNetlist: {
      inputRef: createRef<HTMLInputElement>(),
      onFiles: vi.fn(),
    },
    agentAction: null,
    drawingToolbar: {
      libraryPanelOpen: false,
      projectPanel: null,
      leftPanelsDisabled: false,
      styleProfileId: "razavi",
      onStartInsert: vi.fn(),
      tool: "pointer",
      documentSettingsOpen: false,
      onToggleLibrary: vi.fn(),
      onToggleNetlist: vi.fn(),
      onToggleProjectCode: vi.fn(),
      onActivateTool: vi.fn(),
      onAddText: vi.fn(),
      onOpenDocumentSettings: vi.fn(),
      resetLabels: { enabled: false, execute: vi.fn() },
    },
    hierarchyToolbar: {
      documents: [],
      activeDocumentId: "doc-1",
      topDocumentId: "doc-1",
      navigationDepth: 0,
      canEnter: false,
      onTop: vi.fn(),
      onSelectDocument: vi.fn(),
      onEnter: vi.fn(),
      onManageCells: vi.fn(),
      onPlaceCell: vi.fn(),
    },
    telemetry: {
      snapshot: {
        selectedInternalRouteCount: 0,
        revision: 1,
        sourceStatus: "in-sync",
        documentCount: 1,
        projectName: "Alpha",
        activeDocumentId: "doc-1",
        activeDocumentName: "Main",
        activeInstanceCount: 0,
        instanceCount: 0,
        netCount: 0,
        activeTool: "pointer",
        flightlineCount: 0,
        displayedFlightlineCount: 0,
        crossingCount: 0,
        annotationCount: 0,
        structuralDiagnosticCount: 0,
        diagnosticCheckStatus: "unchecked",
        visualDiagnosticCount: 0,
        blockingDiagnosticCount: 0,
      },
    },
    ...overrides,
  };
}

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

async function mount(initial: ComponentProps<typeof EditorAppChrome>) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<EditorAppChrome {...initial} />));
  return {
    host,
    render: (next: ComponentProps<typeof EditorAppChrome>) =>
      act(async () => root!.render(<EditorAppChrome {...next} />)),
  };
}

describe("EditorAppChrome top bar New button and inline project rename", () => {
  it("exposes a + New button in Auto and Draw modes that opens a new project tab", async () => {
    const props = chromeProps({ editorMode: "auto" });
    const view = await mount(props);
    const newButton = () =>
      view.host.querySelector<HTMLButtonElement>(
        '[data-testid="new-project-button"]',
      );
    expect(newButton()).not.toBeNull();
    expect(newButton()!.disabled).toBe(false);
    await act(async () => newButton()!.click());
    expect(props.fileCommands.projectTabs!.onNew).toHaveBeenCalledTimes(1);

    await view.render({
      ...props,
      editorMode: "draw",
      fileCommands: {
        ...props.fileCommands,
        projectTabs: { ...props.fileCommands.projectTabs!, busy: true },
      },
    });
    expect(newButton()).not.toBeNull();
    expect(newButton()!.disabled).toBe(true);
  });

  it("renames the project inline on click with Enter, Escape, and blur", async () => {
    const onRenameProject = vi.fn();
    const onProjectNameEditingChange = vi.fn();
    const props = chromeProps({
      projectName: "Alpha",
      onRenameProject,
      onProjectNameEditingChange,
    });
    const view = await mount(props);
    const nameButton = () =>
      view.host.querySelector<HTMLButtonElement>("button.app-project-name");
    const nameInput = () =>
      view.host.querySelector<HTMLInputElement>("input.app-project-name-input");

    expect(nameButton()).not.toBeNull();
    expect(nameButton()!.textContent).toBe("Alpha");
    expect(
      nameButton()!.querySelector(".app-project-name-edit-icon"),
    ).not.toBeNull();

    // Single-click opens inline input and marks editing active.
    await act(async () => nameButton()!.click());
    expect(nameInput()).not.toBeNull();
    expect(nameInput()!.value).toBe("Alpha");
    expect(onProjectNameEditingChange).toHaveBeenLastCalledWith(true);

    // Enter commits trimmed new name.
    nameInput()!.value = "  Beta Amp  ";
    await act(async () => {
      nameInput()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(nameInput()).toBeNull();
    expect(onRenameProject).toHaveBeenCalledWith("Beta Amp");
    expect(onProjectNameEditingChange).toHaveBeenLastCalledWith(false);

    // Escape cancels without renaming.
    onRenameProject.mockClear();
    await act(async () => nameButton()!.click());
    nameInput()!.value = "Cancelled";
    await act(async () => {
      nameInput()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(nameInput()).toBeNull();
    expect(onRenameProject).not.toHaveBeenCalled();
    expect(onProjectNameEditingChange).toHaveBeenLastCalledWith(false);

    // Blur commits changed name, and ignores blank names.
    await act(async () => nameButton()!.click());
    nameInput()!.value = "   ";
    await act(async () => {
      nameInput()!.blur();
    });
    expect(nameInput()).toBeNull();
    expect(onRenameProject).not.toHaveBeenCalled();

    await act(async () => nameButton()!.click());
    nameInput()!.value = "Gamma";
    await act(async () => {
      nameInput()!.blur();
    });
    expect(nameInput()).toBeNull();
    expect(onRenameProject).toHaveBeenCalledWith("Gamma");
  });

  it("cancels inline editing cleanly when the project name changes externally", async () => {
    const onProjectNameEditingChange = vi.fn();
    const props = chromeProps({
      projectName: "Alpha",
      onProjectNameEditingChange,
    });
    const view = await mount(props);
    await act(async () =>
      view.host
        .querySelector<HTMLButtonElement>("button.app-project-name")!
        .click(),
    );
    expect(
      view.host.querySelector("input.app-project-name-input"),
    ).not.toBeNull();
    expect(onProjectNameEditingChange).toHaveBeenLastCalledWith(true);

    await view.render({ ...props, projectName: "Switched Tab" });
    expect(view.host.querySelector("input.app-project-name-input")).toBeNull();
    expect(onProjectNameEditingChange).toHaveBeenLastCalledWith(false);
  });

  it("places User Analytics inside the account menu rather than as a standalone top-bar button in notebook mode", async () => {
    const view = await mount(
      chromeProps({
        notebookUser: {
          id: "u-admin",
          displayName: "Local Curator",
          isAdmin: true,
        },
      }),
    );
    const analyticsLinks = view.host.querySelectorAll(
      '[data-testid="open-analytics"]',
    );
    expect(analyticsLinks).toHaveLength(1);
    const accountMenu = view.host.querySelector(
      '[data-testid="header-account-menu"]',
    )!;
    expect(accountMenu.contains(analyticsLinks[0]!)).toBe(true);
    expect(
      view.host.querySelector(
        '.app-chrome-actions > [data-testid="open-analytics"]',
      ),
    ).toBeNull();
  });

  it("shows a top-left Silicon Notebook home icon in notebook mode and keeps unsaved dot off the File button", async () => {
    const view = await mount(
      chromeProps({
        hasUnsavedWork: true,
        notebookUser: {
          id: "u1",
          displayName: "Local Curator",
          isAdmin: false,
          backHref: "/#groups&group=grp-1",
          backLabel: "返回 Silicon Notebook 群组",
        },
      }),
    );
    const homeLink = view.host.querySelector<HTMLAnchorElement>(
      '[data-testid="notebook-home-link"]',
    )!;
    expect(homeLink).not.toBeNull();
    expect(homeLink.getAttribute("href")).toBe("/#groups&group=grp-1");
    expect(homeLink.getAttribute("aria-label")).toBe(
      "返回 Silicon Notebook 群组",
    );

    // Unsaved indicator appears beside project name only, never inside the File button.
    const dots = view.host.querySelectorAll(
      '[data-testid="project-unsaved-indicator"]',
    );
    expect(dots).toHaveLength(1);
    const projectNameBtn = view.host.querySelector(".app-project-name")!;
    expect(projectNameBtn.contains(dots[0]!)).toBe(true);
    const fileToggle = view.host.querySelector(
      '[data-testid="project-menu-toggle"]',
    )!;
    expect(fileToggle.querySelector(".project-unsaved-indicator")).toBeNull();
  });

  it("omits the Silicon Notebook home icon outside notebook mode", async () => {
    const view = await mount(chromeProps());
    expect(
      view.host.querySelector('[data-testid="notebook-home-link"]'),
    ).toBeNull();
  });

  it("hides the project name and unsaved dots and disables undo/redo when no project is open in Auto landing", async () => {
    const view = await mount(
      chromeProps({
        editorMode: "auto",
        projectOpen: false,
        hasUnsavedWork: true,
        undo: { enabled: true, execute: vi.fn() },
        redo: { enabled: true, execute: vi.fn() },
      }),
    );
    expect(view.host.querySelector(".app-project-name")).toBeNull();
    expect(
      view.host.querySelector('[data-testid="project-unsaved-indicator"]'),
    ).toBeNull();
    expect(
      view.host.querySelector(".project-unsaved-indicator--compact"),
    ).toBeNull();
    expect(
      view.host.querySelector<HTMLButtonElement>(
        '[data-testid="draw-tool-undo"]',
      )!.disabled,
    ).toBe(true);
    expect(
      view.host.querySelector<HTMLButtonElement>(
        '[data-testid="draw-tool-redo"]',
      )!.disabled,
    ).toBe(true);
    expect(
      view.host.querySelector<HTMLButtonElement>(
        '[data-testid="new-project-button"]',
      )!.disabled,
    ).toBe(false);
    expect(
      view.host.querySelector('[data-testid="import-netlist-button"]'),
    ).not.toBeNull();
  });

  it("places the notebook MCP Agent icon button between Auto Layout and File only in notebook mode", async () => {
    const standalone = await mount(chromeProps());
    expect(
      standalone.host.querySelector('[data-testid="open-notebook-mcp"]'),
    ).toBeNull();

    const execute = vi.fn();
    await standalone.render(
      chromeProps({
        notebookUser: {
          id: "u-1",
          displayName: "Alice",
          isAdmin: false,
        },
        notebookMcpAction: {
          label: "Agent MCP 接入",
          execute,
        },
      }),
    );

    const actions = standalone.host.querySelector(".app-chrome-actions")!;
    const autoLayoutButton = actions.querySelector(
      '[data-testid="auto-layout-button"]',
    )!;
    const mcpButton = actions.querySelector<HTMLButtonElement>(
      '[data-testid="open-notebook-mcp"]',
    )!;
    const fileMenu = actions.querySelector('[data-testid="project-menu"]')!;

    expect(mcpButton).not.toBeNull();
    expect(
      autoLayoutButton.compareDocumentPosition(mcpButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      mcpButton.compareDocumentPosition(fileMenu) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    await act(async () => {
      mcpButton.click();
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("shows a subtle close button beside the project name only in single-tab mode and hides it while renaming", async () => {
    const props = chromeProps({ projectName: "Alpha", tabCount: 1 });
    const view = await mount(props);
    const closeButton = () =>
      view.host.querySelector<HTMLButtonElement>(
        '[data-testid="project-close-button"]',
      );

    expect(closeButton()).not.toBeNull();
    expect(closeButton()!.getAttribute("aria-label")).toBe("Close tab Alpha");
    expect(closeButton()!.getAttribute("aria-keyshortcuts")).toBe("Alt+W");
    expect(closeButton()!.disabled).toBe(false);

    const buttonEl = closeButton()!;
    await act(async () => buttonEl.click());
    expect(props.fileCommands.projectTabs!.onClose).toHaveBeenCalledWith(
      buttonEl,
    );

    // Inline renaming hides the close button until editing ends.
    await act(async () =>
      view.host
        .querySelector<HTMLButtonElement>("button.app-project-name")!
        .click(),
    );
    expect(closeButton()).toBeNull();
    await act(async () => {
      view.host
        .querySelector<HTMLInputElement>("input.app-project-name-input")!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
    });
    expect(closeButton()).not.toBeNull();

    // Busy disables the button; multiple tabs hide it so only the tab strip shows ×.
    await view.render({
      ...props,
      fileCommands: {
        ...props.fileCommands,
        projectTabs: { ...props.fileCommands.projectTabs!, busy: true },
      },
    });
    expect(closeButton()!.disabled).toBe(true);

    await view.render({ ...props, tabCount: 2 });
    expect(closeButton()).toBeNull();

    await view.render({ ...props, tabCount: 1, projectOpen: false });
    expect(closeButton()).toBeNull();
  });
});
