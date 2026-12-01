import { useEffect, useRef, useState } from "react";
import { createId } from "@icm/model";

/** The tab that takes over when `id` leaves, with any others `leaving`:
 * the nearest one left before it, else the first after it; undefined when
 * no other tab remains. */
export function tabAfterLeaving(
  ids: readonly string[],
  id: string,
  leaving: ReadonlySet<string> = new Set([id]),
): string | undefined {
  const at = ids.indexOf(id);
  const stays = (candidate: string) => !leaving.has(candidate);
  return (
    ids.slice(0, at).reverse().find(stays) ?? ids.slice(at + 1).find(stays)
  );
}

/** Only the active editor renders. Inactive tabs retain their actual controller
 * and history; changing tabs is never a Project replace or an undo operation. */
export function useProjectTabs<Session>(options: {
  initial?: {
    activeId: string;
    tabs: { id: string; session: Session }[];
  } | null;
  persist?(
    workspace: { activeId: string; tabs: { id: string; session: Session }[] },
    final: boolean,
  ): void;
  capture(): Session;
  restore(session: Session): void;
  describe(session: Session): {
    name: string;
    dirty: boolean;
    unsafe: boolean;
    cloudId: string | null;
  };
  prepare(): Promise<boolean>;
  onError(message: string): void;
}) {
  const current = useRef(options);
  current.current = options;
  const [activated, setActivated] = useState(!options.initial);
  const activatedRef = useRef(activated);
  activatedRef.current = activated;
  const [activeId, setActiveId] = useState(
    () => options.initial?.activeId ?? createId("tab"),
  );
  const active = useRef(activeId);
  const sessions = useRef(
    new Map<string, Session>(
      options.initial?.tabs.map((tab) => [tab.id, tab.session]),
    ),
  );
  const [ids, setIds] = useState(
    options.initial?.tabs.map((tab) => tab.id) ?? [activeId],
  );
  const [busy, setBusy] = useState(false);
  const transitioning = useRef(false);
  const live = options.capture();
  const liveIds = useRef(ids);
  liveIds.current = ids;
  useEffect(() => {
    if (options.initial) {
      current.current.restore(sessions.current.get(active.current)!);
      setActivated(true);
    }
  }, []);
  const persist = (final: boolean) => {
    if (!current.current.persist || !activatedRef.current) return;
    current.current.persist(
      {
        activeId: active.current,
        tabs: liveIds.current.map((id) => ({
          id,
          session:
            id === active.current
              ? current.current.capture()
              : sessions.current.get(id)!,
        })),
      },
      final,
    );
  };
  const persistenceRef = useRef(persist);
  persistenceRef.current = persist;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // First-change scheduling cannot be starved by continuous edits or dragging.
  useEffect(() => {
    if (timer.current === null && options.persist)
      timer.current = setTimeout(() => {
        timer.current = null;
        persistenceRef.current(false);
      }, 150);
  });
  useEffect(() => {
    const final = () => persistenceRef.current(true);
    const hidden = () => {
      if (document.visibilityState === "hidden") final();
    };
    window.addEventListener("pagehide", final);
    window.addEventListener("beforeunload", final);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      // A render crash unmounts this hook before pagehide. The controller still
      // holds acknowledged edits; journal them before removing the listeners.
      final();
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      window.removeEventListener("pagehide", final);
      window.removeEventListener("beforeunload", final);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);
  const describe = (id: string) =>
    options.describe(id === activeId ? live : sessions.current.get(id)!);
  const transition = async (
    operation: () => void,
    isCurrent?: () => boolean,
  ) => {
    if (transitioning.current) return false;
    transitioning.current = true;
    setBusy(true);
    try {
      if (!(await current.current.prepare())) return false;
      if (isCurrent && !isCurrent()) return false;
      sessions.current.set(active.current, current.current.capture());
      operation();
      return true;
    } catch (error) {
      current.current.onError(
        error instanceof Error ? error.message : String(error),
      );
      return false;
    } finally {
      transitioning.current = false;
      setBusy(false);
    }
  };
  const activate = (id: string) => {
    current.current.restore(sessions.current.get(id)!);
    active.current = id;
    setActiveId(id);
  };
  const select = (id: string) =>
    id === active.current
      ? Promise.resolve(true)
      : transition(() => activate(id));
  /**
   * Close several tabs at once, as Close Others and Close All do. When the
   * active tab closes, tabAfterLeaving takes over, else a new tab from
   * `createEmpty`.
   */
  const closeMany = async (
    closing: readonly string[],
    createEmpty: () => Session,
    options?: { onLastTabClosed?: () => void },
  ) => {
    if (transitioning.current) return;
    const gone = new Set(closing);
    const drop = (remaining: string[]) => {
      for (const id of gone) sessions.current.delete(id);
      liveIds.current = remaining;
      setIds(remaining);
    };
    if (!gone.has(active.current)) {
      drop(liveIds.current.filter((id) => !gone.has(id)));
      return;
    }
    await transition(() => {
      const before = liveIds.current;
      const remaining = before.filter((id) => !gone.has(id));
      const next = tabAfterLeaving(before, active.current, gone);
      let closedLast: { id: string; session: Session } | null = null;
      if (next) activate(next);
      else {
        const emptyId = createId("tab");
        const emptySession = createEmpty();
        sessions.current.set(emptyId, emptySession);
        remaining.push(emptyId);
        activate(emptyId);
        closedLast = { id: emptyId, session: emptySession };
      }
      drop(remaining);
      if (closedLast) {
        options?.onLastTabClosed?.();
        current.current.persist?.(
          { activeId: closedLast.id, tabs: [closedLast] },
          true,
        );
      }
    });
  };
  return {
    activeId,
    currentId: () => active.current,
    /** Live: a tab switch or close is between its preparation and install. */
    isTransitioning: () => transitioning.current,
    busy,
    tabs: ids.map((id) => ({ id, ...describe(id) })),
    hasUnsafeTabs: ids.some((id) => describe(id).unsafe),
    select,
    entries: () =>
      liveIds.current.map((id) => ({
        id,
        session:
          id === active.current
            ? current.current.capture()
            : sessions.current.get(id)!,
      })),
    changed: () => {
      setIds((previous) => [...previous]);
      persistenceRef.current(false);
    },
    open: async (
      create: () => Session,
      cloudId?: string | null,
      request?: {
        replaceActive?: boolean | (() => boolean);
        isCurrent?(): boolean;
        persistOpened?(workspace: {
          activeId: string;
          tabs: { id: string; session: Session }[];
        }): Promise<boolean>;
      },
    ) => {
      const existing = ids.find(
        (id) => cloudId && describe(id).cloudId === cloudId,
      );
      if (existing) return select(existing);
      let saved: Promise<boolean> | undefined;
      const opened = await transition(() => {
        const outgoing = active.current;
        const replaceActive =
          typeof request?.replaceActive === "function"
            ? request.replaceActive()
            : request?.replaceActive === true;
        const id = createId("tab");
        sessions.current.set(id, create());
        const next = replaceActive
          ? [...liveIds.current.filter((item) => item !== outgoing), id]
          : [...liveIds.current, id];
        liveIds.current = next;
        setIds(next);
        activate(id);
        if (replaceActive) sessions.current.delete(outgoing);
        // React may still be rendering the outgoing tab. Persist exactly the
        // sessions committed here, including the newly created controller.
        if (request?.persistOpened)
          saved = request.persistOpened({
            activeId: id,
            tabs: next.map((tabId) => ({
              id: tabId,
              session: sessions.current.get(tabId)!,
            })),
          });
      }, request?.isCurrent);
      return opened && (saved ?? true);
    },
    openBackground: (create: () => Session, cloudId?: string | null) => {
      if (transitioning.current) return false;
      const existing = cloudId
        ? liveIds.current.find((id) => describe(id).cloudId === cloudId)
        : undefined;
      if (existing) return true;
      const id = createId("tab");
      sessions.current.set(id, create());
      liveIds.current = [...liveIds.current, id];
      setIds(liveIds.current);
      persistenceRef.current(false);
      return true;
    },
    /**
     * Bring a closed window's tabs into this one (#1250). They follow the
     * open tabs, the one that was active there becomes active, and an
     * untouched blank placeholder gives way to them. The caller chose them
     * (planWorkspaceReopen); every one is added, since a tab dropped here
     * could hold the only copy of its edits (#1599).
     */
    adopt: (
      incoming: { session: Session; active: boolean }[],
      replaceActive: boolean,
    ) =>
      transition(() => {
        const added = incoming.map(({ session, active: wasActive }) => {
          const id = createId("tab");
          sessions.current.set(id, session);
          return { id, wasActive };
        });
        if (!added.length) return;
        const outgoing = active.current;
        const next = [
          ...liveIds.current.filter((id) => !replaceActive || id !== outgoing),
          ...added.map(({ id }) => id),
        ];
        liveIds.current = next;
        setIds(next);
        activate((added.find(({ wasActive }) => wasActive) ?? added[0]!).id);
        if (replaceActive) sessions.current.delete(outgoing);
      }),
    /** Close one tab; the tab strip owns the user's decision first. */
    close: (
      id: string,
      createEmpty: () => Session,
      options?: { onLastTabClosed?: () => void },
    ) => closeMany([id], createEmpty, options),
    closeMany,
    /**
     * Drop a tab whose edits the person chose not to keep (#1288). Unlike
     * close, nothing of it is captured, prepared or staged first, so its
     * content cannot come back with the window's saved tabs. The last tab
     * gives way to `createEmpty`. False while another tab change runs.
     */
    discard: (id: string, createEmpty: () => Session) => {
      if (transitioning.current) return false;
      const before = liveIds.current;
      const remaining = before.filter((candidate) => candidate !== id);
      if (id === active.current) {
        const next = tabAfterLeaving(before, id) ?? createId("tab");
        if (!remaining.length) {
          sessions.current.set(next, createEmpty());
          remaining.push(next);
        }
        activate(next);
      }
      sessions.current.delete(id);
      liveIds.current = remaining;
      setIds(remaining);
      return true;
    },
  };
}
