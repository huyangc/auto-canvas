import { useState, useCallback } from "react";
import { appUrl } from "../../lib/app-url";
import { fetchAnalyticsOverview } from "./analytics-client";
import { Resource } from "./analytics-resource";
import { OverviewPanel } from "./analytics-overview";
import { FeaturesPanel } from "./analytics-features";
import { UsersPanel } from "./analytics-users";
import "./analytics-dashboard.css";

interface Props {
  mode: "accounts" | "notebook";
  currentUserId: string;
  username: string;
  isAdmin: boolean;
  canManageCanvasAdmins?: boolean;
  editorHref?: string;
  onSignOut?: () => void;
}

function BackToEditorLink({ href }: { href: string }) {
  return (
    <a className="analytics-btn analytics-btn-back" href={href}>
      <svg
        className="analytics-btn-icon"
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10 3.5 5.5 8 10 12.5" />
      </svg>
      <span>Back to Editor</span>
    </a>
  );
}

export default function AnalyticsDashboard(props: Props) {
  const editorHref = props.editorHref ?? appUrl("");
  if (!props.isAdmin)
    return (
      <main className="analytics analytics-denied-page">
        <div className="analytics-denied-card">
          <h1>Administrator access required</h1>
          <p>
            You need administrator permissions to view Auto Canvas user
            analytics.
          </p>
          <BackToEditorLink href={editorHref} />
        </div>
      </main>
    );
  return <Dashboard {...props} />;
}

function Dashboard({
  mode,
  currentUserId,
  username,
  canManageCanvasAdmins = false,
  editorHref,
  onSignOut,
}: Props) {
  const [tab, setTab] = useState("Overview"),
    [days, setDays] = useState(30),
    [revision, setRevision] = useState(0);
  const [secret, setSecret] = useState<{
    name: string;
    password: string;
  } | null>(null);
  const [copyStatus, setCopyStatus] = useState<{
    kind: "status" | "alert";
    text: string;
  } | null>(null);
  const refresh = () => setRevision((n) => n + 1);
  const load = useCallback(() => fetchAnalyticsOverview(days), [days]);
  const accounts = mode === "accounts";
  async function copyPassword(password: string) {
    try {
      await navigator.clipboard.writeText(password);
      setCopyStatus({ kind: "status", text: "Password copied" });
    } catch {
      setCopyStatus({
        kind: "alert",
        text: "Copy unavailable. Select and copy the temporary password.",
      });
    }
  }
  return (
    <main className="analytics">
      <div className="analytics-page">
        <header className="analytics-header">
          <div className="analytics-header-title">
            <div className="analytics-header-kicker">
              <span className="analytics-badge analytics-mode-badge">
                {accounts ? "Accounts" : "Notebook"}
              </span>
              <small>UTC daily cutoff · {username}</small>
            </div>
            <h1>User Analytics</h1>
          </div>
          <div className="analytics-tools analytics-header-tools">
            <label className="analytics-inline-field">
              <span>Time range</span>
              <select
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                {[7, 30, 90].map((n) => (
                  <option key={n} value={n}>
                    {n}d
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="analytics-btn" onClick={refresh}>
              <svg
                className="analytics-btn-icon"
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
                <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7" />
                <path d="M13.5 2.5v2.8h-2.8" />
              </svg>
              <span>Refresh</span>
            </button>
            <BackToEditorLink href={editorHref ?? appUrl("")} />
            {accounts && onSignOut && (
              <button
                type="button"
                className="analytics-btn analytics-btn-subtle"
                onClick={onSignOut}
              >
                Sign out
              </button>
            )}
          </div>
        </header>
        <nav className="analytics-tabs" aria-label="Analytics views">
          {["Overview", "Features", "Users"].map((t) => (
            <button
              key={t}
              type="button"
              className="analytics-tab-btn"
              aria-pressed={t === tab}
              onClick={() => setTab(t)}
            >
              {t}
            </button>
          ))}
        </nav>
        {secret && (
          <div className="analytics-secret-banner" role="status">
            <div className="analytics-secret-body">
              <span>
                Temporary password for <strong>{secret.name}</strong>
              </span>
              <code>{secret.password}</code>
            </div>
            <div className="analytics-secret-actions">
              <button
                type="button"
                className="analytics-btn analytics-btn-sm analytics-btn-primary"
                onClick={() => void copyPassword(secret.password)}
              >
                Copy
              </button>
              <button
                type="button"
                className="analytics-btn analytics-btn-sm"
                onClick={() => {
                  setSecret(null);
                  setCopyStatus(null);
                }}
              >
                Dismiss
              </button>
            </div>
            {copyStatus && <p role={copyStatus.kind}>{copyStatus.text}</p>}
          </div>
        )}
        <div hidden={tab !== "Overview"}>
          <Resource load={load} revision={revision}>
            {(overview) =>
              tab === "Overview" && (
                <OverviewPanel
                  overview={overview}
                  accounts={accounts}
                  days={days}
                  revision={revision}
                />
              )
            }
          </Resource>
        </div>
        {tab === "Features" && (
          <FeaturesPanel days={days} revision={revision} />
        )}
        {tab === "Users" && (
          <UsersPanel
            accounts={accounts}
            canManageCanvasAdmins={!accounts && canManageCanvasAdmins}
            currentUserId={currentUserId}
            days={days}
            revision={revision}
            refresh={refresh}
            onTemporaryPassword={(next) => {
              setSecret(next);
              setCopyStatus(null);
            }}
          />
        )}
      </div>
    </main>
  );
}
