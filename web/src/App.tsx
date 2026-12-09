import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { api, type Campaign, type Category, type GoogleStatus, type SyncResult, type TabCounts } from "./api.ts";
import { CampaignSettings } from "./CampaignSettings.tsx";
import { DocsPanel } from "./DocsPanel.tsx";
import { EntityDetail } from "./EntityDetail.tsx";
import { EntityList, type Selection } from "./EntityList.tsx";
import { GroupDetail } from "./GroupDetail.tsx";
import { DocIcon, GearIcon, SyncIcon } from "./icons.tsx";
import { Modal, ModalHeader } from "./Modal.tsx";
import { Overview } from "./Overview.tsx";

const TABS: { id: Category; label: string }[] = [
  { id: "portrait", label: "Portraits" },
  { id: "creature", label: "Creatures" },
  { id: "scene", label: "Scenes" },
  { id: "battlemap", label: "Battlemaps" },
  { id: "item", label: "Items" },
];

/** How often an open app checks the docs for changes. */
const AUTO_SYNC_MS = 5 * 60 * 1000;

function describeSync(results: SyncResult[]): string {
  if (results.length === 0) return "No docs to sync";
  const problem = results.find((r) => r.error);
  if (problem) return problem.error!;
  const added = results.reduce((n, r) => n + r.chunksAdded, 0);
  const removed = results.reduce((n, r) => n + r.chunksRemoved, 0);
  const entities = results.reduce((n, r) => n + r.entitiesCreated, 0);
  if (added + removed + entities === 0) return "Up to date";
  return `${added} paragraphs added, ${removed} removed, ${entities} new entries`;
}

