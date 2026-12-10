// Hot and cold docs, in the UI's words. Every doc a campaign has a link to is
// tracked. A hot doc is auto-synced (stored state active, or unavailable while
// access is lost); a cold doc has auto-sync paused (stored state paused).

/** How often an open app auto-syncs the hot docs, unless the campaign's settings say otherwise. */
export const DEFAULT_AUTO_SYNC_MINUTES = 5;

interface DocLike {
  state: string;
  last_synced_at: string | null;
}

export const isHot = (doc: DocLike) => doc.state === "active" || doc.state === "unavailable";
export const isCold = (doc: DocLike) => doc.state === "paused";

/** A time, with the date only when it isn't today. */
export function shortWhen(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The oldest time, or null if any is missing: a set of docs is only as in sync as its least recently synced one. */
export const oldest = (values: (string | null)[]) => (values.includes(null) ? null : ([...(values as string[])].sort()[0] ?? null));

export const latest = (values: (string | null)[]) => values.filter((v): v is string => v !== null).sort().at(-1) ?? null;

/** The campaign's docs at a glance: how many are hot and cold, and when each set was last all in sync. */
export function docStatus(docs: DocLike[]) {
  const tracked = docs.filter((d) => d.state !== "removed");
  const hot = tracked.filter(isHot);
  const cold = tracked.filter(isCold);
  return {
    tracked: tracked.length,
    hot: hot.length,
    cold: cold.length,
    /** When every doc, hot and cold, was last in sync; null if some doc never synced. */
    allSynced: oldest(tracked.map((d) => d.last_synced_at)),
    /** The same for the hot docs alone; only differs from allSynced when some docs are cold. */
    hotSynced: oldest(hot.map((d) => d.last_synced_at)),
    /** "3 docs, all hot", "2 hot, 1 cold", "All 2 docs cold"… */
    countText:
      tracked.length === 0
        ? "No docs yet"
        : cold.length === 0
          ? tracked.length === 1 ? "1 doc, hot" : `${tracked.length} docs, all hot`
          : hot.length === 0
            ? tracked.length === 1 ? "1 doc, cold" : `All ${tracked.length} docs cold`
            : `${hot.length} hot, ${cold.length} cold`,
  };
}

/** What hot and cold mean, for tooltips. */
export const HOT_COLD_HELP =
  "Hot docs are auto-synced while the app is open. Cold docs have auto-sync paused; " +
  "they only sync through Sync now ▾ → Sync all docs, or when auto-sync is resumed in Docs.";
