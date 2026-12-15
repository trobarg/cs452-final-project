import { useCallback, useEffect, useRef, useState, type CSSProperties, type SyntheticEvent } from "react";
import { api, type BatchStatus, type Campaign, type Category, type DocumentSummary, type GoogleStatus, type SyncResult, type TabCounts } from "./api.ts";
import { CampaignSettings } from "./CampaignSettings.tsx";
import { DocsPanel } from "./DocsPanel.tsx";
import { DEFAULT_AUTO_SYNC_MINUTES, activePausedHelp, docStatus, isActive, latest, plural, shortWhen } from "./docStatus.ts";
import { EntityDetail } from "./EntityDetail.tsx";
import { EntityList, type Selection } from "./EntityList.tsx";
import { GroupDetail } from "./GroupDetail.tsx";
import { DocIcon, GearIcon, PlusIcon } from "./icons.tsx";
import { shortcutBlocked } from "./keys.ts";
import { Modal, ModalHeader } from "./Modal.tsx";
import { Overview } from "./Overview.tsx";
import { SplitPanes } from "./Splitter.tsx";
import { SyncButton } from "./SyncButton.tsx";
import { BatchSearchDialog } from "./BatchSearchDialog.tsx";
import { MultiDetail } from "./MultiDetail.tsx";
import { Toast } from "./Toast.tsx";

const TABS: { id: Category; label: string }[] = [
  { id: "portrait", label: "Portraits" },
  { id: "creature", label: "Creatures" },
  { id: "scene", label: "Scenes" },
  { id: "battlemap", label: "Battlemaps" },
  { id: "item", label: "Items" },
];


/** What the last check for edits found. */
function describeSync(results: SyncResult[]): string {
  const added = results.reduce((n, r) => n + r.chunksAdded, 0);
  const removed = results.reduce((n, r) => n + r.chunksRemoved, 0);
  const entities = results.reduce((n, r) => n + r.entitiesCreated, 0);
  if (added + removed + entities === 0) return "no new edits";
  return `${added} paragraphs added, ${removed} removed, ${entities} new entries`;
}