export function App() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignId, setCampaignId] = useState<number | null>(null);
  const [tab, setTab] = useState<Category>("portrait");
  // The detail pane shows one entry or one group of versions.
  const [selected, setSelected] = useState<Selection | null>(null);
  const [creatingCampaign, setCreatingCampaign] = useState(false);
  const [tabCounts, setTabCounts] = useState<TabCounts | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [apiStatus, setApiStatus] = useState<"checking" | "ok" | "down">("checking");
  const [error, setError] = useState<string | null>(null);
  const [docsOpen, setDocsOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const syncingRef = useRef(false);
  // `search` is what's typed; `query` follows it after a pause, and is what gets sent to the server.
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    api
      .health()
      .then(() => setApiStatus("ok"))
      .catch(() => setApiStatus("down"));
    api
      .listCampaigns()
      .then((list) => {
        setCampaigns(list);
        setCampaignId((current) => current ?? list[0]?.id ?? null);
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    if (campaignId === null) return;
    api.tabCounts(campaignId, query).then(setTabCounts).catch(() => setTabCounts(null));
  }, [campaignId, refreshKey, query]);

  // `quiet` syncs (on open and on the timer) don't report problems like a
  // missing Google sign-in; the Sync now button does.
  const sync = useCallback(
    async (quiet: boolean) => {
      if (campaignId === null || syncingRef.current) return;
      syncingRef.current = true;
      setSyncing(true);
      try {
        const results = await api.syncCampaign(campaignId);
        setSyncNote(`${describeSync(results)} · ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
        refresh();
      } catch (err) {
        if (!quiet) setError((err as Error).message);
      } finally {
        syncingRef.current = false;
        setSyncing(false);
      }
    },
    [campaignId, refresh],
  );

  useEffect(() => {
    if (campaignId === null) return;
    setSelected(null);
    setSyncNote(null);
    sync(true);
    const timer = window.setInterval(() => sync(true), AUTO_SYNC_MS);
    return () => window.clearInterval(timer);
  }, [campaignId, sync]);

  const campaign = campaigns.find((c) => c.id === campaignId) ?? null;
  const tabLabel = TABS.find((t) => t.id === tab)!.label;

  // Opening something switches to its tab, since an entry or group lives in exactly one category.
  const openEntity = (id: number, category: Category) => {
    setTab(category);
    setSelected({ kind: "entity", id });
  };
  const openGroup = (id: number, category: Category) => {
    setTab(category);
    setSelected({ kind: "group", id });
  };
  const addCampaign = (c: Campaign) => {
    setCampaigns((list) => [...list, c].sort((a, b) => a.name.localeCompare(b.name)));
    setCampaignId(c.id);
    setCreatingCampaign(false);
    setError(null);
  };

  return (
    <div className="app">
      <header className="toolbar">
        <h1>
          {/* The title goes back to the campaign overview. */}
          <button className="title-button" title="Campaign overview" onClick={() => setSelected(null)}>
            Campaign Image Finder
          </button>
        </h1>
        {campaigns.length > 0 && (
          <div className="campaign-picker">
            <label htmlFor="campaign-select">Campaign</label>
            {/* The menu and its gear form one control, so the settings read as this campaign's. */}
            <span className="campaign-picker__control">
              <select
                id="campaign-select"
                value={campaignId ?? ""}
                onChange={(e) => {
                  if (e.target.value === "new") setCreatingCampaign(true);
                  else setCampaignId(Number(e.target.value));
                }}
              >
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option disabled>──────────</option>
                <option value="new">New campaign…</option>
              </select>
              {campaign && (
                <button
                  className="secondary icon-button"
                  aria-label={`Settings for ${campaign.name}`}
                  title={`Settings for ${campaign.name}`}
                  onClick={() => setSettingsOpen(true)}
                >
                  <GearIcon />
                </button>
              )}
            </span>
          </div>
        )}
        {campaign && (
          <>
            <button className="secondary with-icon" onClick={() => setDocsOpen(true)}>
              <DocIcon /> Docs
            </button>
            <button className="secondary with-icon" disabled={syncing} onClick={() => sync(false)}>
              <SyncIcon spinning={syncing} /> {syncing ? "Syncing…" : "Sync now"}
            </button>
            <button className="secondary" onClick={() => setAdding(true)}>
              + Add entry
            </button>
            {syncNote && <span className="sync-note">{syncNote}</span>}
          </>
        )}
        <span className={`api-status api-status--${apiStatus}`}>
          {apiStatus === "ok" ? "" : apiStatus === "down" ? "API not reachable" : "Connecting…"}
        </span>
        {apiStatus === "ok" && <GoogleConnection onError={setError} />}
      </header>

      {error && (
        <p className="banner banner--error" role="alert">
          {error}{" "}
          <button className="link-button" onClick={() => setError(null)}>
            Dismiss
          </button>
        </p>
      )}

      {campaign ? (
        <>
          <nav className="tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                className={tab === t.id ? "tab tab--active" : "tab"}
                onClick={() => {
                  setTab(t.id);
                  setSelected(null);
                }}
              >
                {t.label}
                {tabCounts && <span className="tab__count">{tabCounts[t.id].total}</span>}
                {/* While searching, the tab shows its number of matches instead of its "new" count. */}
                {tabCounts && tabCounts[t.id].matches !== undefined ? (
                  <span className={tabCounts[t.id].matches ? "badge badge--match" : "badge"} title="Entries matching the search">
                    {tabCounts[t.id].matches} found
                  </span>
                ) : (
                  tabCounts &&
                  tabCounts[t.id].unreviewed > 0 && (
                    <span className="badge badge--new" title="Not reviewed yet">
                      {tabCounts[t.id].unreviewed} new
                    </span>
                  )
                )}
              </button>
            ))}
          </nav>
          <main className="workspace">
            <EntityList
              campaignId={campaign.id}
              category={tab}
              categoryLabel={tabLabel}
              selected={selected}
              refreshKey={refreshKey}
              search={search}
              query={query}
              onSearchChange={setSearch}
              onSelect={(id) => setSelected({ kind: "entity", id })}
              onSelectGroup={(id) => setSelected({ kind: "group", id })}
              onError={setError}
            />
            {selected === null ? (
              <Overview
                campaignId={campaign.id}
                campaignName={campaign.name}
                refreshKey={refreshKey}
                onOpenEntity={openEntity}
                onOpenTab={(category) => setTab(category)}
                onOpenDocs={() => setDocsOpen(true)}
                onChanged={refresh}
              />
            ) : selected.kind === "group" ? (
              <GroupDetail
                key={`group-${selected.id}`}
                groupId={selected.id}
                refreshKey={refreshKey}
                onChanged={refresh}
                onSelectEntity={openEntity}
                onSelectGroup={openGroup}
                onDeleted={() => {
                  setSelected(null);
                  refresh();
                }}
              />
            ) : (
              <EntityDetail
                key={`entity-${selected.id}`}
                entityId={selected.id}
                refreshKey={refreshKey}
                onChanged={refresh}
                onSelect={openEntity}
                onSelectGroup={openGroup}
                onDeleted={() => setSelected(null)}
              />
            )}
          </main>
          {docsOpen && (
            <DocsPanel campaignId={campaign.id} campaignName={campaign.name} onClose={() => setDocsOpen(false)} onChanged={refresh} />
          )}
          {settingsOpen && (
            <CampaignSettings
              campaignId={campaign.id}
              onClose={() => {
                setSettingsOpen(false);
                refresh();
              }}
              onRenamed={(renamed) =>
                setCampaigns((list) =>
                  list.map((c) => (c.id === renamed.id ? { ...c, name: renamed.name } : c)).sort((a, b) => a.name.localeCompare(b.name)),
                )
              }
              onDeleted={(deletedId) => {
                setSettingsOpen(false);
                const rest = campaigns.filter((c) => c.id !== deletedId);
                setCampaigns(rest);
                setCampaignId(rest[0]?.id ?? null);
                setSelected(null);
              }}
            />
          )}
          {adding && (
            <AddEntry
              campaignId={campaign.id}
              defaultCategory={tab}
              onClose={() => setAdding(false)}
              onCreated={(kind, id, category) => {
                setAdding(false);
                if (kind === "group") openGroup(id, category);
                else openEntity(id, category);
                refresh();
              }}
            />
          )}
        </>
      ) : (
        <NewCampaign onCreated={addCampaign} onError={setError} />
      )}
      {creatingCampaign && (
        <Modal label="New campaign" onClose={() => setCreatingCampaign(false)}>
          <ModalHeader title="New campaign" />
          <NewCampaign compact onCreated={addCampaign} onError={setError} />
        </Modal>
      )}
    </div>
  );
}

/** A small dialog for adding an entry the docs don't mention, or an empty group of versions. */
function AddEntry(props: {
  campaignId: number;
  defaultCategory: Category;
  onClose: () => void;
  onCreated: (kind: "entity" | "group", id: number, category: Category) => void;
}) {
  const [kind, setKind] = useState<"entity" | "group">("entity");
  const [name, setName] = useState("");
  const [category, setCategory] = useState<Category>(props.defaultCategory);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: SyntheticEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const created =
        kind === "group"
          ? await api.createGroup(props.campaignId, name, category)
          : await api.createEntity(props.campaignId, name, category);
      props.onCreated(kind, created.id, created.category);
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }

  return (
    <Modal label="Add an entry or group" onClose={props.onClose}>
        <ModalHeader title="Add" />
        <div className="view-switch" role="tablist" aria-label="What to add">
          <button role="tab" aria-selected={kind === "entity"} className={kind === "entity" ? "chip chip--active" : "chip"} onClick={() => setKind("entity")}>
            An entry
          </button>
          <button role="tab" aria-selected={kind === "group"} className={kind === "group" ? "chip chip--active" : "chip"} onClick={() => setKind("group")}>
            A group of versions
          </button>
        </div>
        <p className="hint">
          {kind === "entity"
            ? "For something that needs an image but isn't in the docs. Sync never changes or removes it."
            : "An empty group to collect different versions of one thing (ages, forms, seasons). Add entries to it afterwards."}
        </p>
        {error && (
          <p className="banner banner--error" role="alert">
            {error}
          </p>
        )}
        <form className="new-campaign" onSubmit={submit}>
          <input aria-label="Name" placeholder="Name" value={name} maxLength={200} autoFocus required onChange={(e) => setName(e.target.value)} />
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
            {TABS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
          <button type="submit" disabled={saving || !name.trim()}>
            Add
          </button>
        </form>
    </Modal>
  );
}

/** Shows which Google account is connected, with connect/disconnect buttons. */
function GoogleConnection(props: { onError: (message: string) => void }) {
  const [status, setStatus] = useState<GoogleStatus | null>(null);

  useEffect(() => {
    const load = () => api.googleStatus().then(setStatus).catch(() => setStatus(null));
    load();
    // Sign-in finishes in another tab; re-check when the user comes back.
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);

  async function connect() {
    // Open the tab synchronously, inside the click, so the browser doesn't block it as a pop-up.
    const tab = window.open("about:blank", "_blank");
    try {
      const { url } = await api.googleConnect();
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch (err) {
      tab?.close();
      props.onError((err as Error).message);
    }
  }

  async function disconnect() {
    setStatus(await api.googleDisconnect());
  }

  if (!status) return null;
  if (!status.configured) {
    return <span className="google-status">Google: not set up (see README)</span>;
  }
  if (!status.connected) {
    return (
      <button className="google-connect" onClick={connect}>
        Connect Google
      </button>
    );
  }
  return (
    <span className="google-status">
      Google: {status.account ?? "connected"}{" "}
      <button className="link-button" onClick={disconnect}>
        Disconnect
      </button>
    </span>
  );
}

/** The campaign name form. `compact` is the version shown inside the "New campaign" dialog. */
function NewCampaign(props: { compact?: boolean; onCreated: (campaign: Campaign) => void; onError: (message: string) => void }) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: SyntheticEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      props.onCreated(await api.createCampaign(name));
      setName("");
    } catch (err) {
      props.onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const form = (
    <form onSubmit={submit} className="new-campaign">
      <input
        aria-label="Campaign name"
        placeholder="e.g. Myridia"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={200}
        autoFocus={props.compact}
        required
      />
      <button type="submit" disabled={saving || !name.trim()}>
        {saving ? "Creating…" : "Create campaign"}
      </button>
    </form>
  );
  const blurb = <p className="hint">A campaign holds its own docs, entries and images, separate from your other campaigns.</p>;

  if (props.compact) {
    return (
      <>
        {blurb}
        {form}
      </>
    );
  }
  return (
    <main className="welcome">
      <h2>Create your first campaign</h2>
      {blurb}
      {form}
    </main>
  );
}
