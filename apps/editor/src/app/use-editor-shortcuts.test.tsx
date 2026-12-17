// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createEmptyDocument } from "@icm/model";
import { afterEach, expect, it, vi } from "vitest";

import { useEditorShortcuts } from "./use-editor-shortcuts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Dependencies = ReturnType<
  Parameters<typeof useEditorShortcuts>[0]["readShortcutDependencies"]
>;

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

/** The few dependencies Undo and Delete reach on an idle canvas. */
function mountRouter(autoLayoutReportOpen: boolean) {
  const editorCommands = {
    state: vi.fn(() => ({ enabled: true, active: false })),
    execute: vi.fn(),
  };
  const dependencies = {
    autoLayoutReportOpen,
    editorCommands,
    document: createEmptyDocument("document", "Main"),
    documentStack: [],
    getCurrentInteractionState: () => ({ kind: "idle" }),
    hasUnsafeWork: () => false,
  } as unknown as Dependencies;
  function Harness() {
    useEditorShortcuts({
      textEditing: null,
      commitTextEditing: vi.fn(),
      document: dependencies.document,
      readShortcutDependencies: () => dependencies,
    });
    return null;
  }
  root = createRoot(document.createElement("div"));
  lastMount = { dependencies };
  return { editorCommands, render: () => root!.render(<Harness />) };
}
let lastMount: { dependencies: Dependencies } | undefined;

const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { ...init, cancelable: true });
  window.dispatchEvent(event);
  return event;
};

it("routes Undo and Delete while no Auto Layout report is open", async () => {
  const { editorCommands, render } = mountRouter(false);
  await act(async () => render());
  press({ key: "z", ctrlKey: true });
  press({ key: "Delete" });
  expect(editorCommands.execute).toHaveBeenCalledWith({ id: "history.undo" });
  expect(editorCommands.execute).toHaveBeenCalledWith({
    id: "selection.delete",
  });
});

it("leaves every key to the open Auto Layout report", async () => {
  const { editorCommands, render } = mountRouter(true);
  await act(async () => render());

  for (const init of [
    { key: "z", ctrlKey: true },
    { key: "z", metaKey: true },
    { key: "Delete" },
    { key: "Backspace" },
    { key: "Escape" },
  ]) {
    const event = press(init);
    // Escape stays with the dialog's own cancel, which closes it.
    expect(event.defaultPrevented).toBe(false);
  }
  expect(editorCommands.execute).not.toHaveBeenCalled();
  expect(editorCommands.state).not.toHaveBeenCalled();
});

/** The router in a given mode, with the pieces a drawing key reaches. */
function mountModeRouter(editorMode: "auto" | "draw") {
  const editorCommands = {
    state: vi.fn(() => ({ enabled: true, active: false })),
    execute: vi.fn(),
  };
  const calls: string[] = [];
  const dependencies = {
    autoLayoutReportOpen: false,
    projectInfoOpen: false,
    editorMode,
    editorCommands,
    document: createEmptyDocument("document", "Main"),
    documentStack: [],
    visualSelection: { annotationIds: [] },
    viewBox: { x: 0, y: 0, width: 100, height: 100 },
    lastCanvasPointRef: { current: null },
    getCurrentInteractionState: () => ({ kind: "idle" }),
    hasUnsafeWork: () => false,
    beginWireLabelEditing: vi.fn(() => true),
    toggleLibraryPanel: vi.fn(() => calls.push("toggle-library")),
    openLibraryPanel: vi.fn(() => calls.push("open-library")),
    toggleProjectPanel: vi.fn(),
    circuitClipboard: { pasteSelection: vi.fn(async () => {}) },
    bringUpDraw: vi.fn((tool: string, run: () => void) => {
      calls.push(`draw:${tool}`);
      run();
    }),
  } as unknown as Dependencies;
  function Harness() {
    useEditorShortcuts({
      textEditing: null,
      commitTextEditing: vi.fn(),
      document: dependencies.document,
      readShortcutDependencies: () => dependencies,
    });
    return null;
  }
  root = createRoot(document.createElement("div"));
  return {
    editorCommands,
    dependencies,
    calls,
    render: () => root!.render(<Harness />),
  };
}

