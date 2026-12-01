import { useEffect, useRef } from "react";
import { ToolIcon } from "./tool-icon";

/**
 * Shown when the user clicks + New or File → New Project in Auto mode so they
 * can either import a netlist for automatic layout or start a blank schematic
 * in Draw mode without creating an unintended empty project in Auto.
 */
export function AutoNewProjectDialog({
  open,
  onClose,
  onImportNetlist,
  onDrawManually,
}: {
  open: boolean;
  onClose: () => void;
  onImportNetlist: () => void;
  onDrawManually: () => void;
}) {
  const firstActionRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    firstActionRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="auto-new-project-backdrop"
      data-testid="auto-new-project-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="auto-new-project-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auto-new-project-title"
        data-testid="auto-new-project-dialog"
      >
        <header className="auto-new-project-header">
          <div>
            <h2 id="auto-new-project-title">New Project</h2>
            <p>Choose how you want to start this schematic.</p>
          </div>
          <button
            type="button"
            className="auto-new-project-close"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="auto-new-project-options">
          <button
            ref={firstActionRef}
            type="button"
            className="auto-new-project-option auto-new-project-option--primary"
            data-testid="new-project-import-netlist"
            onClick={onImportNetlist}
          >
            <span className="auto-new-project-option-icon" aria-hidden="true">
              <ToolIcon name="netlist" />
            </span>
            <span className="auto-new-project-option-copy">
              <strong>Import netlist (Auto layout)</strong>
              <small>
                Choose a SPICE / SCS netlist (.sp, .spi, .cir, .scs) to generate
                and lay out a schematic automatically.
              </small>
            </span>
          </button>
          <button
            type="button"
            className="auto-new-project-option"
            data-testid="new-project-draw"
            onClick={onDrawManually}
          >
            <span className="auto-new-project-option-icon" aria-hidden="true">
              <svg
                viewBox="0 0 16 16"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M11.5 2.5a1.5 1.5 0 0 1 2.1 2.1L5.8 12.4l-2.8.7.7-2.8 7.8-7.8Z" />
              </svg>
            </span>
            <span className="auto-new-project-option-copy">
              <strong>Draw schematic manually</strong>
              <small>
                Open a blank project and switch to Draw mode to place devices
                and route wires by hand.
              </small>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
