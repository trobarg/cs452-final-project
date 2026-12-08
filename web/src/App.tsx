import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { api, type Campaign, type Category, type GoogleStatus, type SyncResult, type TabCounts } from "./api.ts";
import { DocsPanel } from "./DocsPanel.tsx";
import { EntityDetail } from "./EntityDetail.tsx";
import { EntityList } from "./EntityList.tsx";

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
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [tabCounts, setTabCounts] = useState<TabCounts | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [apiStatus, setApiStatus] = useState<"checking" | "ok" | "down">("checking");
  const [error, setError] = useState<string | null>(null);
  const [docsOpen, setDocsOpen] = useState(false);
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
    setSelectedId(null);
    setSyncNote(null);
    sync(true);
    const timer = window.setInterval(() => sync(true), AUTO_SYNC_MS);
    return () => window.clearInterval(timer);
  }, [campaignId, sync]);

  const campaign = campaigns.find((c) => c.id === campaignId) ?? null;
  const tabLabel = TABS.find((t) => t.id === tab)!.label;

  return (
    <div className="app">
      <header className="toolbar">
        <h1>Campaign Image Finder</h1>
        {campaigns.length > 0 && (
          <label className="campaign-picker">
            Campaign
            <select value={campaignId ?? ""} onChange={(e) => setCampaignId(Number(e.target.value))}>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {campaign && (
          <>
            <button className="secondary" onClick={() => setDocsOpen(true)}>
              Docs
            </button>
            <button className="secondary" disabled={syncing} onClick={() => sync(false)}>
              {syncing ? "Syncing…" : "Sync now"}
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
                  setSelectedId(null);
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
              selectedId={selectedId}
              refreshKey={refreshKey}
              search={search}
              query={query}
              onSearchChange={setSearch}
              onSelect={setSelectedId}
              onError={setError}
            />
            {selectedId === null ? (
              <section className="entity-detail" aria-label="Details">
                <p className="empty">Select an entry to see where the docs mention it and to describe it.</p>
              </section>
            ) : (
              <EntityDetail
                key={selectedId}
                entityId={selectedId}
                refreshKey={refreshKey}
                onChanged={refresh}
                onSelect={(id, category) => {
                  setTab(category);
                  setSelectedId(id);
                }}
              />
            )}
          </main>
          {docsOpen && (
            <DocsPanel campaignId={campaign.id} campaignName={campaign.name} onClose={() => setDocsOpen(false)} onChanged={refresh} />
          )}
        </>
      ) : (
        <NewCampaign
          onCreated={(c) => {
            setCampaigns((list) => [...list, c].sort((a, b) => a.name.localeCompare(b.name)));
            setCampaignId(c.id);
            setError(null);
          }}
          onError={setError}
        />
      )}
    </div>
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

function NewCampaign(props: { onCreated: (campaign: Campaign) => void; onError: (message: string) => void }) {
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

  return (
    <main className="welcome">
      <h2>Create your first campaign</h2>
      <p>A campaign holds its own docs, entities and images, separate from your other campaigns.</p>
      <form onSubmit={submit} className="new-campaign">
        <input
          aria-label="Campaign name"
          placeholder="e.g. Myridia"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={200}
          required
        />
        <button type="submit" disabled={saving || !name.trim()}>
          {saving ? "Creating…" : "Create campaign"}
        </button>
      </form>
    </main>
  );
}
