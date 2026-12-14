import { useEffect, useState } from "react";
import { api, type Campaign, type CampaignSettings as Settings, type ExportResult } from "./api.ts";
import { AutoSyncSetting } from "./AutoSyncSetting.tsx";
import { Modal, ModalHeader } from "./Modal.tsx";

/** Rename a campaign, set how often it auto-syncs, choose where images are exported for Foundry, export them, or delete it. */
export function CampaignSettings(props: {
  campaignId: number;
  onClose: () => void;
  /** After any setting changes, with the campaign as saved. */
  onUpdated: (campaign: Campaign) => void;
  onDeleted: (campaignId: number) => void;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [exported, setExported] = useState<ExportResult | null>(null);
  const [confirmDelete, setConfirmDelete] = useState("");

  const show = (s: Settings) => {
    setSettings(s);
    setName(s.name);
    setFolder(s.export_folder ?? "");
  };

  useEffect(() => {
    api.campaignSettings(props.campaignId).then(show).catch((err: Error) => setError(err.message));
  }, [props.campaignId]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!settings) {
    return null;
  }

  const nameChanged = name.trim() !== settings.name && name.trim() !== "";
  const folderChanged = folder.trim() !== (settings.export_folder ?? "");

  return (
    <Modal label={`Settings for ${settings.name}`} onClose={props.onClose}>
        <ModalHeader title={`Settings for ${settings.name}`} />
        {error && (
          <p className="banner banner--error" role="alert">
            {error}
          </p>
        )}
        {message && <p className="banner banner--ok">{message}</p>}

        <h3>Name</h3>
        <div className="move-new">
          <input aria-label="Campaign name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          <button
            disabled={busy || !nameChanged}
            onClick={() =>
              run(async () => {
                const updated = await api.updateCampaign(props.campaignId, { name });
                show(updated);
                props.onUpdated(updated);
                setMessage("Renamed.");
              })
            }
          >
            Rename
          </button>
        </div>

        <AutoSyncSetting
          campaignId={props.campaignId}
          minutes={settings.auto_sync_minutes}
          onUpdated={(updated) => {
            show(updated);
            props.onUpdated(updated);
          }}
        />

        <h3>Export to Foundry</h3>
        <p className="hint">
          Kept images are copied into <code>campaign-images/{"<campaign>"}/{"<category>"}/</code> inside this folder. Point it at
          Foundry's <strong>Data</strong> folder and they show up in Foundry's file picker. For a hosted Foundry, export anywhere
          and upload the <code>campaign-images</code> folder.
        </p>
        <div className="move-new">
          <input
            aria-label="Export folder"
            placeholder="Full path, e.g. /Users/you/Library/Application Support/FoundryVTT/Data"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
          <button
            disabled={busy || !folderChanged}
            onClick={() =>
              run(async () => {
                const updated = await api.updateCampaign(props.campaignId, { exportFolder: folder.trim() || null });
                show(updated);
                props.onUpdated(updated);
                setMessage(folder.trim() ? "Export folder saved." : "Export folder cleared.");
              })
            }
          >
            Save folder
          </button>
        </div>
        {settings.suggestedFolder && settings.suggestedFolder !== folder && (
          <p className="hint">
            Found Foundry's data folder on this computer:{" "}
            <button className="link-button" onClick={() => setFolder(settings.suggestedFolder!)}>
              use {settings.suggestedFolder}
            </button>
          </p>
        )}
        <div className="detail-actions">
          <button
            className="secondary"
            disabled={busy || !settings.export_folder || folderChanged}
            title={folderChanged ? "Save the folder first" : undefined}
            onClick={() =>
              run(async () => {
                const result = await api.exportCampaign(props.campaignId);
                setExported(result);
              })
            }
          >
            Export all kept images
          </button>
        </div>
        {exported && (
          <p className={exported.failed.length ? "banner banner--error" : "banner banner--ok"}>
            {exported.copied} copied, {exported.unchanged} already up to date
            {exported.failed.length ? `, ${exported.failed.length} failed (${exported.failed[0]!.error})` : ""}. Folder: {exported.folder}
          </p>
        )}

        <h3>Delete campaign</h3>
        <p className="hint">
          Deletes everything in <strong>{settings.name}</strong> from this app: its docs, entries, groups, links, searches and kept
          images. Your Google Docs and any images already exported to Foundry are not touched. This can't be undone.
        </p>
        <div className="move-new">
          <input
            aria-label="Type the campaign name to confirm"
            placeholder={`Type "${settings.name}" to confirm`}
            value={confirmDelete}
            onChange={(e) => setConfirmDelete(e.target.value)}
          />
          <button
            className="secondary danger"
            disabled={busy || confirmDelete.trim() !== settings.name}
            onClick={() =>
              run(async () => {
                await api.deleteCampaign(props.campaignId);
                props.onDeleted(props.campaignId);
              })
            }
          >
            Delete campaign
          </button>
        </div>
    </Modal>
  );
}
