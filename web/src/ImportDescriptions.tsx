import { useState } from "react";
import { api, type ImportReport } from "./api.ts";
import { Modal, ModalHeader, useModalClose } from "./Modal.tsx";

/** Reads a descriptions CSV, previews the changes, and applies them on confirmation. */
export function ImportDescriptions(props: { campaignId: number; onClose: () => void; onImported: () => void }) {
  return (
    <Modal label="Import descriptions" onClose={props.onClose}>
      <ModalHeader title="Import descriptions" />
      <ImportBody {...props} />
    </Modal>
  );
}

function ImportBody(props: { campaignId: number; onImported: () => void }) {
  const close = useModalClose();
  const [fileName, setFileName] = useState<string | null>(null);
  const [csv, setCsv] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportReport | null>(null);
  const [done, setDone] = useState<ImportReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(file: File | undefined) {
    setPreview(null);
    setDone(null);
    setError(null);
    if (!file) return;
    setFileName(file.name);
    setBusy(true);
    try {
      const text = await file.text();
      setCsv(text);
      setPreview(await api.importDescriptions(props.campaignId, text, false));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!csv) return;
    setBusy(true);
    setError(null);
    try {
      setDone(await api.importDescriptions(props.campaignId, csv, true));
      props.onImported();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const report = done ?? preview;

  return (
    <>
      <p className="hint">
        Choose a CSV made with <strong>Export CSV</strong> and edited in a spreadsheet or text editor. Only the{" "}
        <code>description</code> column is read, matched by <code>id</code>. You'll see what would change before anything is saved.
      </p>
      {error && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}
      {!done && (
        <label className="file-choice">
          <input type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => choose(e.target.files?.[0])} />
          {fileName ?? "No file chosen"}
        </label>
      )}

      {report && (
        <div className="import-report">
          {done ? (
            <p className="banner banner--ok">
              Saved {done.updated.length} description{done.updated.length === 1 ? "" : "s"}.
            </p>
          ) : (
            <p>
              <strong>{report.updated.length}</strong> to update · {report.unchanged} unchanged · {report.skipped.length} skipped
              {report.problems.length ? ` · ${report.problems.length} problem${report.problems.length === 1 ? "" : "s"}` : ""}
            </p>
          )}
          {!report.checkedForEdits && (
            <p className="hint">
              This file has no <code>last_edited</code> column, so edits made in the app since it was exported can't be detected.
            </p>
          )}

          {report.updated.length > 0 && (
            <details open={!done && report.updated.length <= 10}>
              <summary>{done ? "Updated" : "Will update"} ({report.updated.length})</summary>
              <ul className="import-list">
                {report.updated.map((u) => (
                  <li key={u.id}>
                    <strong>{u.name}</strong>
                    {u.before && <div className="import-before">Before: {u.before}</div>}
                    <div>{u.after ? `After: ${u.after}` : "After: (empty)"}</div>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {report.skipped.length > 0 && (
            <details open>
              <summary>Skipped ({report.skipped.length})</summary>
              <ul className="import-list">
                {report.skipped.map((s) => (
                  <li key={s.id}>
                    <strong>{s.name}</strong>: {s.reason} Export again to get its current text.
                  </li>
                ))}
              </ul>
            </details>
          )}
          {report.problems.length > 0 && (
            <details open>
              <summary>Problems ({report.problems.length})</summary>
              <ul className="import-list">
                {report.problems.map((p) => (
                  <li key={p.line}>
                    Line {p.line}: {p.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      <div className="detail-actions">
        {!done && (
          <button disabled={busy || !preview || preview.updated.length === 0} onClick={apply}>
            {busy && preview ? "Saving…" : `Save ${preview?.updated.length ?? 0} description${preview?.updated.length === 1 ? "" : "s"}`}
          </button>
        )}
        <button className="secondary" onClick={close}>
          {done ? "Done" : "Cancel"}
        </button>
      </div>
    </>
  );
}
