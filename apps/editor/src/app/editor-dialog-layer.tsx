import { Suspense, useRef, type ComponentProps } from "react";
import { useDialogDrag } from "../components/dialog-drag";

import type { AgentFileCandidateSummary } from "@icm/agent-adapter";
import type { NotebookMcpDialogProps } from "../notebook/notebook-mcp-dialog";

import { ChunkLoadBanner } from "../components/chunk-load-fallback";
import { NewDeployBanner } from "../components/new-deploy-banner";
import {
  RecoveryAvailableBanner,
  RecoveryFailureBanner,
  WorkspaceReopenBanner,
} from "../components/recovery-banners";
import {
  LazyCellManagerDialog,
  LazyCloudProjectsDialog,
  LazyConnectAgentPanel,
  LazyInsertComponentDialog,
  LazyNetlistPreflightDialog,
  LazyNotebookMcpDialog,
  LazyProjectInfoDialog,
  LazyProjectSearchDialog,
  LazyRecentRecoveryDialog,
  LazyReplaceGuardDialog,
} from "./lazy-editor-dialogs";

export interface EditorDialogLayerProps {
  chunkLoadFailure: ComponentProps<typeof ChunkLoadBanner> | null;
  recoveryFailure: ComponentProps<typeof RecoveryFailureBanner> | null;
  recoveryAvailable: ComponentProps<typeof RecoveryAvailableBanner> | null;
  workspaceReopen: ComponentProps<typeof WorkspaceReopenBanner> | null;
  recentRecovery: ComponentProps<typeof LazyRecentRecoveryDialog> | null;
  replaceGuard: ComponentProps<typeof LazyReplaceGuardDialog> | null;
  projectInfo: ComponentProps<typeof LazyProjectInfoDialog> | null;
  cloudProjects: ComponentProps<typeof LazyCloudProjectsDialog> | null;
  search: ComponentProps<typeof LazyProjectSearchDialog> | null;
  insertComponent: ComponentProps<typeof LazyInsertComponentDialog> | null;
  cellManager: ComponentProps<typeof LazyCellManagerDialog> | null;
  netlistPreflight: ComponentProps<typeof LazyNetlistPreflightDialog> | null;
  agentConnection: ComponentProps<typeof LazyConnectAgentPanel> | null;
  notebookMcp?: NotebookMcpDialogProps | null;
  agentFileApproval: {
    candidate: AgentFileCandidateSummary;
    onReject: () => void;
    onApprove: () => void;
  } | null;
}

/** All modal/overlay UI kept outside the persistent editor workspace. */
export function EditorDialogLayer({
  chunkLoadFailure,
  recoveryFailure,
  recoveryAvailable,
  workspaceReopen,
  recentRecovery,
  replaceGuard,
  projectInfo,
  cloudProjects,
  search,
  insertComponent,
  cellManager,
  netlistPreflight,
  agentConnection,
  notebookMcp = null,
  agentFileApproval,
}: EditorDialogLayerProps) {
  const approvalDialogRef = useRef<HTMLElement>(null);
  const approvalDialogDrag = useDialogDrag(approvalDialogRef);
  return (
    <>
      <Suspense fallback={null}>
        {chunkLoadFailure ? <ChunkLoadBanner {...chunkLoadFailure} /> : null}
        <NewDeployBanner />
        {recoveryFailure ? (
          <RecoveryFailureBanner {...recoveryFailure} />
        ) : null}
        {recoveryAvailable ? (
          <RecoveryAvailableBanner {...recoveryAvailable} />
        ) : workspaceReopen ? (
          <WorkspaceReopenBanner {...workspaceReopen} />
        ) : null}
        {recentRecovery ? (
          <LazyRecentRecoveryDialog {...recentRecovery} />
        ) : null}
        {replaceGuard ? <LazyReplaceGuardDialog {...replaceGuard} /> : null}
        {projectInfo ? <LazyProjectInfoDialog {...projectInfo} /> : null}
        {cloudProjects ? <LazyCloudProjectsDialog {...cloudProjects} /> : null}
        {search ? <LazyProjectSearchDialog {...search} /> : null}
        {insertComponent ? (
          <LazyInsertComponentDialog {...insertComponent} />
        ) : null}
        {cellManager ? <LazyCellManagerDialog {...cellManager} /> : null}
        {netlistPreflight ? (
          <LazyNetlistPreflightDialog {...netlistPreflight} />
        ) : null}
        {agentConnection ? (
          <LazyConnectAgentPanel {...agentConnection} />
        ) : null}
        {notebookMcp && LazyNotebookMcpDialog ? (
          <LazyNotebookMcpDialog {...notebookMcp} />
        ) : null}
      </Suspense>
      {agentFileApproval ? (
        <div className="agent-panel" data-testid="agent-file-approval">
          <section
            ref={approvalDialogRef}
            className="agent-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Approve Agent file import"
          >
            <div
              className="agent-panel-header"
              {...approvalDialogDrag.handleProps}
            >
              <h2>Approve Agent file import</h2>
            </div>
            <p>
              The Agent staged a {agentFileApproval.candidate.kind} candidate.
              It has not changed this Project. Replacing it will end the current
              Agent session.
            </p>
            <dl className="agent-file-candidate-summary">
              <div>
                <dt>Project</dt>
                <dd>{agentFileApproval.candidate.projectName}</dd>
              </div>
              <div>
                <dt>Documents</dt>
                <dd>{agentFileApproval.candidate.documentCount}</dd>
              </div>
              <div>
                <dt>Instances</dt>
                <dd>{agentFileApproval.candidate.instanceCount}</dd>
              </div>
            </dl>
            {agentFileApproval.candidate.diagnostics.length > 0 ? (
              <ul className="agent-panel-audit">
                {agentFileApproval.candidate.diagnostics.map(
                  (diagnostic, index) => (
                    <li key={`${diagnostic.severity}-${index}`}>
                      <span>{diagnostic.severity}</span>
                      <span>{diagnostic.message}</span>
                    </li>
                  ),
                )}
              </ul>
            ) : null}
            <div className="agent-panel-controls">
              <button
                type="button"
                data-testid="agent-file-reject"
                onClick={agentFileApproval.onReject}
              >
                Reject
              </button>
              <button
                type="button"
                data-testid="agent-file-approve"
                onClick={agentFileApproval.onApprove}
              >
                Replace Project
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