const drawingKeys = [
  { key: "w", tool: "Wire", command: { id: "tool.activate", tool: "wire" } },
  { key: "t", tool: "Text", command: { id: "drafting.add-text" } },
  { key: "i", tool: "Insert", command: { id: "insert.open" } },
  { key: "p", tool: "Cell pin", command: { id: "insert.cell-pin" } },
] as const;

it("brings up Draw for a drawing key in Auto mode, then does its job", async () => {
  for (const { key, tool, command } of drawingKeys) {
    const { editorCommands, calls, render } = mountModeRouter("auto");
    await act(async () => render());
    press({ key });
    expect(calls).toEqual([`draw:${tool}`]);
    expect(editorCommands.execute).toHaveBeenCalledWith(command);
    await act(async () => root?.unmount());
    root = undefined;
  }
  const label = mountModeRouter("auto");
  await act(async () => label.render());
  press({ key: "l" });
  expect(label.calls).toEqual(["draw:Net label"]);
  expect(label.dependencies.beginWireLabelEditing).toHaveBeenCalled();
});

it("opens the library for B in Auto mode, never toggling it shut", async () => {
  const { calls, render } = mountModeRouter("auto");
  await act(async () => render());
  press({ key: "b" });
  expect(calls).toEqual(["draw:Library", "open-library"]);
});

it("keeps drawing keys as they are in Draw mode", async () => {
  const { editorCommands, calls, render } = mountModeRouter("draw");
  await act(async () => render());
  press({ key: "w" });
  press({ key: "b" });
  expect(calls).toEqual(["toggle-library"]);
  expect(editorCommands.execute).toHaveBeenCalledWith({
    id: "tool.activate",
    tool: "wire",
  });
});

it("never switches from a typing target, Project Info, a dialog or the empty card", async () => {
  const { editorCommands, dependencies, calls, render } =
    mountModeRouter("auto");
  await act(async () => render());
  const input = document.createElement("input");
  document.body.append(input);
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "w", bubbles: true, cancelable: true }),
  );
  const card = document.createElement("section");
  card.dataset.testid = "auto-empty-state";
  const cardButton = document.createElement("button");
  card.append(cardButton);
  document.body.append(card);
  cardButton.dispatchEvent(
    new KeyboardEvent("keydown", { key: "w", bubbles: true, cancelable: true }),
  );
  const dialog = document.createElement("dialog");
  dialog.setAttribute("open", "");
  const dialogButton = document.createElement("button");
  dialog.append(dialogButton);
  document.body.append(dialog);
  const blocked = new KeyboardEvent("keydown", {
    key: "w",
    bubbles: true,
    cancelable: true,
  });
  dialogButton.dispatchEvent(blocked);
  expect(blocked.defaultPrevented).toBe(false);
  dialog.remove();
  (dependencies as { projectInfoOpen: boolean }).projectInfoOpen = true;
  await act(async () => render());
  press({ key: "w" });
  expect(calls).toEqual([]);
  expect(editorCommands.execute).not.toHaveBeenCalled();
  input.remove();
  card.remove();
});

it("leaves the mode alone for keys that work in Auto", async () => {
  const { editorCommands, dependencies, calls, render } =
    mountModeRouter("auto");
  await act(async () => render());
  for (const init of [
    { key: "r" },
    { key: "Delete" },
    { key: "m" },
    { key: "v" },
    { key: "n" },
    { key: "q" },
    { key: "z", ctrlKey: true },
  ])
    press(init);
  expect(calls).toEqual([]);
  expect(dependencies.toggleProjectPanel).toHaveBeenCalledWith("netlist");
  expect(dependencies.circuitClipboard.pasteSelection).toHaveBeenCalled();
  expect(editorCommands.execute).toHaveBeenCalledWith({ id: "history.undo" });
  expect(editorCommands.execute).toHaveBeenCalledWith({
    id: "selection.delete",
  });
});

