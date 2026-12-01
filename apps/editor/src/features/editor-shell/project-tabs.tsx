import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ContextMenu } from "../../components/context-menu";
import "./project-tabs.css";

const InlineConfirm = lazy(() =>
  import("../../components/inline-confirm").then((module) => ({
    default: module.InlineConfirm,
  })),
);

export interface TabSaveAndCloseResult {
  closed: boolean;
  error?: string;
}

export function ProjectTabs({
  cloudEnabled = true,
  tabs,
  activeId,
  busy,
  onSelect,
  onRename,
  onEditingChange,
  onClose,
  onCloseMany,
  onSaveAndClose,
  closeActiveTab,
  onNew,
  onOpenFile,
  onOpenCloudProjects,
}: {
  cloudEnabled?: boolean;
  tabs: { id: string; name: string; dirty: boolean; cloudId?: string | null }[];
  activeId: string;
  busy: boolean;
  onSelect(id: string): Promise<boolean>;
  onRename(id: string, name: string): void;
  onEditingChange(editing: boolean): void;
  onClose(id: string): void;
  /** Close Others and Close All, after any unsaved tab is confirmed. */
  onCloseMany(ids: readonly string[]): void;
  /**
   * Save dirty tab(s) (incrementally to Cloud or local export) and close them.
   * When omitted, dirty tabs fall back to the 2-way discard/keep decision.
   */
  onSaveAndClose?: (ids: readonly string[]) => Promise<TabSaveAndCloseResult>;
  /** Filled with the active tab's ×, for File's Close tab. */
  closeActiveTab?: RefObject<((trigger: HTMLElement | null) => void) | null>;
  onNew(): void;
  onOpenFile(): void;
  onOpenCloudProjects(): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{
    id: string;
    original: string;
    width: number;
  } | null>(null);
  const renameSession = useRef(editing);
  const nameInput = useRef<HTMLInputElement>(null);
  const renamedByClick = useRef<string | null>(null);
  const finishRename = (value: string | null) => {
    const session = renameSession.current;
    if (!session) return false;
    renameSession.current = null;
    setEditing(null);
    onEditingChange(false);
    if (value === session.original) return false;
    const name = value?.trim();
    if (name && name !== session.original && name.length <= 120) {
      onRename(session.id, name);
      return true;
    }
    return false;
  };
  useEffect(() => {
    if (editing) {
      nameInput.current?.focus({ preventScroll: true });
      nameInput.current?.select();
    }
  }, [editing]);
  // A rename ends with its tab, or with the strip: a name field removed while
  // focused never blurs, and the editor kept refusing every Project switch
  // for an edit nobody could see (#1462).
  const editedTabGone =
    editing !== null && !tabs.some((tab) => tab.id === editing.id);
  useEffect(() => {
    if (editedTabGone) finishRename(null);
  }, [editedTabGone]);
  // The strip's own lifetime; the callback only clears the editor's flag.
  useEffect(
    () => () => {
      if (renameSession.current) onEditingChange(false);
    },
    [],
  );
  // With one project the strip row hides; File holds its actions and
  // Project Info its rename. The component stays for its close decisions and
  // menu, which an open one keeps answerable.
  const stripShown = tabs.length > 1;
  // A rename the strip hides under ends as a blur would end it.
  useEffect(() => {
    if (!stripShown) finishRename(nameInput.current?.value ?? null);
  }, [stripShown]);
  const [closing, setClosing] = useState<string | null>(null);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [savingClose, setSavingClose] = useState(false);
  const savingCloseRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const effectiveBusy = busy || savingClose;
  const selecting = useRef<{ id: string; promise: Promise<boolean> } | null>(
    null,
  );
  const selectTab = (id: string) => {
    if (effectiveBusy) return;
    finishRename(nameInput.current?.value ?? null);
    setClosing(null);
    setCloseError(null);
    const request = { id, promise: onSelect(id) };
    selecting.current = request;
    void request.promise.finally(() => {
      if (selecting.current === request) selecting.current = null;
    });
  };
  const closeTrigger = useRef<HTMLElement | null>(null);
  const closeTarget = tabs.find((tab) => tab.id === closing);
  useEffect(() => {
    setClosing(null);
    setCloseError(null);
  }, [activeId]);
  // A tab's right-click menu, and several tabs it closes once confirmed.
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(
    null,
  );
  const [closingMany, setClosingMany] = useState<readonly string[] | null>(
    null,
  );
  /** Unsaved edits, or a rename the click just committed (not yet in `tabs`). */
  const unsaved = (id: string) =>
    tabs.find((tab) => tab.id === id)?.dirty === true ||
    renamedByClick.current === id;
  /** Bound to an existing Cloud Project: eligible for automatic incremental save on close. */
  const cloudBound = (id: string) =>
    cloudEnabled && tabs.find((tab) => tab.id === id)?.cloudId != null;
  const unsavedClosing = (closingMany ?? []).filter(unsaved).length;
  const saveActionLabel = cloudEnabled ? "Save & close" : "Export & close";
  const savePendingLabel = cloudEnabled ? "Saving…" : "Exporting…";
  const runAutoSaveClose = async (
    ids: readonly string[],
    onFailure: (message: string) => void,
    onSuccess?: () => void,
  ) => {
    if (!onSaveAndClose || savingCloseRef.current) return;
    savingCloseRef.current = true;
    setSavingClose(true);
    try {
      const result = await onSaveAndClose(ids);
      if (!mountedRef.current) return;
      if (!result.closed) {
        onFailure(
          result.error ?? "Could not save to Cloud before closing. Try again.",
        );
      } else {
        onSuccess?.();
      }
    } catch (error) {
      if (!mountedRef.current) return;
      onFailure(
        error instanceof Error
          ? error.message
          : "Could not save to Cloud before closing. Try again.",
      );
    } finally {
      savingCloseRef.current = false;
      if (mountedRef.current) setSavingClose(false);
    }
  };
  const runConfirmSaveAndClose = async (ids: readonly string[]) => {
    if (!onSaveAndClose) return;
    const result = await onSaveAndClose(ids);
    if (!result.closed) {
      throw new Error(
        result.error ??
          (cloudEnabled
            ? "Could not save to Cloud. Try again."
            : "Could not export the Project. Try again."),
      );
    }
  };
  /**
   * Closes one tab:
   * - Clean tab: closes immediately.
   * - Dirty Cloud-bound tab: automatically saves incrementally to Cloud and
   *   closes on success; prompts only on failure.
   * - Dirty unbound tab: asks before closing (Save/Export & close, Close
   *   without saving, Keep open).
   */
  const closeOne = (id: string, trigger: HTMLElement | null) => {
    if (effectiveBusy || !tabs.some((item) => item.id === id)) return;
    if (!unsaved(id)) {
      onClose(id);
      return;
    }
    if (onSaveAndClose && cloudBound(id)) {
      closeTrigger.current = trigger;
      setClosingMany(null);
      setClosing(null);
      setCloseError(null);
      void runAutoSaveClose([id], (message) => {
        setCloseError(message);
        setClosingMany(null);
        setClosing(id);
      });
      return;
    }
    closeTrigger.current = trigger;
    setCloseError(null);
    setClosingMany(null);
    setClosing(id);
  };
  useEffect(() => {
    if (!closeActiveTab) return;
    closeActiveTab.current = (trigger) => {
      if (!effectiveBusy) closeOne(activeId, trigger);
    };
  });
  const closeMany = (ids: readonly string[]) => {
    if (effectiveBusy || !ids.length) return;
    setClosing(null);
    setCloseError(null);
    const dirtyIds = ids.filter(unsaved);
    if (!dirtyIds.length) {
      onCloseMany(ids);
      return;
    }
    const boundDirtyIds = dirtyIds.filter(cloudBound);
    const unboundDirtyIds = dirtyIds.filter((id) => !cloudBound(id));
    if (onSaveAndClose && boundDirtyIds.length > 0) {
      if (unboundDirtyIds.length === 0) {
        void runAutoSaveClose(ids, (message) => {
          setCloseError(message);
          setClosing(null);
          setClosingMany(ids);
        });
        return;
      }
      // Mixed bulk close: auto-save and close Cloud-bound dirty tabs first,
      // then ask only for the remaining tabs that still need a decision.
      const boundSet = new Set(boundDirtyIds);
      const remainingIds = ids.filter((id) => !boundSet.has(id));
      void runAutoSaveClose(
        boundDirtyIds,
        (message) => {
          setCloseError(message);
          setClosing(null);
          setClosingMany(ids);
        },
        () => {
          setCloseError(null);
          setClosing(null);
          setClosingMany(remainingIds);
        },
      );
      return;
    }
    setClosingMany(ids);
  };
  const keyboardFocus = useRef(false);
  useEffect(() => {
    if (effectiveBusy || renameSession.current) return;
    const focused =
      keyboardFocus.current || list.current?.contains(document.activeElement);
    keyboardFocus.current = false;
    if (focused)
      list.current
        ?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
        ?.focus({ preventScroll: true });
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length, effectiveBusy]);
  return (
    <div
      className="project-tabs-workspace"
      onPointerDownCapture={(event) => {
        // Keep the click target stable: focus-induced blur must not resize a
        // tab between pointer down and click. Outside the bar blur is normal.
        if (
          event.button === 0 &&
          renameSession.current &&
          event.target !== nameInput.current
        )
          event.preventDefault();
      }}
      onClickCapture={(event) => {
        const owner = renameSession.current?.id;
        renamedByClick.current =
          event.target !== nameInput.current &&
          finishRename(nameInput.current?.value ?? null)
            ? (owner ?? null)
            : null;
      }}
    >
      <div
        className="project-tabs"
        data-testid="project-tabs"
        hidden={!stripShown}
      >
        <div role="tablist" aria-label="Open projects" ref={list}>
          {tabs.map((tab) => (
            <div
              className="project-tab"
              key={tab.id}
              data-active={tab.id === activeId}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab.id === activeId}
                tabIndex={tab.id === activeId ? 0 : -1}
                disabled={effectiveBusy && selecting.current?.id !== tab.id}
                title={tab.name}
                aria-description="Double-click to rename"
                data-editing={editing?.id === tab.id}
                onClick={() => selectTab(tab.id)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ id: tab.id, x: event.clientX, y: event.clientY });
                }}
                onDoubleClick={(event) => {
                  const button = event.currentTarget;
                  const selected =
                    selecting.current?.id === tab.id
                      ? selecting.current.promise
                      : Promise.resolve(!effectiveBusy && tab.id === activeId);
                  const session = {
                    id: tab.id,
                    original: tab.name,
                    width: button.getBoundingClientRect().width,
                  };
                  void selected.then((applied) => {
                    if (!applied || !button.isConnected) return;
                    setClosing(null);
                    renameSession.current = session;
                    onEditingChange(true);
                    setEditing(session);
                  });
                }}
                onKeyDown={(event) => {
                  const index = tabs.findIndex((item) => item.id === tab.id);
                  const next =
                    event.key === "ArrowRight"
                      ? (index + 1) % tabs.length
                      : event.key === "ArrowLeft"
                        ? (index + tabs.length - 1) % tabs.length
                        : event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? tabs.length - 1
                            : null;
                  if (next !== null) {
                    event.preventDefault();
                    event.stopPropagation();
                    keyboardFocus.current = true;
                    selectTab(tabs[next]!.id);
                  }
                }}
              >
                {tab.dirty ? (
                  <span
                    className="project-unsaved-indicator project-tab-unsaved-dot"
                    aria-label="Unsaved"
                    title="Unsaved changes"
                  >
                    ●{" "}
                  </span>
                ) : null}
                {tab.name}
              </button>
              {editing?.id === tab.id ? (
                <input
                  ref={nameInput}
                  className="project-tab-name-input"
                  aria-label="Project name"
                  autoComplete="off"
                  maxLength={120}
                  defaultValue={editing.original}
                  style={{ width: editing.width }}
                  onBlur={(event) => finishRename(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter" || event.key === "Escape") {
                      event.preventDefault();
                      finishRename(
                        event.key === "Enter"
                          ? event.currentTarget.value
                          : null,
                      );
                      list.current
                        ?.querySelector<HTMLButtonElement>(
                          '[aria-selected="true"]',
                        )
                        ?.focus({ preventScroll: true });
                    }
                  }}
                />
              ) : null}
              <button
                type="button"
                aria-label={`Close tab ${tab.name}`}
                data-tab-close={tab.id}
                disabled={effectiveBusy}
                onClick={(event) => closeOne(tab.id, event.currentTarget)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          title="New project tab"
          aria-label="New project tab"
          disabled={effectiveBusy}
          onClick={onNew}
        >
          ＋
        </button>
        <button
          type="button"
          title="Open file in new tab"
          aria-label="Open file in new tab"
          disabled={effectiveBusy}
          onClick={onOpenFile}
        >
          ↗
        </button>
        {cloudEnabled ? (
          <button
            type="button"
            className="project-tabs-cloud-button"
            title="Open Cloud Project…"
            aria-label="Open Cloud Project…"
            aria-haspopup="dialog"
            disabled={effectiveBusy}
            onClick={onOpenCloudProjects}
          >
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4.5 12.25h7.25a2.75 2.75 0 0 0 .5-5.45A4 4 0 0 0 4.6 5.6a3 3 0 0 0-.1 6.65z" />
            </svg>
          </button>
        ) : null}
      </div>
      {menu ? (
        <ContextMenu
          position={menu}
          label="Tab"
          testId="project-tab-menu"
          onClose={() => setMenu(null)}
        >
          {(
            [
              ["Close", [menu.id]],
              [
                "Close Others",
                tabs.map(({ id }) => id).filter((id) => id !== menu.id),
              ],
              ["Close All", tabs.map(({ id }) => id)],
            ] as const
          ).map(([label, ids]) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              className="context-menu-item"
              disabled={effectiveBusy || !ids.length}
              onClick={() => {
                setMenu(null);
                if (label === "Close")
                  closeOne(
                    menu.id,
                    list.current?.querySelector<HTMLButtonElement>(
                      `[data-tab-close="${CSS.escape(menu.id)}"]`,
                    ) ?? null,
                  );
                else closeMany(ids);
              }}
            >
              {label}
            </button>
          ))}
        </ContextMenu>
      ) : null}
      {closingMany && !closeTarget ? (
        <div
          className="project-tab-close-decision"
          data-testid="project-tab-close-decision"
        >
          <span>
            Close{" "}
            {closingMany.length === 1 ? "1 tab" : `${closingMany.length} tabs`}?{" "}
            {unsavedClosing === 1
              ? "1 has unsaved changes."
              : `${unsavedClosing} have unsaved changes.`}{" "}
          </span>
          <Suspense fallback={null}>
            <InlineConfirm
              open
              disabled={effectiveBusy}
              aria-label={`Close ${closingMany.length === 1 ? "1 tab" : `${closingMany.length} tabs`}`}
              {...(onSaveAndClose
                ? {
                    primaryLabel: saveActionLabel,
                    primaryPendingLabel: savePendingLabel,
                    onPrimary: () => runConfirmSaveAndClose(closingMany),
                  }
                : {})}
              externalError={closeError}
              confirmLabel="Close without saving"
              cancelLabel="Keep open"
              onOpenChange={(next) => {
                if (!next) {
                  setClosingMany(null);
                  setCloseError(null);
                }
              }}
              onConfirm={() => {
                onCloseMany(closingMany);
                setClosingMany(null);
                setCloseError(null);
              }}
            >
              Close tabs
            </InlineConfirm>
          </Suspense>
        </div>
      ) : null}
      {closeTarget ? (
        <div
          className="project-tab-close-decision"
          data-testid="project-tab-close-decision"
        >
          <Suspense fallback={null}>
            <InlineConfirm
              key={closeTarget.id}
              open
              disabled={effectiveBusy}
              aria-label={`Close tab ${closeTarget.name}`}
              {...(onSaveAndClose
                ? {
                    primaryLabel: saveActionLabel,
                    primaryPendingLabel: savePendingLabel,
                    onPrimary: () => runConfirmSaveAndClose([closeTarget.id]),
                  }
                : {})}
              externalError={closeError}
              confirmLabel="Close without saving"
              cancelLabel="Keep open"
              onOpenChange={(next) => {
                if (!next) {
                  setClosing(null);
                  setCloseError(null);
                  requestAnimationFrame(() => closeTrigger.current?.focus());
                }
              }}
              onConfirm={() => {
                onClose(closeTarget.id);
                setClosing(null);
                setCloseError(null);
              }}
            >
              Close tab
            </InlineConfirm>
          </Suspense>
        </div>
      ) : null}
    </div>
  );
}
