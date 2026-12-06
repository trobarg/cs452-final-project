import { useEffect, useState, type FormEvent } from "react";
import { api, type Campaign, type GoogleStatus } from "./api.ts";

const TABS = [
  { id: "portrait", label: "Portraits" },
  { id: "creature", label: "Creatures" },
  { id: "scene", label: "Scenes" },
  { id: "battlemap", label: "Battlemaps" },
  { id: "item", label: "Items" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function App() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignId, setCampaignId] = useState<number | null>(null);
  const [tab, setTab] = useState<TabId>("portrait");
  const [apiStatus, setApiStatus] = useState<"checking" | "ok" | "down">("checking");
  const [error, setError] = useState<string | null>(null);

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

  const campaign = campaigns.find((c) => c.id === campaignId) ?? null;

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
        <span className={`api-status api-status--${apiStatus}`}>
          {apiStatus === "ok" ? "Connected" : apiStatus === "down" ? "API not reachable" : "Connecting…"}
        </span>
        {apiStatus === "ok" && <GoogleConnection onError={setError} />}
      </header>

      {error && (
        <p className="banner banner--error" role="alert">
          {error}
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
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <main className="workspace">
            <section className="entity-list" aria-label="Entities">
              <p className="empty">No {TABS.find((t) => t.id === tab)?.label.toLowerCase()} yet. Add a doc to {campaign.name} and sync it to get started.</p>
            </section>
            <section className="entity-detail" aria-label="Details">
              <p className="empty">Select an entry to see its details.</p>
            </section>
          </main>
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
    const refresh = () => api.googleStatus().then(setStatus).catch(() => setStatus(null));
    refresh();
    // Sign-in finishes in another tab; re-check when the user comes back.
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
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

  async function submit(event: FormEvent) {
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
