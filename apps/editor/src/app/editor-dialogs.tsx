import type { useCloudProjects } from "./use-cloud-projects";
// The editor's dialogs and banners: recovery, replace guard, Project Info,
// search, insert, Cell Manager, netlist preflight, and the Agent connection
// and file approval.
import type { Dispatch, RefObject, SetStateAction } from "react";
import { claimNow } from "../agent/claim-clock";
import { planProjectCellImport } from "@icm/edit-engine";
import type {
  HierarchyFrame,
  ProjectConnectivityIndex,
  runErcChecks,
  summarizeProjectCells,
} from "@icm/derived";
import type { CircuitProject, SchematicDocument } from "@icm/model";
import type { SimulationSourceLocation } from "@icm/netlist";
import type { createEditorCommandRouter } from "../commands/editor-command";
import type { useDocumentController } from "../document/document-controller";
import type { UseRecoveryCoordinatorResult } from "../document/recovery-coordinator";
import type { useProjectFileLifecycle } from "../document/use-project-file-lifecycle";
import type {
  CellInsertCandidate,
  ExternalSubcircuitInsertCandidate,
} from "../features/component-insert/insert-component-dialog";
import type { useComponentPlacement } from "../features/component-insert/use-component-placement";
import type { createEditorFileCommands } from "../features/editor-shell/editor-file-commands";
import type { useEditorPanels } from "../features/editor-shell/use-editor-panels";
import { loadCloudProjectForCellImport } from "../features/hierarchy/cloud-cell-import";
import type { createEditorNavigationController } from "../features/hierarchy/editor-navigation-controller";
import type { createProjectStructureCommands } from "../features/hierarchy/project-structure-commands";
import type { useNetlistExportPreferences } from "../features/netlist-export/netlist-export-preferences";
import type { EditorServices } from "../services/editor-services";
import type { CloudProjectsScope } from "../features/editor-shell/cloud-projects-dialog";
import { EditorDialogLayer } from "./editor-dialog-layer";
import type { createEditorTransactionCommands } from "./editor-transaction-commands";
import type {
  useAgentProjectResources,
  useEditorAgentConnection,
} from "./use-agent-hosts";
import type { useEditorDerivedModel } from "./use-editor-derived-model";
import type { useProjectTabSessions } from "./use-project-tab-sessions";

type DocumentControllerState = ReturnType<typeof useDocumentController>;
type ProjectFileLifecycle = ReturnType<typeof useProjectFileLifecycle>;
type EditorPanels = ReturnType<typeof useEditorPanels>;
type CloudProjects = ReturnType<typeof useCloudProjects>;
type AgentProjectResources = ReturnType<typeof useAgentProjectResources>;
type AgentConnection = ReturnType<typeof useEditorAgentConnection>;
type TransactionCommands = ReturnType<typeof createEditorTransactionCommands>;
type ProjectStructureCommands = ReturnType<
  typeof createProjectStructureCommands
>;
type EditorDerivedModel = ReturnType<typeof useEditorDerivedModel>;
type ComponentPlacement = ReturnType<typeof useComponentPlacement>;
type NavigationController = ReturnType<typeof createEditorNavigationController>;
type ProjectTabSessions = ReturnType<typeof useProjectTabSessions>;

