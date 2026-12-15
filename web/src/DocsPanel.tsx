import { useEffect, useState, type SyntheticEvent } from "react";
import { api, type Campaign, type DocumentSummary, type SyncResult } from "./api.ts";
import { AutoSyncSetting } from "./AutoSyncSetting.tsx";
import { activePausedHelp } from "./docStatus.ts";
import { Modal, ModalHeader } from "./Modal.tsx";

// Active docs are auto-synced; paused ones are skipped by auto-sync (docStatus.ts).
const STATE_LABELS: Record<DocumentSummary["state"], string> = {
  active: "Active",
  paused: "Paused",
  removed: "Removed",
  unavailable: "Unavailable",
};

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never";
}

/** What a sync of one doc did, in a sentence. */
function describe(title: string | null, sync: SyncResult): string {
  if (sync.error) return `"${title}": ${sync.error}`;
  if (sync.status === "skipped") return `"${title}" is active again, with no edits since auto-sync was paused.`;
  return `"${title}" is active again: ${sync.chunksAdded} paragraphs added, ${sync.chunksRemoved} removed, ${sync.entitiesCreated} new entries.`;
}

/** The docs that feed a campaign: add, pause or resume auto-sync, and remove (SPEC.md 6.1). */
export function DocsPanel(props: {
  campaign: Campaign;
  onClose: () => void;
  onChanged: () => void;
  /** After the auto-sync setting changes, with the campaign as saved. */
  onCampaignUpdated: (campaign: Campaign) => void;
}) {
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [removing, setRemoving] = useState<DocumentSummary | null>(null);
  const [deleteUntouched, setDeleteUntouched] = useState(false);

  const load = () => api.listDocuments(props.campaign.id).then(setDocs).catch((err: Error) => setError(err.message));
  useEffect(() => {
    load();
  }, [props.campaign.id]);

  async function run(label: string, action: () => Promise<string | void>) {
    setBusy(label);
    setError(null);
    setMessage(null);
    try {
      const result = await action();
      if (result) setMessage(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      // Even a failed action may have changed something (a resumed doc whose sync then failed).
      await load();
      props.onChanged();
      setBusy(null);
    }
  }

  function add(event: SyntheticEvent) {
    event.preventDefault();
    run("Adding the doc and reading it. A long doc can take a few minutes…", async () => {
      const { document, sync } = await api.addDocument(props.campaign.id, url);
      setUrl("");
      return sync.error
        ? `Added "${document.title}", but: ${sync.error}`
        : `Added "${document.title}": ${sync.chunksAdded} paragraphs, ${sync.entitiesCreated} new entries.`;
    });
  }

  const visible = (docs ?? []).filter((d) => d.state !== "removed");
  const removed = (docs ?? []).filter((d) => d.state === "removed");

  return (
    <Modal label={`Docs in ${props.campaign.name}`} onClose={props.onClose}>
        <ModalHeader title={`Docs in ${props.campaign.name}`} />

        {error && (
          <p className="banner banner--error" role="alert">
            {error}
          </p>
        )}
        {busy && <p className="banner">{busy}</p>}
        {message && !busy && <p className="banner banner--ok">{message}</p>}

        {docs && visible.length === 0 && <p className="empty">No docs yet. Paste a Google Docs link below.</p>}
        <ul className="doc-list">
          {visible.map((doc) => (
            <li key={doc.id} className="doc">
              <div className="doc__main">
                <a href={`https://docs.google.com/document/d/${doc.google_file_id}/edit`} target="_blank" rel="noreferrer">
                  {doc.title ?? "Untitled doc"}
                </a>
                <span
                  className={`badge${doc.state === "unavailable" ? " badge--warn" : doc.state === "active" ? " badge--ok" : ""}`}
                  title={doc.state === "unavailable" ? "Active, but the app can't read it right now." : activePausedHelp((docs ?? []).filter((d) => d.state !== "removed"))}
                >
                  {STATE_LABELS[doc.state]}
                </span>
              </div>
              <div className="doc__meta">
                {doc.live_chunks} paragraphs · last synced {when(doc.last_synced_at)} · last update received{" "}
                {when(doc.last_updated_at)}
                {doc.pending_extraction > 0 && ` · ${doc.pending_extraction} waiting to be read`}
              </div>
              {doc.last_error && <div className="doc__error">{doc.last_error}</div>}
              <div className="doc__actions">
                {doc.state === "paused" ? (
                  <button
                    className="secondary"
                    disabled={!!busy}
                    title="Make this doc active again. It syncs right away to catch up on edits made while it was paused."
                    onClick={() =>
                      run("Resuming auto-sync and syncing. If the doc changed a lot, reading it can take a few minutes…", async () => {
                        const { document, sync } = await api.resumeDocument(doc.id);
                        return describe(document.title, sync);
                      })
                    }
                  >
                    Resume auto-sync
                  </button>
                ) : (
                  <button
                    className="secondary"
                    disabled={!!busy}
                    title="Pause this doc: auto-sync skips it until resumed, though Sync all docs still syncs it."
                    onClick={() => run("Pausing auto-sync…", () => api.pauseDocument(doc.id).then(() => {}))}
                  >
                    Pause auto-sync
                  </button>
                )}
                <button className="secondary" disabled={!!busy} onClick={() => { setRemoving(doc); setDeleteUntouched(false); }}>
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>

        {removing && (
          <div className="confirm">
            <p>
              Remove <strong>{removing.title ?? "this doc"}</strong> from {props.campaign.name}? Entries only it mentions become
              orphaned. Anything you've described, grouped, linked or added images to is kept.
            </p>
            <label>
              <input type="checkbox" checked={deleteUntouched} onChange={(e) => setDeleteUntouched(e.target.checked)} /> Also
              delete its entries that I never touched
            </label>
            <div className="detail-actions">
              <button
                disabled={!!busy}
                onClick={() => {
                  const doc = removing;
                  setRemoving(null);
                  run("Removing…", async () => {
                    const r = await api.removeDocument(doc.id, deleteUntouched);
                    return `Removed "${doc.title}": ${r.chunksRemoved} paragraphs, ${r.entitiesDeleted} entries deleted.`;
                  });
                }}
              >
                Remove doc
              </button>
              <button className="secondary" onClick={() => setRemoving(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <form className="new-campaign" onSubmit={add}>
          <input
            aria-label="Google Docs link"
            placeholder="Paste a Google Docs link"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            required
          />
          <button type="submit" disabled={!!busy || !url.trim()}>
            Add doc
          </button>
        </form>

        {removed.length > 0 && (
          <p className="doc__meta">
            Removed earlier: {removed.map((d) => d.title ?? "Untitled doc").join(", ")}. Paste a doc's link again to bring it back.
          </p>
        )}

        <AutoSyncSetting
          campaignId={props.campaign.id}
          minutes={props.campaign.auto_sync_minutes}
          onUpdated={props.onCampaignUpdated}
        />
    </Modal>
  );
}
