import { useState } from "react";
import { api, type BatchStatus } from "./api.ts";
import { Modal, ModalHeader, useModalClose } from "./Modal.tsx";

/**
 * Confirms a batch image search: what each search is based on, and roughly
 * what it costs. By default an entry's unsaved draft is used when it has one,
 * and the doc's appearance notes are not (an entry with only those is skipped).
 */
export function BatchSearchDialog(props: {
  campaignId: number;
  entityIds: number[];
  /** What's being searched, e.g. "12 portraits without images". */
  what: string;
  onStarted: (status: BatchStatus) => void;
  onClose: () => void;
}) {
  return (
    <Modal label="Find images" onClose={props.onClose}>
      <ModalHeader title="Find images" />
      <BatchSearchBody {...props} />
    </Modal>
  );
}

function BatchSearchBody(props: { campaignId: number; entityIds: number[]; what: string; onStarted: (status: BatchStatus) => void }) {
  const close = useModalClose();
  const [useDrafts, setUseDrafts] = useState(true);
  const [useDocNotes, setUseDocNotes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = props.entityIds.length;

  async function start() {
    setBusy(true);
    setError(null);
    try {
      props.onStarted(await api.startBatchSearch(props.campaignId, props.entityIds, { useDrafts, useDocNotes }));
      close();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <p>Search for images for {props.what}?</p>
      {error && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}
      <p className="hint">Each search starts from the entry's saved description, and from:</p>
      <label className="check-line">
        <input type="checkbox" checked={useDrafts} onChange={(e) => setUseDrafts(e.target.checked)} /> its unsaved draft instead, when
        it has one
      </label>
      <label className="check-line">
        <input type="checkbox" checked={useDocNotes} onChange={(e) => setUseDocNotes(e.target.checked)} /> the notes pulled from the doc,
        when it has no description
      </label>
      <p className="hint">
        Entries with nothing to search from are skipped. This makes up to {n} small Claude calls (roughly a cent each) to write queries,
        and up to {n * 3} Brave searches (about {Math.ceil((n * 3) / 10)}% of the free monthly credit). The searches run one after
        another in the background, and the results wait on each entry for you to review.
      </p>
      <div className="detail-actions">
        <button disabled={busy} onClick={start}>
          {busy ? "Starting…" : `Search for ${n}`}
        </button>
        <button className="secondary" onClick={close}>
          Cancel
        </button>
      </div>
    </>
  );
}