it("keeps a Cell symbol layout's W from a dialog in Auto mode", async () => {
  const { dependencies, calls, render } = mountModeRouter("auto");
  const handleCellLayoutKeyDown = vi.fn(() => true);
  Object.assign(dependencies, { handleCellLayoutKeyDown });
  await act(async () => render());
  const dialog = document.createElement("section");
  dialog.setAttribute("role", "dialog");
  const button = document.createElement("button");
  dialog.append(button);
  document.body.append(dialog);
  button.dispatchEvent(
    new KeyboardEvent("keydown", { key: "w", bubbles: true, cancelable: true }),
  );
  expect(handleCellLayoutKeyDown).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
  // On the canvas the layout still takes it.
  press({ key: "w" });
  expect(handleCellLayoutKeyDown).toHaveBeenCalledOnce();
  dialog.remove();
});

it("blocks window-level editor shortcuts while the Auto New Project chooser is open", async () => {
  const { editorCommands, dependencies, render } = mountModeRouter("auto");
  Object.assign(dependencies, { autoNewProjectOpen: true });
  await act(async () => render());
  press({ key: "z", ctrlKey: true });
  press({ key: "Delete" });
  expect(editorCommands.execute).not.toHaveBeenCalled();
});

it("blocks window-level editor shortcuts and handles Escape while the Notebook MCP modal is open", async () => {
  const { editorCommands, dependencies, render } = mountModeRouter("auto");
  const setNotebookMcpOpen = vi.fn();
  Object.assign(dependencies, { notebookMcpOpen: true, setNotebookMcpOpen });
  await act(async () => render());
  press({ key: "z", ctrlKey: true });
  press({ key: "Delete" });
  expect(editorCommands.execute).not.toHaveBeenCalled();
  const laterCaptureListener = vi.fn();
  window.addEventListener("keydown", laterCaptureListener, true);
  try {
    press({ key: "Escape" });
  } finally {
    window.removeEventListener("keydown", laterCaptureListener, true);
  }
  expect(setNotebookMcpOpen).toHaveBeenCalledWith(false);
  expect(laterCaptureListener).not.toHaveBeenCalled();
});

it("lets Enter activate the Notebook MCP toolbar trigger without finishing a canvas wire", async () => {
  const { dependencies, render } = mountModeRouter("draw");
  const finishWireAtPoint = vi.fn();
  Object.assign(dependencies, {
    tool: "wire",
    wireSource: { x: 0, y: 0 },
    wirePreviewPoint: { x: 40, y: 0 },
    wireDraftSteps: [],
    finishWireAtPoint,
  });
  await act(async () => render());
  const trigger = document.createElement("button");
  trigger.className = "app-action app-action-notebook-mcp";
  document.body.append(trigger);
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  trigger.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  expect(finishWireAtPoint).not.toHaveBeenCalled();
  // On the canvas, Enter still finishes the active wire preview.
  press({ key: "Enter" });
  expect(finishWireAtPoint).toHaveBeenCalledOnce();
  trigger.remove();
});

it("leaves keys on the algorithm segments to them", async () => {
  const { editorCommands, render } = mountRouter(false);
  await act(async () => render());

  const setting = document.createElement("div");
  setting.className = "layout-engine-setting";
  const segment = document.createElement("button");
  setting.append(segment);
  document.body.append(setting);
  for (const init of [
    { key: "u" },
    { key: "z", ctrlKey: true },
    { key: "z", metaKey: true },
  ]) {
    const event = new KeyboardEvent("keydown", {
      ...init,
      bubbles: true,
      cancelable: true,
    });
    segment.dispatchEvent(event);
  }
  expect(editorCommands.execute).not.toHaveBeenCalled();
  setting.remove();

  // Elsewhere, Undo still reaches the drawing.
  press({ key: "z", ctrlKey: true });
  expect(editorCommands.execute).toHaveBeenCalledWith({ id: "history.undo" });
});