export function App() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignId, setCampaignId] = useState<number | null>(null);
  const [tab, setTab] = useState<Category>("portrait");
  // Each tab remembers what was last open on it, so switching tabs brings it back.
  const [selections, setSelections] = useState<Partial<Record<Category, Selection | null>>>({});
  // The overview replaces the detail pane until something is opened; the title brings it back.
  const [showOverview, setShowOverview] = useState(true);
  const selected = showOverview ? null : (selections[tab] ?? null);
  // Several entries picked together in the list (EntityList); the detail pane
  // then summarizes them (MultiDetail). Opening anything else ends it.
  const [multi, setMulti] = useState<number[]>([]);
  const changeMulti = (entityIds: number[]) => {
    setMulti(entityIds);
    if (entityIds.length > 1) setShowOverview(false);
  };

  /** Sets what's open on a tab (the current one by default) and shows it. */
  const select = useCallback(
    (selection: Selection | null, category?: Category) => {
      const target = category ?? tab;
      setSelections((current) => ({ ...current, [target]: selection }));
      setMulti([]);
      if (selection) setShowOverview(false);
    },
    [tab],
  );

  // The batch image search running or last finished, wherever it was started
  // (a tab's list, the overview, a selection). Starting one asks first.
  const [batch, setBatch] = useState<BatchStatus | null>(null);
  const [batchRequest, setBatchRequest] = useState<{ entityIds: number[]; what: string } | null>(null);
  const findImages = (entityIds: number[], what: string) => setBatchRequest({ entityIds, what });
  const [creatingCampaign, setCreatingCampaign] = useState(false);
  const [tabCounts, setTabCounts] = useState<TabCounts | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [apiStatus, setApiStatus] = useState<"checking" | "ok" | "down">("checking");
  const [error, setError] = useState<string | null>(null);
  /** What the last undo or redo did, shown as a toast (the id restarts it for a repeat). */
  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null);
  const showNotice = (text: string) => setNotice((n) => ({ id: (n?.id ?? 0) + 1, text }));
  const undoing = useRef(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  // What the latest check for edits found, and any problem it hit.
  const [lastCheck, setLastCheck] = useState<{ found: string; problem: string | null } | null>(null);
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const syncingRef = useRef(false);
  // When the latest campaign sync (automatic or manual) finished. The next
  // auto-sync is counted from here, so a manual sync restarts the wait.
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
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
  // missing Google sign-in; the Sync now button does. Only a manual sync
  // can include paused docs.
  const sync = useCallback(
    async (quiet: boolean, includePaused = false) => {
      if (campaignId === null || syncingRef.current) return;
      syncingRef.current = true;
      setSyncing(true);
      try {
        const results = await api.syncCampaign(campaignId, includePaused);
        setLastCheck({ found: describeSync(results), problem: results.find((r) => r.error)?.error ?? null });
        refresh();
      } catch (err) {
        if (!quiet) setError((err as Error).message);
      } finally {
        syncingRef.current = false;
        setSyncing(false);
        setLastSyncAt(Date.now());
      }
    },
    [campaignId, refresh],
  );

  useEffect(() => {
    if (campaignId === null) return;
    // A different campaign starts fresh, on its overview.
    setSelections({});
    setMulti([]);
    setBatch(null);
    setShowOverview(true);
    setLastCheck(null);
    setLastSyncAt(null);
    setDocs(null);
  }, [campaignId]);

  // The campaign's docs, for the sync status and to know whether there's anything to sync.
  useEffect(() => {
    if (campaignId === null) return;
    let cancelled = false;
    api
      .listDocuments(campaignId)
      .then((list) => !cancelled && setDocs(list))
      .catch(() => !cancelled && setDocs(null));
    return () => {
      cancelled = true;
    };
  }, [campaignId, refreshKey]);

  const activeDocs = (docs ?? []).filter(isActive);
  const hasActive = activeDocs.length > 0;

  // How often this campaign auto-syncs (campaign settings), and when the next one is due.
  const autoSyncMinutes = campaigns.find((c) => c.id === campaignId)?.auto_sync_minutes ?? DEFAULT_AUTO_SYNC_MINUTES;
  const autoSyncMs = autoSyncMinutes * 60 * 1000;
  const nextAutoSync = lastSyncAt !== null ? lastSyncAt + autoSyncMs : null;

  // Sync once when a campaign opens, then again each interval after the
  // latest sync finished (so a manual sync restarts the wait), but only while some doc is active.
  useEffect(() => {
    if (campaignId === null || !hasActive) return;
    if (nextAutoSync === null) {
      // Nothing synced yet since the campaign opened (or the page reloaded).
      // When this finishes, lastSyncAt is set and the next one gets scheduled.
      sync(true);
      return;
    }
    const timer = window.setTimeout(() => sync(true), Math.max(0, nextAutoSync - Date.now()));
    // Browsers delay timers in background tabs and while the computer sleeps,
    // so also sync on coming back to the tab if one is overdue.
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() >= nextAutoSync) sync(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [campaignId, hasActive, sync, nextAutoSync]);

  // The toolbar's notes: active and paused counts, when every doc was last in sync,
  // when the active ones were (only when that differs), and any problem.
  const liveDocs = (docs ?? []).filter((d) => d.state !== "removed");
  const status = docStatus(liveDocs);
  const lastUpdated = latest(liveDocs.map((d) => d.last_updated_at));
  // Tooltips are a few short lines rather than one long sentence, and each
  // note only explains itself.
  const autoSyncLine = hasActive
    ? `Auto-sync: every ${plural(autoSyncMinutes, "minute")}` +
      (nextAutoSync ? `, next at ${shortWhen(new Date(nextAutoSync).toISOString())}` : "") +
      " (change it in Docs)"
    : "Auto-sync is off: all docs currently paused.";
  const checkLines = [
    lastCheck ? `Last check found ${lastCheck.found}.` : null,
    `Last update received: ${lastUpdated ? shortWhen(lastUpdated) : "never"}.`,
  ].filter(Boolean);
  const notes: { text: string; title: string }[] = [];
  if (docs !== null) {
    notes.push({
      text: status.countText,
      title: status.tracked === 0 ? "Add a doc in Docs to start syncing." : (hasActive ? [activePausedHelp(liveDocs), autoSyncLine] : [autoSyncLine, activePausedHelp(liveDocs)]).join("\n"),
    });
    if (status.tracked > 0) {
      notes.push({
        text: status.allSynced
          ? `All docs in sync as of ${shortWhen(status.allSynced)}`
          : liveDocs.some((d) => d.last_synced_at)
            ? "Not every doc synced yet"
            : "Not synced yet",
        title: [status.allSynced ? `Every doc, active and paused, was in sync as of ${shortWhen(status.allSynced)}.` : "Some doc hasn't synced successfully yet.", ...checkLines].join("\n"),
      });
    }
    if (status.active > 0 && status.paused > 0) {
      notes.push({
        text: status.activeSynced ? `Active docs in sync as of ${shortWhen(status.activeSynced)}` : "Active docs not all synced yet",
        title: status.activeSynced ? `Every active doc was in sync as of ${shortWhen(status.activeSynced)}.` : "Some active doc hasn't synced successfully yet.",
      });
    }
  }
  const problem = lastCheck?.problem ?? liveDocs.find((d) => d.last_error)?.last_error ?? null;

  const campaign = campaigns.find((c) => c.id === campaignId) ?? null;
  const tabLabel = TABS.find((t) => t.id === tab)!.label;

  /** Shows a tab with whatever was last open on it, as clicking the tab does. */
  const showTab = (category: Category) => {
    setTab(category);
    setMulti([]);
    setShowOverview(false);
  };

  // While a batch search runs, check on it every couple of seconds, and
  // refresh everything when it finishes so new results show up.
  useEffect(() => {
    if (!batch?.running) return;
    const timer = window.setInterval(() => {
      api
        .batchStatus(batch.id)
        .then((next) => {
          setBatch(next);
          if (!next.running) refresh();
        })
        .catch(() => setBatch(null));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [batch?.id, batch?.running, refresh]);

  // Left and Right switch between the tabs, wrapping around at either end.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || campaignId === null || shortcutBlocked(e)) return;
      e.preventDefault();
      const index = TABS.findIndex((t) => t.id === tab);
      showTab(TABS[(index + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length]!.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [campaignId, tab]);

  // Cmd+Z undoes the campaign's latest edit and Cmd+Shift+Z redoes it (Ctrl on
  // other systems, where Ctrl+Y also redoes). In a text box the keys keep their
  // usual meaning, undoing typing, and they wait while a dialog is open.
  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const isUndo = (e.metaKey || e.ctrlKey) && !e.altKey && key === "z";
      const isRedo = (isUndo && e.shiftKey) || (e.ctrlKey && !e.metaKey && !e.shiftKey && key === "y");
      if ((!isUndo && !isRedo) || campaignId === null) return;
      const target = e.target as HTMLElement | null;
      const typing =
        target?.isContentEditable ||
        target?.tagName === "TEXTAREA" ||
        (target?.tagName === "INPUT" && !["checkbox", "radio", "button", "submit"].includes((target as HTMLInputElement).type));
      if (typing || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      if (undoing.current) return;
      undoing.current = true;
      const redo = isRedo;
      try {
        const result = redo ? await api.redo(campaignId) : await api.undo(campaignId);
        setError(null);
        showNotice(
          result.status === "done"
            ? `${redo ? "Redid" : "Undid"}: ${result.label}`
            : result.status === "nothing"
              ? `Nothing to ${redo ? "redo" : "undo"}.`
              : `Couldn't ${redo ? "redo" : "undo"} "${result.label}": a sync or another change has changed the same entries since, ` +
                `so it was taken off the ${redo ? "redo" : "undo"} list.`,
        );
        if (result.status === "done") {
          refresh();
          // If the open entry or group no longer exists (say, an undone "Add"), go back to the overview.
          if (selected?.kind === "entity") await api.getEntity(selected.id).catch(() => select(null));
          if (selected?.kind === "group") await api.getGroup(selected.id).catch(() => select(null));
        }
      } catch (err) {
        setError((err as Error).message);
      } finally {
        undoing.current = false;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [campaignId, selected, refresh, select]);

  // Opening something switches to its tab, since an entry or group lives in exactly one category.
  const openEntity = (id: number, category: Category) => {
    setTab(category);
    select({ kind: "entity", id }, category);
  };
  const openGroup = (id: number, category: Category) => {
    setTab(category);
    select({ kind: "group", id }, category);
  };
  const addCampaign = (c: Campaign) => {
    setCampaigns((list) => [...list, c].sort((a, b) => a.name.localeCompare(b.name)));
    setCampaignId(c.id);
    setCreatingCampaign(false);
    setError(null);
  };

  /** A campaign's settings were saved (in campaign settings, or the Docs dialog's auto-sync). */
  const campaignUpdated = (updated: Campaign) =>
    setCampaigns((list) =>
      list
        .map((c) =>
          c.id === updated.id
            ? { ...c, name: updated.name, export_folder: updated.export_folder, auto_sync_minutes: updated.auto_sync_minutes }
            : c,
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
    );

  return (
    <div className="app">
      <header className="toolbar">
        <h1>
          {/* The title goes back to the campaign overview. */}
          <button
            className="title-button"
            title="Campaign overview"
            onClick={() => {
              setMulti([]);
              setShowOverview(true);
            }}
          >
            Campaign Image Finder
          </button>
        </h1>
        {campaigns.length > 0 && (
          <div className="campaign-picker">
            <label htmlFor="campaign-select">Campaign</label>
            {/* The menu and its gear form one control, so the settings read as this campaign's. */}
            <span
              className="campaign-picker__control"
              style={
                {
                  // Enough for the open campaign's name (capped at 16 characters), plus the menu's arrow and padding.
                  "--campaign-menu-min": `calc(${Math.min(campaign?.name.length ?? 8, 16)}ch + 3rem)`,
                } as CSSProperties
              }
            >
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
            <button
              className="secondary with-icon toolbar-button"
              title="This campaign's Google Docs: add, pause or remove them, and set how often they auto-sync"
              onClick={() => setDocsOpen(true)}
            >
              <DocIcon /> Docs
            </button>
            <SyncButton
              syncing={syncing}
              active={status.active}
              paused={status.paused}
              onSync={(includePaused) => sync(false, includePaused)}
            />
            <button className="secondary with-icon toolbar-button" title="Add an entry or a group by hand" onClick={() => setAdding(true)}>
              <PlusIcon /> Add entry
            </button>
            {/* The notes sit side by side, separated by dots, and stack when the toolbar
                runs short of room; only then are they cut short (styles.css). */}
            <span className="sync-notes">
              <span className="sync-notes__list">
                {notes.map((note, i) => (
                  <span key={i} className="sync-notes__item">
                    <span className="sync-note" title={note.title}>
                      {note.text}
                    </span>
                  </span>
                ))}
                {problem && (
                  <span className="sync-notes__item">
                    <span className="sync-note sync-note--warn" title={`${problem} See Docs for details.`}>
                      {problem}
                    </span>
                  </span>
                )}
              </span>
            </span>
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
      {notice && <Toast key={notice.id} message={notice.text} onDone={() => setNotice(null)} />}

      {campaign ? (
        <>
          <nav className="tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                className={tab === t.id ? "tab tab--active" : "tab"}
                // Bring back whatever was last open on that tab.
                onClick={() => showTab(t.id)}
              >
                {t.label}
                {tabCounts && (
                  <span className="tab__count" title={`${tabCounts[t.id].total} in this tab (not counting dismissed or orphaned)`}>
                    {tabCounts[t.id].total}
                  </span>
                )}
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
          <SplitPanes
            left={
            <EntityList
              campaignId={campaign.id}
              category={tab}
              categoryLabel={tabLabel}
              selected={selected}
              refreshKey={refreshKey}
              search={search}
              query={query}
              onSearchChange={setSearch}
              onSelect={(id) => select({ kind: "entity", id })}
              onSelectGroup={(id) => select({ kind: "group", id })}
              multi={multi}
              onMultiChange={changeMulti}
              onShowOverview={() => {
                setMulti([]);
                setShowOverview(true);
              }}
              batch={batch}
              onDismissBatch={() => setBatch(null)}
              onFindImages={findImages}
              onError={setError}
              onChanged={refresh}
            />
            }
            right={
            /* The overview is the default: shown from the title, and on any tab with nothing open yet. */
            multi.length > 1 ? (
              <MultiDetail
                campaignId={campaign.id}
                entityIds={multi}
                refreshKey={refreshKey}
                batchRunning={batch?.running ?? false}
                onChanged={refresh}
                onOpen={(id) => select({ kind: "entity", id })}
                onClear={() => setMulti([])}
                onFindImages={findImages}
              />
            ) : selected === null ? (
              <Overview
                campaignId={campaign.id}
                campaignName={campaign.name}
                refreshKey={refreshKey}
                onOpenEntity={openEntity}
                onOpenTab={(category) => {
                  setTab(category);
                  setShowOverview(false);
                }}
                onOpenDocs={() => setDocsOpen(true)}
                onChanged={refresh}
                batch={batch}
                onFindImages={findImages}
              />
            ) : selected.kind === "group" ? (
              <GroupDetail
                groupId={selected.id}
                refreshKey={refreshKey}
                onChanged={refresh}
                onSelectEntity={openEntity}
                onSelectGroup={openGroup}
                onDeleted={() => {
                  select(null);
                  refresh();
                }}
              />
            ) : (
              <EntityDetail
                entityId={selected.id}
                refreshKey={refreshKey}
                onChanged={refresh}
                onSelect={openEntity}
                onSelectGroup={openGroup}
                onDeleted={() => select(null)}
              />
            )
            }
          />
          {batchRequest && (
            <BatchSearchDialog
              campaignId={campaign.id}
              entityIds={batchRequest.entityIds}
              what={batchRequest.what}
              onStarted={setBatch}
              onClose={() => setBatchRequest(null)}
            />
          )}
          {docsOpen && (
            <DocsPanel campaign={campaign} onClose={() => setDocsOpen(false)} onChanged={refresh} onCampaignUpdated={campaignUpdated} />
          )}
          {settingsOpen && (
            <CampaignSettings
              campaignId={campaign.id}
              onClose={() => {
                setSettingsOpen(false);
                refresh();
              }}
              onUpdated={campaignUpdated}
              onDeleted={(deletedId) => {
                setSettingsOpen(false);
                const rest = campaigns.filter((c) => c.id !== deletedId);
                setCampaigns(rest);
                setCampaignId(rest[0]?.id ?? null);
                setSelections({});
                setShowOverview(true);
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
