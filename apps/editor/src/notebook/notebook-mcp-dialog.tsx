import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { DialogCloseButton } from "../components/dialog-close-button";
import { useDialogDrag } from "../components/dialog-drag";
import { apiUrl, appUrl } from "../lib/app-url";

type CopyKey = "onboarding" | "endpoint" | "command";
type OnboardingCheckState =
  "checking" | "verified" | "mismatch" | "unavailable";

export interface NotebookMcpDialogProps {
  open: boolean;
  onClose: () => void;
  /** Unauthenticated fetch for the public /api/mcp/onboarding probe (bypasses notebook scoped-fetch). */
  publicFetch?: typeof globalThis.fetch;
  /** Optional origin override (primarily for tests); defaults to window.location.origin. */
  origin?: string;
  /** Optional base URL override (primarily for tests); defaults to import.meta.env.BASE_URL. */
  baseUrl?: string;
}

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function parsePublishedMcpEndpoint(markdown: string): string | null {
  const match = /^- MCP endpoint: `([^`\r\n]+)`/mu.exec(markdown);
  return match ? match[1]! : null;
}

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function copyFieldText(
  text: string,
  field: HTMLInputElement | HTMLTextAreaElement | null,
): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to selection + execCommand for plain-HTTP intranet origins.
    }
  }
  if (field) {
    field.focus();
    field.select();
    try {
      if (
        typeof document !== "undefined" &&
        typeof document.execCommand === "function" &&
        document.execCommand("copy")
      ) {
        return true;
      }
    } catch {
      // Leave the field selected so the user can press Ctrl+C / ⌘C.
    }
  }
  return false;
}

/**
 * Notebook-mode modal explaining how to connect Claude Code or any Streamable
 * HTTP MCP client directly to this Canvas instance using a Silicon-Notebook
 * Agent MCP token (`snm_...`).
 */
export function NotebookMcpDialog({
  open,
  onClose,
  publicFetch,
  origin,
  baseUrl,
}: NotebookMcpDialogProps): ReactNode {
  const titleId = useId();
  const [copiedKey, setCopiedKey] = useState<CopyKey | null>(null);
  const [copyFallback, setCopyFallback] = useState(false);
  const [onboardingState, setOnboardingState] =
    useState<OnboardingCheckState>("checking");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const { handleProps: dragHandleProps, release: releaseDrag } =
    useDialogDrag(panelRef);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const onboardingRef = useRef<HTMLInputElement>(null);
  const endpointRef = useRef<HTMLInputElement>(null);
  const commandRef = useRef<HTMLTextAreaElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const backdropPointerDownRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const resolvedOrigin =
    origin ??
    (typeof window === "undefined"
      ? "http://localhost"
      : window.location.origin);
  const onboardingPath = apiUrl("mcp/onboarding", baseUrl);
  const onboardingUrl = new URL(onboardingPath, resolvedOrigin).href;
  const mcpEndpoint = new URL(appUrl("mcp", baseUrl), resolvedOrigin).href;
  const isPlainHttp = mcpEndpoint.startsWith("http://");
  const claudeCommand = `claude mcp add --transport http analog-canvas ${shellSingleQuote(mcpEndpoint)} --header 'Authorization: Bearer \${SILICON_NOTEBOOK_AGENT_TOKEN}'`;

  useEffect(() => {
    if (!open) return;
    setCopiedKey(null);
    setCopyFallback(false);
    setOnboardingState("checking");
    backdropPointerDownRef.current = false;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const active = document.activeElement;
    const previous =
      active instanceof HTMLElement && !dialog.contains(active) ? active : null;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    closeButtonRef.current?.focus({ preventScroll: true });
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown);
      if (dialog.open) {
        if (typeof dialog.close === "function") dialog.close();
        else dialog.removeAttribute("open");
      }
      releaseDrag();
      if (previous?.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open, releaseDrag]);

  useEffect(() => {
    if (!open) return;
    const runFetch =
      publicFetch ?? (typeof fetch === "function" ? fetch : null);
    if (!runFetch) {
      setOnboardingState("unavailable");
      return;
    }
    const controller = new AbortController();
    setOnboardingState("checking");
    void runFetch(onboardingPath, {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    })
      .then(async (response) => {
        const contentType = response.headers.get("content-type")?.toLowerCase();
        if (!response.ok || !contentType?.startsWith("text/markdown")) {
          if (!controller.signal.aborted) setOnboardingState("unavailable");
          return;
        }
        const markdown = await response.text();
        if (controller.signal.aborted) return;
        const publishedEndpoint = parsePublishedMcpEndpoint(markdown);
        if (publishedEndpoint === null) {
          setOnboardingState("unavailable");
          return;
        }
        setOnboardingState(
          publishedEndpoint === mcpEndpoint ? "verified" : "mismatch",
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setOnboardingState("unavailable");
      });
    return () => {
      controller.abort();
    };
  }, [open, onboardingPath, mcpEndpoint, publicFetch]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  if (!open) return null;

  async function handleCopy(
    key: CopyKey,
    text: string,
    field: HTMLInputElement | HTMLTextAreaElement | null,
  ): Promise<void> {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    const ok = await copyFieldText(text, field);
    if (ok) {
      setCopiedKey(key);
      setCopyFallback(false);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
        copyTimerRef.current = null;
      }, 2_000);
    } else {
      setCopiedKey(null);
      setCopyFallback(true);
    }
  }

  function handleDialogKeyDown(
    event: ReactKeyboardEvent<HTMLDialogElement>,
  ): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = [
      ...dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ];
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const current = document.activeElement;
    if (event.shiftKey) {
      if (current === first || !dialog.contains(current)) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      }
    } else if (current === last || !dialog.contains(current)) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="agent-panel notebook-mcp-modal"
      data-testid="notebook-mcp-dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        backdropPointerDownRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        const startedOnBackdrop = backdropPointerDownRef.current;
        backdropPointerDownRef.current = false;
        if (startedOnBackdrop && event.target === event.currentTarget) {
          onClose();
        }
      }}
      onKeyDown={handleDialogKeyDown}
    >
      <section
        ref={panelRef}
        className="agent-dialog agent-connect-dialog notebook-mcp-dialog"
      >
        <div
          className="agent-panel-header dialog-header-with-close"
          {...dragHandleProps}
        >
          <div className="agent-panel-heading">
            <h2 id={titleId}>Agent MCP 接入</h2>
            <p className="agent-panel-status">
              无需打开浏览器即可让 Agent 直接读取与编辑云端电路项目
            </p>
          </div>
          <DialogCloseButton
            ref={closeButtonRef}
            onClick={onClose}
            aria-label="关闭 Agent MCP 接入弹窗"
            data-testid="notebook-mcp-close"
          />
        </div>

        <div className="notebook-mcp-sections">
          <div className="notebook-mcp-section">
            <div className="notebook-mcp-section-head">
              <h3>
                {onboardingState === "verified"
                  ? "1. Agent 接入文档链接（推荐）"
                  : onboardingState === "mismatch"
                    ? "1. Agent 接入文档链接（未就绪）"
                    : "1. Agent 接入文档链接"}
              </h3>
              {onboardingState === "verified" ? (
                <p
                  className="agent-connection-hint"
                  data-testid="notebook-mcp-onboarding-guidance"
                >
                  把该链接与你的 Silicon-Notebook Agent 令牌（
                  <code>snm_…</code>）一并发给 Claude Code 或其他支持 MCP 的
                  Agent，即可按文档自动完成配置。
                </p>
              ) : onboardingState === "checking" ? (
                <p
                  className="agent-connection-hint"
                  data-testid="notebook-mcp-onboarding-checking"
                >
                  正在校验服务端接入文档中的 MCP
                  地址是否与当前浏览器地址一致，校验通过前请勿将该链接连同令牌交给
                  Agent；也可直接使用下方手动配置。
                </p>
              ) : onboardingState === "unavailable" ? (
                <p
                  className="notebook-mcp-origin-warning"
                  role="alert"
                  data-testid="notebook-mcp-origin-unavailable"
                >
                  暂无法自动校验服务端接入文档中的 MCP
                  地址，请先打开文档确认端点与当前浏览器地址一致后再交付令牌，或直接使用下方已按当前浏览器地址生成的手动配置。
                </p>
              ) : (
                <p
                  className="notebook-mcp-origin-warning"
                  role="alert"
                  data-testid="notebook-mcp-origin-warning"
                >
                  当前服务端接入文档中的 MCP
                  地址与浏览器地址不一致（通常因尚未配置{" "}
                  <code>AUTO_CANVAS_PUBLIC_ORIGIN</code> 或{" "}
                  <code>PUBLIC_WEB_BASE_URL</code>
                  ，导致文档指向代理回环地址）。请勿将该链接连同令牌交给
                  Agent；请先在服务端配置对外地址，或直接使用下方已按当前浏览器地址生成的
                  MCP 端点与命令行配置。
                </p>
              )}
            </div>
            <div className="notebook-mcp-field-row">
              <input
                ref={onboardingRef}
                type="text"
                className="notebook-mcp-field"
                data-testid="notebook-mcp-onboarding-url"
                aria-label="Agent 接入文档链接"
                readOnly
                value={onboardingUrl}
                onFocus={(event) => event.currentTarget.select()}
              />
              <button
                type="button"
                className={
                  onboardingState === "verified"
                    ? "notebook-mcp-action notebook-mcp-action-primary"
                    : "notebook-mcp-action"
                }
                data-testid="notebook-mcp-copy-onboarding"
                onClick={() =>
                  void handleCopy(
                    "onboarding",
                    onboardingUrl,
                    onboardingRef.current,
                  )
                }
              >
                <span aria-live="polite">
                  {copiedKey === "onboarding" ? "已复制" : "复制链接"}
                </span>
              </button>
              <a
                className="notebook-mcp-action"
                href={onboardingUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="notebook-mcp-open-onboarding"
              >
                查看文档 ↗
              </a>
            </div>
          </div>

          <div className="notebook-mcp-section">
            <div className="notebook-mcp-section-head">
              <h3>2. MCP 端点与令牌</h3>
              <p className="agent-connection-hint">
                直接复用 Silicon-Notebook 的 Agent MCP 令牌（
                <code>snm_…</code>），无需在画布中单独签发。{" "}
                <a
                  className="notebook-mcp-inline-link"
                  href="/agents"
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="notebook-mcp-agents-link"
                >
                  前往 Agent 接入页获取令牌 ↗
                </a>
              </p>
            </div>
            <div className="notebook-mcp-field-row">
              <input
                ref={endpointRef}
                type="text"
                className="notebook-mcp-field"
                data-testid="notebook-mcp-endpoint-url"
                aria-label="MCP 端点地址"
                readOnly
                value={mcpEndpoint}
                onFocus={(event) => event.currentTarget.select()}
              />
              <button
                type="button"
                className="notebook-mcp-action"
                data-testid="notebook-mcp-copy-endpoint"
                onClick={() =>
                  void handleCopy("endpoint", mcpEndpoint, endpointRef.current)
                }
              >
                <span aria-live="polite">
                  {copiedKey === "endpoint" ? "已复制" : "复制端点"}
                </span>
              </button>
            </div>
          </div>

          <div className="notebook-mcp-section">
            <div className="notebook-mcp-section-head">
              <h3>
                {onboardingState === "verified"
                  ? "3. Claude Code 命令行配置"
                  : "3. Claude Code 命令行配置（当前浏览器地址）"}
              </h3>
              <p className="agent-connection-hint">
                先用隐藏输入写入环境变量（避免令牌进入 shell 历史）：{" "}
                <code>
                  IFS= read -rs SILICON_NOTEBOOK_AGENT_TOKEN &amp;&amp; export
                  SILICON_NOTEBOOK_AGENT_TOKEN
                </code>
                ，在目标项目目录中运行下方命令（如需跨项目生效，可追加{" "}
                <code>-s user</code>
                ），并在包含该环境变量的同一终端（或启动环境）中重启 Claude
                Code；受信任内网 HTTP 与 HTTPS 均直接支持。
              </p>
            </div>
            {isPlainHttp ? (
              <p
                className="notebook-mcp-http-note"
                data-testid="notebook-mcp-http-note"
              >
                提示：当前端点使用明文 HTTP，仅建议在受信任的内网环境中使用
                Bearer 令牌；公网或不可信网络请改用 HTTPS。
              </p>
            ) : null}
            <div className="notebook-mcp-command-row">
              <textarea
                ref={commandRef}
                className="notebook-mcp-command"
                data-testid="notebook-mcp-claude-command"
                aria-label="Claude Code 配置命令"
                readOnly
                rows={2}
                value={claudeCommand}
                onFocus={(event) => event.currentTarget.select()}
              />
              <button
                type="button"
                className={
                  onboardingState === "verified"
                    ? "notebook-mcp-action"
                    : "notebook-mcp-action notebook-mcp-action-primary"
                }
                data-testid="notebook-mcp-copy-command"
                onClick={() =>
                  void handleCopy("command", claudeCommand, commandRef.current)
                }
              >
                <span aria-live="polite">
                  {copiedKey === "command" ? "已复制" : "复制命令"}
                </span>
              </button>
            </div>
          </div>
        </div>

        {copyFallback ? (
          <p
            className="agent-panel-error notebook-mcp-copy-fallback"
            role="alert"
            data-testid="notebook-mcp-copy-fallback"
          >
            浏览器限制了自动复制，已为你选中内容，请按 Ctrl+C 或 ⌘C 复制。
          </p>
        ) : null}
      </section>
    </dialog>
  );
}