it("still blocks a refresh and the bookmark chord from the segments", async () => {
  const { render } = mountRouter(false);
  const setStatus = vi.fn();
  const { dependencies } = lastMount!;
  Object.assign(dependencies, { hasUnsafeWork: () => true, setStatus });
  await act(async () => render());

  const setting = document.createElement("div");
  setting.className = "layout-engine-setting";
  const segment = document.createElement("button");
  setting.append(segment);
  document.body.append(setting);
  const event = new KeyboardEvent("keydown", {
    key: "r",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  segment.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  const bookmark = new KeyboardEvent("keydown", {
    key: "d",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  segment.dispatchEvent(bookmark);
  expect(bookmark.defaultPrevented).toBe(true);
  setting.remove();
  expect(setStatus).toHaveBeenCalledWith(
    "Refresh blocked to protect the current circuit",
  );
  expect(setStatus).toHaveBeenCalledWith(
    "Browser bookmark shortcut blocked while editing",
  );
});

it("routes Alt+W (and desktop Cmd/Ctrl+W) to closeActiveTab without switching Auto to Draw", async () => {
  const { dependencies, calls, render } = mountModeRouter("auto");
  const closeActiveTab = vi.fn();
  Object.assign(dependencies, { canCloseTab: true, closeActiveTab });
  await act(async () => render());

  const altW = press({ key: "w", altKey: true });
  expect(altW.defaultPrevented).toBe(true);
  const macOptionW = press({ key: "∑", code: "KeyW", altKey: true });
  expect(macOptionW.defaultPrevented).toBe(true);
  expect(closeActiveTab).toHaveBeenCalledTimes(2);
  expect(calls).toEqual([]);

  // Held Alt+W key-repeat events are consumed without closing a second tab.
  const repeatedAltW = press({ key: "w", altKey: true, repeat: true });
  expect(repeatedAltW.defaultPrevented).toBe(true);
  expect(closeActiveTab).toHaveBeenCalledTimes(2);

  // Triggering from inside an open menu captures its summary so Keep open restores focus there.
  const menu = document.createElement("details");
  menu.className = "project-menu command-menu";
  menu.setAttribute("open", "");
  const summary = document.createElement("summary");
  summary.textContent = "File";
  const menuItem = document.createElement("button");
  menuItem.textContent = "Save";
  menu.append(summary, menuItem);
  document.body.append(menu);
  menuItem.focus();
  const fromMenu = new KeyboardEvent("keydown", {
    key: "w",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  menuItem.dispatchEvent(fromMenu);
  expect(fromMenu.defaultPrevented).toBe(true);
  expect(closeActiveTab).toHaveBeenLastCalledWith(summary);
  menu.remove();

  // Web ignores Ctrl/Cmd+W.
  const webCtrlW = press({ key: "w", ctrlKey: true });
  expect(webCtrlW.defaultPrevented).toBe(false);
  expect(closeActiveTab).toHaveBeenCalledTimes(3);

  // Modal dialogs block close-tab shortcut.
  const dialog = document.createElement("dialog");
  dialog.setAttribute("open", "");
  document.body.append(dialog);
  const behindDialog = press({ key: "w", altKey: true });
  expect(behindDialog.defaultPrevented).toBe(false);
  expect(closeActiveTab).toHaveBeenCalledTimes(3);
  dialog.remove();

  // Desktop builds also accept Cmd/Ctrl+W.
  Object.assign(dependencies, { desktopCloseShortcut: true });
  await act(async () => render());
  const desktopCmdW = press({ key: "w", metaKey: true });
  expect(desktopCmdW.defaultPrevented).toBe(true);
  expect(closeActiveTab).toHaveBeenCalledTimes(4);

  // Landing screen with no open project ignores Alt+W.
  Object.assign(dependencies, { canCloseTab: false });
  await act(async () => render());
  const onLanding = press({ key: "w", altKey: true });
  expect(onLanding.defaultPrevented).toBe(false);
  expect(closeActiveTab).toHaveBeenCalledTimes(4);
});