/** The dialog layer, with each dialog bound to the editor while it is open. */
export function EditorDialogs({
  projectStore,
  exportDelivery,
  publicAgentUiEnabled,
  setStatus,
  searchOpen,
  searchQuery,
  setSearchQuery,
  agentPanelOpen,
  setAgentPanelOpen,
  notebookMcpOpen = false,
  setNotebookMcpOpen,
  notebookPublicFetch,
  closeSearch,
  recoveryFailureDismissed,
  setRecoveryFailureDismissed,
  chunkLoadFailure,
  setChunkLoadFailure,
  recoveryState,
  recoverySessions,
  project,
  document,
  dispatchProjectTransaction,
  projectConnectivityIndex,
  setDocumentStack,
  onCustomizeSymbol,
  cellManagerOpen,
  setCellManagerOpen,
  modelEditorDefinitionId,
  setModelEditorDefinitionId,
  modelEditorLocation,
  setModelEditorLocation,
  netlistPreflightOpen,
  setNetlistPreflightOpen,
  netlistPreferences,
  netlistRootDocumentId,
  projectInfoOpen,
  setProjectInfoOpen,
  cloudProjectsOpen,
  cloudProjectsInitialScope,
  setCloudProjectsOpen,
  cloudProjectsBusy,
  openCloudProjectById,
  openGroupProjectCopy,
  activeNotebookGroupId,
  activeNotebookId,
  activeNotebookName,
  onSelectNotebookGroup,
  renameShelfProject,
  deleteShelfProject,
  reloadCloudProjects,
  cloudProjects,
  agentFileCandidate,
  cloudBinding,
  replaceGuard,
  replaceGuardSaving,
  recoveryDialogOpen,
  startupRecovery,
  setRecoveryDialogOpen,
  isDirtyWork,
  downloadCurrentProjectBackup,
  cancelReplaceGuard,
  confirmReplaceGuard,
  saveAndContinueReplaceGuard,
  dismissStartupRecovery,
  restoreRecoverySession,
  downloadRecoveryBackup,
  deleteRecoverySessionFromDialog,
  startupCloudRestoreAttemptedRef,
  agentSession,
  approveAgentFileCandidate,
  rejectAgentFileCandidate,
  commitStructure,
  createCell,
  renameCell,
  editProjectInfo,
  deleteCell,
  updateCellPortDirection,
  moveCellPort,
  editCellParameter,
  setExternalSubcircuitDefinition,
  removeExternalSubcircuitDefinition,
  searchResults,
  requestElectricalDiagnostics,
  cellInsertCandidates,
  externalSubcircuitInsertCandidates,
  insertDialogExternalCandidates,
  cancelComponentInsertFromHook,
  insertDialogOpen,
  insertInitialSelectionId,
  insertScope,
  recentSymbolIds,
  switchDocument,
  jumpToCaller,
  openCellOccurrence,
  navigateToNetlistDiagnostic,
  selectSearchResult,
  jumpToProjectDiagnostic,
  cellManagerEntries,
  editorCommands,
  drawing,
  exportDesignNetlist,
  userComponentsEnabled,
  onOpenUserComponents,
  workspaceReopen,
  setWorkspaceReopen,
  reopenClosedWindowTabs,
}: {
  projectStore: EditorServices["projectStore"];
  exportDelivery: EditorServices["exportDelivery"];
  publicAgentUiEnabled: boolean;
  setStatus: Dispatch<SetStateAction<string>>;
  searchOpen: EditorPanels["searchOpen"];
  searchQuery: EditorPanels["searchQuery"];
  setSearchQuery: EditorPanels["setSearchQuery"];
  agentPanelOpen: EditorPanels["agentPanelOpen"];
  setAgentPanelOpen: EditorPanels["setAgentPanelOpen"];
  closeSearch: EditorPanels["closeSearch"];
  recoveryFailureDismissed: boolean;
  setRecoveryFailureDismissed: Dispatch<SetStateAction<boolean>>;
  chunkLoadFailure: string | null;
  setChunkLoadFailure: Dispatch<SetStateAction<string | null>>;
  recoveryState: UseRecoveryCoordinatorResult["state"];
  recoverySessions: UseRecoveryCoordinatorResult["sessions"];
  project: CircuitProject;
  document: SchematicDocument;
  dispatchProjectTransaction: DocumentControllerState["dispatchProjectTransaction"];
  projectConnectivityIndex: ProjectConnectivityIndex;
  setDocumentStack: Dispatch<SetStateAction<HierarchyFrame[]>>;
  onCustomizeSymbol: (id: string) => void;
  cellManagerOpen: boolean;
  setCellManagerOpen: Dispatch<SetStateAction<boolean>>;
  modelEditorDefinitionId: string | null;
  setModelEditorDefinitionId: Dispatch<SetStateAction<string | null>>;
  modelEditorLocation: SimulationSourceLocation | undefined;
  setModelEditorLocation: Dispatch<
    SetStateAction<SimulationSourceLocation | undefined>
  >;
  netlistPreflightOpen: boolean;
  setNetlistPreflightOpen: Dispatch<SetStateAction<boolean>>;
  netlistPreferences: ReturnType<typeof useNetlistExportPreferences>;
  netlistRootDocumentId: string | undefined;
  projectInfoOpen: boolean;
  setProjectInfoOpen: Dispatch<SetStateAction<boolean>>;
  notebookMcpOpen?: boolean;
  setNotebookMcpOpen?: Dispatch<SetStateAction<boolean>>;
  notebookPublicFetch?: typeof globalThis.fetch;
  cloudProjectsOpen: boolean;
  cloudProjectsInitialScope?: CloudProjectsScope;
  setCloudProjectsOpen: Dispatch<SetStateAction<boolean>>;
  cloudProjectsBusy: boolean;
  openCloudProjectById: ProjectFileLifecycle["openCloudProjectById"];
  openGroupProjectCopy?: (
    name: string,
    projectText: string,
  ) => boolean | Promise<boolean>;
  activeNotebookGroupId?: string | null;
  activeNotebookId?: string | null;
  activeNotebookName?: string | null;
  onSelectNotebookGroup?: (groupId: string) => void;
  renameShelfProject: ProjectTabSessions["renameShelfProject"];
  deleteShelfProject: ProjectTabSessions["deleteShelfProject"];
  reloadCloudProjects: CloudProjects["reloadCloudProjects"];
  cloudProjects: CloudProjects["cloudProjects"];
  agentFileCandidate: AgentProjectResources["agentFileCandidate"];
  cloudBinding: ProjectFileLifecycle["cloudBinding"];
  replaceGuard: ProjectFileLifecycle["replaceGuard"];
  replaceGuardSaving: ProjectFileLifecycle["replaceGuardSaving"];
  recoveryDialogOpen: ProjectFileLifecycle["recoveryDialogOpen"];
  startupRecovery: ProjectFileLifecycle["startupRecovery"];
  setRecoveryDialogOpen: ProjectFileLifecycle["setRecoveryDialogOpen"];
  isDirtyWork: ProjectFileLifecycle["isDirtyWork"];
  downloadCurrentProjectBackup: ProjectFileLifecycle["downloadCurrentProjectBackup"];
  cancelReplaceGuard: ProjectFileLifecycle["cancelReplaceGuard"];
  confirmReplaceGuard: ProjectFileLifecycle["confirmReplaceGuard"];
  saveAndContinueReplaceGuard: ProjectFileLifecycle["saveAndContinueReplaceGuard"];
  dismissStartupRecovery: ProjectFileLifecycle["dismissStartupRecovery"];
  restoreRecoverySession: ProjectFileLifecycle["restoreRecoverySession"];
  downloadRecoveryBackup: ProjectFileLifecycle["downloadRecoveryBackup"];
  deleteRecoverySessionFromDialog: ProjectFileLifecycle["deleteRecoverySessionFromDialog"];
  startupCloudRestoreAttemptedRef: RefObject<boolean>;
  agentSession: AgentConnection["agentSession"];
  approveAgentFileCandidate: AgentConnection["approveAgentFileCandidate"];
  rejectAgentFileCandidate: AgentConnection["rejectAgentFileCandidate"];
  commitStructure: TransactionCommands["commitStructure"];
  createCell: ProjectStructureCommands["createCell"];
  renameCell: ProjectStructureCommands["renameCell"];
  editProjectInfo: ProjectStructureCommands["editProjectInfo"];
  deleteCell: ProjectStructureCommands["deleteCell"];
  updateCellPortDirection: ProjectStructureCommands["updateCellPortDirection"];
  moveCellPort: ProjectStructureCommands["moveCellPort"];
  editCellParameter: ProjectStructureCommands["editCellParameter"];
  setExternalSubcircuitDefinition: ProjectStructureCommands["setExternalSubcircuitDefinition"];
  removeExternalSubcircuitDefinition: ProjectStructureCommands["removeExternalSubcircuitDefinition"];
  searchResults: EditorDerivedModel["searchResults"];
  requestElectricalDiagnostics: () => ReturnType<typeof runErcChecks>;
  cellInsertCandidates: readonly CellInsertCandidate[];
  externalSubcircuitInsertCandidates: readonly ExternalSubcircuitInsertCandidate[];
  insertDialogExternalCandidates: readonly ExternalSubcircuitInsertCandidate[];
  cancelComponentInsertFromHook: ComponentPlacement["cancelComponentInsert"];
  insertDialogOpen: ComponentPlacement["insertDialogOpen"];
  insertInitialSelectionId: ComponentPlacement["insertInitialSelectionId"];
  insertScope: ComponentPlacement["insertScope"];
  recentSymbolIds: ComponentPlacement["recentSymbolIds"];
  switchDocument: NavigationController["switchDocument"];
  jumpToCaller: NavigationController["jumpToCaller"];
  openCellOccurrence: NavigationController["openCellOccurrence"];
  navigateToNetlistDiagnostic: NavigationController["navigateToNetlistDiagnostic"];
  selectSearchResult: NavigationController["selectSearchResult"];
  jumpToProjectDiagnostic: NavigationController["jumpToProjectDiagnostic"];
  cellManagerEntries: ReturnType<typeof summarizeProjectCells>;
  editorCommands: ReturnType<typeof createEditorCommandRouter>;
  /**
   * Run a placement the way a drawing command runs: in Auto mode it brings
   * up Draw first (the menu's Place Cell does the same).
   */
  drawing: (tool: string, run: () => void) => void;
  exportDesignNetlist: ReturnType<
    typeof createEditorFileCommands
  >["exportDesignNetlist"];
  userComponentsEnabled: boolean;
  onOpenUserComponents: () => void;
  workspaceReopen: ProjectTabSessions["workspaceReopen"];
  setWorkspaceReopen: ProjectTabSessions["setWorkspaceReopen"];
  reopenClosedWindowTabs: ProjectTabSessions["reopenClosedWindowTabs"];
}) {
  return (
    <EditorDialogLayer
      chunkLoadFailure={
        chunkLoadFailure === null
          ? null
          : {
              feature: chunkLoadFailure,
              onDismiss: () => setChunkLoadFailure(null),
            }
      }
      recoveryFailure={
        (recoveryState === "quota-exceeded" ||
          recoveryState === "unavailable" ||
          recoveryState === "failed") &&
        isDirtyWork() &&
        !recoveryFailureDismissed
          ? {
              state: recoveryState,
              onDownload: () => void downloadCurrentProjectBackup(),
              onDismiss: () => setRecoveryFailureDismissed(true),
            }
          : null
      }
      recoveryAvailable={
        startupRecovery?.latest
          ? {
              projectName: startupRecovery.projectName,
              updatedAt: startupRecovery.latest.updatedAt,
              onRestore: () => {
                startupCloudRestoreAttemptedRef.current = true;
                dismissStartupRecovery();
                restoreRecoverySession(startupRecovery.workingCopyId, "latest");
              },
              onDownload: () =>
                downloadRecoveryBackup(startupRecovery.workingCopyId, "latest"),
              onDismiss: dismissStartupRecovery,
            }
          : null
      }
      workspaceReopen={
        workspaceReopen
          ? {
              names: workspaceReopen.summary.names,
              savedAt: workspaceReopen.summary.savedAt,
              onReopen: () => void reopenClosedWindowTabs(),
              onDismiss: () => setWorkspaceReopen(null),
            }
          : null
      }
      recentRecovery={
        recoveryDialogOpen && recoverySessions.length > 0
          ? {
              sessions: recoverySessions,
              onRestore: restoreRecoverySession,
              onDownloadBackup: downloadRecoveryBackup,
              onDeleteSession: deleteRecoverySessionFromDialog,
              onClose: () => setRecoveryDialogOpen(false),
            }
          : null
      }
      replaceGuard={
        replaceGuard !== null
          ? {
              intent: replaceGuard.intent,
              cloudProjectLimit: projectStore?.limit ?? 0,
              exportOnly: projectStore === null,
              saving: replaceGuardSaving,
              // Bound to this confirmation: a callback left from an earlier
              // dialog answers nothing once another one is on screen.
              onCancel: () => cancelReplaceGuard(replaceGuard.id),
              onSaveAndContinue: () =>
                saveAndContinueReplaceGuard(replaceGuard.id),
              onDiscard: () => confirmReplaceGuard(replaceGuard.id),
            }
          : null
      }
      projectInfo={
        projectInfoOpen
          ? {
              name: project.name,
              documentName: document.name,
              onSave: editProjectInfo,
              onClose: () => setProjectInfoOpen(false),
            }
          : null
      }
      cloudProjects={
        cloudProjectsOpen && projectStore !== null
          ? {
              busy: cloudProjectsBusy,
              onOpenProject: (id) => void openCloudProjectById(id, true),
              onRenameProject: renameShelfProject,
              onDeleteProject: deleteShelfProject,
              onProjectsChanged: reloadCloudProjects,
              onClose: () => setCloudProjectsOpen(false),
              ...(openGroupProjectCopy
                ? {
                    currentProject: project,
                    ...(cloudProjectsInitialScope
                      ? { initialScope: cloudProjectsInitialScope }
                      : {}),
                    initialGroupId: activeNotebookGroupId,
                    activeNotebookId,
                    activeNotebookName,
                    onSelectGroup: onSelectNotebookGroup,
                    onOpenGroupProject: openGroupProjectCopy,
                  }
                : {}),
            }
          : null
      }
      search={
        searchOpen
          ? {
              open: searchOpen,
              query: searchQuery,
              results: searchResults,
              onQueryChange: setSearchQuery,
              onSelect: selectSearchResult,
              onClose: closeSearch,
            }
          : null
      }
      insertComponent={
        insertDialogOpen
          ? {
              open: insertDialogOpen,
              styleProfileId: document.presentation.styleProfileId,
              recentSymbolIds,
              cells: cellInsertCandidates,
              externalDefinitions: insertDialogExternalCandidates,
              scope: insertScope,
              initialSelectionId: insertInitialSelectionId,
              ...(userComponentsEnabled
                ? {
                    onOpenUserComponents: () => {
                      cancelComponentInsertFromHook();
                      onOpenUserComponents();
                    },
                  }
                : {}),
              onApply: (request) =>
                drawing("Insert", () =>
                  editorCommands.execute({
                    id: "insert.start",
                    launch: { kind: "quick", request },
                  }),
                ),
              onCancel: cancelComponentInsertFromHook,
            }
          : null
      }
      cellManager={
        cellManagerOpen
          ? {
              open: cellManagerOpen,
              onCustomizeSymbol,
              initialExternalId: modelEditorDefinitionId,
              initialModelLocation: modelEditorLocation,
              cells: cellManagerEntries,
              project,
              hierarchyCalls: projectConnectivityIndex.hierarchy.calls,
              onOpenOccurrence: (documentId, hierarchyPath) => {
                openCellOccurrence(documentId, hierarchyPath);
                setCellManagerOpen(false);
              },
              activeDocumentId: document.id,
              onClose: () => {
                setCellManagerOpen(false);
                setModelEditorDefinitionId(null);
                setModelEditorLocation(undefined);
              },
              onCreate: (name) => {
                createCell(name);
                setCellManagerOpen(false);
              },
              onOpen: (documentId) => {
                setCellManagerOpen(false);
                setDocumentStack([]);
                switchDocument(documentId);
              },
              onRename: renameCell,
              onReorder: (documentIds, topDocumentId) => {
                commitStructure("reorder-cells", [
                  { kind: "reorder_documents", documentIds },
                  { kind: "set_top_document", documentId: topDocumentId },
                ]);
              },
              onDelete: (documentId) => {
                if (deleteCell(documentId)) {
                  setCellManagerOpen(false);
                }
              },
              onJumpToCaller: jumpToCaller,
              onSetPortDirection: (documentId, portId, direction) =>
                updateCellPortDirection(portId, direction, documentId),
              onMovePort: (documentId, portId, delta) =>
                moveCellPort(portId, delta, documentId),
              onEditParameter: (documentId, name, change) =>
                editCellParameter(name, change, documentId),
              externalDefinitions: project.externalSubcircuitDefinitions,
              onSetExternalDefinition: setExternalSubcircuitDefinition,
              onCopyModelText: (text) => exportDelivery.copyText(text),
              onApplyModelSource: (edit) => {
                const result = dispatchProjectTransaction({
                  transactionId: `model-${crypto.randomUUID()}`,
                  projectId: project.id,
                  expectedStructureRevision: project.structureRevision,
                  actor: { kind: "human", id: "human-local" },
                  edits: [edit],
                });
                return {
                  ok: result.ok,
                  definitionId: edit.definitions[0]!.definitionId,
                  message: result.ok
                    ? "Applied shared model definition"
                    : (result.diagnostics[0]?.message ?? result.error.message),
                };
              },
              onSaveModelDraft: (edits, definitionId) => {
                const result = dispatchProjectTransaction({
                  transactionId: `model-draft-${crypto.randomUUID()}`,
                  projectId: project.id,
                  expectedStructureRevision: project.structureRevision,
                  actor: { kind: "human", id: "human-local" },
                  edits,
                });
                return {
                  ok: result.ok,
                  definitionId,
                  message: result.ok
                    ? "Saved draft. Applied model bytes are unchanged."
                    : (result.diagnostics[0]?.message ?? result.error.message),
                };
              },
              onRemoveExternalDefinition: removeExternalSubcircuitDefinition,
              onPlaceExternal: (definitionId) => {
                const candidate = externalSubcircuitInsertCandidates.find(
                  (item) => item.definitionId === definitionId,
                );
                if (!candidate) {
                  setStatus(
                    "The selected external master has no resolved symbol",
                  );
                  return;
                }
                setCellManagerOpen(false);
                setModelEditorDefinitionId(null);
                drawing("Insert", () =>
                  editorCommands.execute({
                    id: "insert.start",
                    launch: {
                      kind: "quick",
                      request: {
                        kind: "external-subcircuit",
                        definitionId,
                        symbolId: candidate.symbol.id,
                        symbolName: candidate.masterName,
                        masterName: candidate.masterName,
                        parameters: {},
                        initialRotation: 0,
                        showReference: !candidate.symbol.hierarchicalBlock,
                        referenceText: null,
                        showValue: true,
                      },
                    },
                  }),
                );
              },
              onPlaceCell: (childDocumentId) => {
                const candidate = cellInsertCandidates.find(
                  (c) => c.childDocumentId === childDocumentId,
                );
                if (!candidate) return;
                setCellManagerOpen(false);
                setModelEditorDefinitionId(null);
                drawing("Place Cell", () =>
                  editorCommands.execute({
                    id: "insert.start",
                    launch: {
                      kind: "quick",
                      request: {
                        kind: "cell",
                        symbolId: candidate.symbol.id,
                        symbolName: candidate.cellName,
                        childDocumentId,
                        cellName: candidate.cellName,
                        parameters: {},
                        initialRotation: 0,
                        showReference: false,
                        referenceText: null,
                        showValue: true,
                      },
                    },
                  }),
                );
              },
              cloudProjects,
              activeCloudProjectId: cloudBinding?.id ?? null,
              onLoadCloudProject: loadCloudProjectForCellImport,
              onImportCloudCell: async (source, sourceDocumentId) => {
                const plan = planProjectCellImport(
                  project,
                  source,
                  sourceDocumentId,
                );
                if (!plan.ok) {
                  return { ok: false, message: plan.message };
                }
                if (plan.status === "already-imported") {
                  setStatus(
                    "Cell is already imported; opened the existing copy",
                  );
                  return {
                    ok: true,
                    message: "Cell already imported",
                    documentId: plan.rootDocumentId,
                  };
                }
                const committed = commitStructure("import-cloud-cell", [
                  ...plan.edits,
                ]);
                if (!committed) {
                  return {
                    ok: false,
                    message: "Cell import was rejected; refresh and try again",
                  };
                }
                setStatus(
                  `Imported ${plan.importedDocumentIds.length} Cell${plan.importedDocumentIds.length === 1 ? "" : "s"} from ${source.name}`,
                );
                return {
                  ok: true,
                  message: "Cell imported",
                  documentId: plan.rootDocumentId,
                };
              },
            }
          : null
      }
      netlistPreflight={
        netlistPreflightOpen
          ? {
              open: netlistPreflightOpen,
              project,
              format: netlistPreferences.format,
              rootDocumentId: netlistRootDocumentId,
              // The dialog only renders while open, so this IS the
              // explicit check the author asked for.
              electricalDiagnostics: requestElectricalDiagnostics(),
              onClose: () => setNetlistPreflightOpen(false),
              onNavigate: navigateToNetlistDiagnostic,
              onNavigateElectrical: jumpToProjectDiagnostic,
              onExport: (namingProfile) =>
                void exportDesignNetlist(
                  netlistPreferences.format,
                  namingProfile,
                ),
            }
          : null
      }
      agentConnection={
        publicAgentUiEnabled && agentSession && agentPanelOpen
          ? {
              open: agentPanelOpen,
              status: agentSession.status,
              pendingOperation: agentSession.pendingOperation,
              claimCode: agentSession.claimCode,
              claimExpiresAt: agentSession.claimExpiresAt,
              scopes: agentSession.scopes,
              expiresAt: agentSession.expiresAt,
              error: agentSession.error,
              backgroundRequests: agentSession.backgroundRequests,
              adapterVersion: agentSession.adapterVersion,
              now: claimNow(),
              onPause: () => void agentSession.pause(),
              onResume: () => void agentSession.resume(),
              onReconnect: agentSession.reconnect,
              onNewConnection: () => void agentSession.newConnection(),
              onRevoke: () => void agentSession.revoke(),
              onClose: () => setAgentPanelOpen(false),
            }
          : null
      }
      notebookMcp={
        notebookMcpOpen && setNotebookMcpOpen
          ? {
              open: notebookMcpOpen,
              onClose: () => setNotebookMcpOpen(false),
              ...(notebookPublicFetch
                ? { publicFetch: notebookPublicFetch }
                : {}),
            }
          : null
      }
      agentFileApproval={
        publicAgentUiEnabled && agentFileCandidate
          ? {
              candidate: agentFileCandidate,
              onReject: rejectAgentFileCandidate,
              onApprove: approveAgentFileCandidate,
            }
          : null
      }
    />
  );
}
