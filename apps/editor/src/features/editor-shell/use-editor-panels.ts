import { useEffect, useState } from "react";

export const LIBRARY_WIDTH_MIN = 180;
// Allow the Library to expand across the workspace.
export const LIBRARY_WIDTH_MAX = 960;
const LIBRARY_WIDTH_DEFAULT = 248;

function clampLibraryWidth(width: number): number {
  if (!Number.isFinite(width)) return LIBRARY_WIDTH_DEFAULT;
  return Math.min(
    LIBRARY_WIDTH_MAX,
    Math.max(LIBRARY_WIDTH_MIN, Math.round(width)),
  );
}

export type LeftPanelMode = "library" | "objects";

export interface UseEditorPanelsOptions {
  initialCompact: boolean;
  compactMediaQuery: string;
  forceInitialLibraryOpen?: boolean;
  libraryStorageKey: string;
  libraryWidthStorageKey: string;
}

/** Flat owner of responsive shell-panel state and Library persistence. */
export function useEditorPanels(options: UseEditorPanelsOptions) {
  const [leftPanelMode, setLeftPanelMode] = useState<LeftPanelMode>("library");
  const [libraryPanelOpen, setLibraryPanelOpen] = useState(() => {
    if (options.forceInitialLibraryOpen) return true;
    if (typeof window === "undefined") return true;
    try {
      return window.localStorage.getItem(options.libraryStorageKey) !== "false";
    } catch {
      return true;
    }
  });
  const [libraryWidth, setLibraryWidthState] = useState(() => {
    if (typeof window === "undefined") return LIBRARY_WIDTH_DEFAULT;
    try {
      const stored = window.localStorage.getItem(
        options.libraryWidthStorageKey,
      );
      return stored === null
        ? LIBRARY_WIDTH_DEFAULT
        : clampLibraryWidth(Number(stored));
    } catch {
      return LIBRARY_WIDTH_DEFAULT;
    }
  });
  const [compactLayout, setCompactLayout] = useState(options.initialCompact);
  const [compactLibraryPanelOpen, setCompactLibraryPanelOpen] = useState(false);
  const [selectionOpen, setSelectionOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [agentPanelOpen, setAgentPanelOpen] = useState(false);
  const [agentDetailsOpen, setAgentDetailsOpen] = useState(false);
  const [agentStatusDismissed, setAgentStatusDismissed] = useState(false);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mediaQuery = window.matchMedia(options.compactMediaQuery);
    const updateCompactLayout = (): void => {
      setCompactLayout(mediaQuery.matches);
      if (mediaQuery.matches) setCompactLibraryPanelOpen(false);
    };
    updateCompactLayout();
    mediaQuery.addEventListener("change", updateCompactLayout);
    return () => mediaQuery.removeEventListener("change", updateCompactLayout);
  }, [options.compactMediaQuery]);

  const persistLibraryOpen = (open: boolean): void => {
    try {
      window.localStorage.setItem(options.libraryStorageKey, String(open));
    } catch {
      // Library visibility stays usable when browser storage is unavailable.
    }
  };

  /** Commit a dragged panel width, clamped to the readable range. */
  const setLibraryWidth = (width: number): void => {
    const next = clampLibraryWidth(width);
    setLibraryWidthState(next);
    try {
      window.localStorage.setItem(options.libraryWidthStorageKey, String(next));
    } catch {
      // The panel stays resizable when browser storage is unavailable.
    }
  };

  const togglePanel = (): void => {
    if (compactLayout) {
      setCompactLibraryPanelOpen((current) => {
        const next = !current;
        if (next) setSelectionOpen(false);
        return next;
      });
      return;
    }
    setLibraryPanelOpen((current) => {
      const next = !current;
      persistLibraryOpen(next);
      return next;
    });
  };

  /** Show the Library, never hide it (a drawing key pressed in Auto mode). */
  const showPanel = (): void => {
    if (compactLayout) {
      setCompactLibraryPanelOpen(true);
      setSelectionOpen(false);
      return;
    }
    setLibraryPanelOpen(true);
    persistLibraryOpen(true);
  };
  const openLibraryPanel = () => {
    setLeftPanelMode("library");
    showPanel();
  };
  const toggleLeftPanel = (mode: LeftPanelMode) => {
    if (leftPanelMode === mode) togglePanel();
    else {
      setLeftPanelMode(mode);
      showPanel();
    }
  };
  const toggleLibraryPanel = () => toggleLeftPanel("library");
  const toggleObjectsPanel = () => toggleLeftPanel("objects");

  const closeSearch = (): void => {
    setSearchOpen(false);
    setSearchQuery("");
  };

  return {
    agentDetailsOpen,
    agentPanelOpen,
    agentStatusDismissed,
    closeSearch,
    compactLayout,
    compactLibraryPanelOpen,
    libraryPanelOpen,
    libraryWidth,
    leftPanelMode,
    openLibraryPanel,
    searchOpen,
    searchQuery,
    selectionOpen,
    setAgentDetailsOpen,
    setAgentPanelOpen,
    setAgentStatusDismissed,
    setCompactLayout,
    setCompactLibraryPanelOpen,
    setLibraryPanelOpen,
    setLibraryWidth,
    setSearchOpen,
    setSearchQuery,
    setSelectionOpen,
    toggleLibraryPanel,
    toggleObjectsPanel,
  };
}
