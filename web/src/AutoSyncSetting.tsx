import { useEffect, useState } from "react";
import { api, type CampaignSettings } from "./api.ts";

/**
 * How often the campaign auto-syncs its active docs. The same control appears
 * in the Docs dialog and in campaign settings.
 */
export function AutoSyncSetting(props: {
  campaignId: number;
  minutes: number;
  /** With the campaign as saved. */
  onUpdated: (campaign: CampaignSettings) => void;
}) {
  const [minutes, setMinutes] = useState(String(props.minutes));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Follow a change saved elsewhere (the other dialog).
  useEffect(() => setMinutes(String(props.minutes)), [props.minutes]);

  const value = Number(minutes);
  const valid = Number.isInteger(value) && value >= 1 && value <= 1440;
  const changed = valid && value !== props.minutes;

  async function save() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await api.updateCampaign(props.campaignId, { autoSyncMinutes: value });
      props.onUpdated(updated);
      setMessage(`Auto-sync set to every ${updated.auto_sync_minutes} minute${updated.auto_sync_minutes === 1 ? "" : "s"}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h3>Auto-sync</h3>
      <p className="hint">
        While the app is open, active docs are checked for edits this often, counted from the latest sync, so syncing by hand
        restarts the wait. Paused docs are never auto-synced.
      </p>
      {error && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}
      {message && <p className="banner banner--ok">{message}</p>}
      <div className="move-new">
        <label className="inline-field">
          Every
          <input
            aria-label="Auto-sync every this many minutes"
            type="number"
            min={1}
            max={1440}
            step={1}
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && changed && !busy && save()}
          />
          minutes
        </label>
        <button
          disabled={busy || !changed}
          title={valid ? undefined : "Use a whole number of minutes from 1 to 1440 (a day)."}
          onClick={save}
        >
          Save
        </button>
      </div>
      {!valid && minutes !== "" && <p className="doc__error">Use a whole number of minutes from 1 to 1440 (a day).</p>}
    </>
  );
}
