import { useEffect, useMemo, useRef } from "react";
import { executeTransaction } from "@icm/edit-engine";
import type { CircuitProject, SchematicDocument } from "@icm/model";
import { renderDocumentSvg } from "@icm/render-svg";
import { createProjectSymbolResolver, builtInSymbols } from "@icm/symbols";
import { DialogCloseButton } from "../../components/dialog-close-button";
import { useDialogDrag } from "../../components/dialog-drag";
import type { AutoLayoutCellResult } from "./auto-layout-protocol";
import type { Comparison, EngineChoice } from "./both-engines-worker";
import { ZoomablePreview } from "./zoomable-preview";
import "./engine-comparison-dialog.css";

function CellPreview({
  name,
  document,
  project,
  row,
}: {
  name: string;
  document: SchematicDocument;
  project: CircuitProject;
  row: AutoLayoutCellResult;
}) {
  const { edits, diagnostics } = row.result;
  const refused = diagnostics.some((d) => d.severity === "error");
  const src = useMemo(() => {
    if (refused) return null;
    try {
      const resolver = createProjectSymbolResolver(project, builtInSymbols);
      let drawing = document;
      if (edits.length) {
        const result = executeTransaction(
          document,
          {
            transactionId: "layout-preview",
            documentId: document.id,
            expectedRevision: document.revision,
            actor: { kind: "human", id: "editor" },
            edits,
          },
          {
            symbolResolver: resolver,
            externalSubcircuitDefinitions:
              project.externalSubcircuitDefinitions,
          },
        );
        if (!result.ok) return null;
        drawing = result.document;
      }
      return (
        "data:image/svg+xml;charset=utf-8," +
        encodeURIComponent(renderDocumentSvg(drawing, resolver))
      );
    } catch {
      return null;
    }
  }, [refused, edits, document, project]);
  return (
    <div>
      <h4>{name}</h4>
      {src ? (
        <ZoomablePreview src={src} alt={`${document.name}, ${name} preview`} />
      ) : (
        !refused && <p>Could not preview</p>
      )}
      <p>
        {refused
          ? "Refused"
          : `${edits.length} edit${edits.length === 1 ? "" : "s"}`}
      </p>
      {diagnostics.length > 0 && (
        <ul>
          {diagnostics.map((d, i) => (
            <li key={i}>{d.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function EngineComparisonDialog({
  comparison,
  onChoose,
}: {
  comparison: Comparison;
  onChoose(choice: EngineChoice): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const dialogDrag = useDialogDrag(ref);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal?.();
    return () => {
      if (dialog.open) dialog.close?.();
    };
  }, []);
  const { project, documentIds } = comparison.request;
  return (
    <dialog
      className="editor-action-dialog engine-comparison-dialog"
      ref={ref}
      aria-labelledby="engine-comparison-title"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        onChoose(null);
      }}
    >
      <header
        className="editor-action-dialog-header dialog-header-with-close"
        {...dialogDrag.handleProps}
      >
        <h2 id="engine-comparison-title">Compare Auto Layout results</h2>
        <DialogCloseButton onClick={() => onChoose(null)} />
      </header>
      <div className="editor-action-dialog-body">
        {documentIds.map((id) => {
          const document = project.documents.find((d) => d.id === id);
          return (
            <section key={id}>
              <h3>{document?.name ?? id}</h3>
              <div className="engine-comparison-pair">
                {(["existing", "netlist2schematic"] as const).map((engine) => {
                  const name =
                    engine === "existing" ? "Algorithm A" : "Algorithm B";
                  const row = comparison[engine].find(
                    (r) => r.documentId === id,
                  );
                  return document && row ? (
                    <CellPreview
                      key={engine}
                      name={name}
                      project={project}
                      document={document}
                      row={row}
                    />
                  ) : (
                    <div key={engine}>
                      <h4>{name}</h4>
                      <p>Could not preview</p>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      <footer className="editor-action-dialog-actions">
        <button type="button" onClick={() => onChoose("existing")}>
          Keep Algorithm A
        </button>
        <button type="button" onClick={() => onChoose("netlist2schematic")}>
          Keep Algorithm B
        </button>
      </footer>
    </dialog>
  );
}
