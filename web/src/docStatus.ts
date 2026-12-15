// Active and paused docs. Every doc a campaign has a link to is tracked. An
// active doc is auto-synced (stored state active, or unavailable while access
// is lost); a paused doc is skipped by auto-sync (stored state paused).

/** How often an open app auto-syncs the active docs, unless the campaign's settings say otherwise. */
export const DEFAULT_AUTO_SYNC_MINUTES = 5;

interface DocLike {
  state: string;
  last_synced_at: string | null;
}

export const isActive = (doc: DocLike) => doc.state === "active" || doc.state === "unavailable";
export const isPaused = (doc: DocLike) => doc.state === "paused";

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

/** The campaign's docs at a glance: how many are active and paused, and when each set was last all in sync. */
export function docStatus(docs: DocLike[]) {
  const tracked = docs.filter((d) => d.state !== "removed");
  const active = tracked.filter(isActive);
  const paused = tracked.filter(isPaused);
  return {
    tracked: tracked.length,
    active: active.length,
    paused: paused.length,
    /** When every doc, active and paused, was last in sync; null if some doc never synced. */
    allSynced: oldest(tracked.map((d) => d.last_synced_at)),
    /** The same for the active docs alone; only differs from allSynced when some docs are paused. */
    activeSynced: oldest(active.map((d) => d.last_synced_at)),
    /** "3 docs, all active", "2 active, 1 paused", "All 2 docs paused"… */
    countText:
      tracked.length === 0
        ? "No docs yet"
        : paused.length === 0
          ? tracked.length === 1 ? "1 doc, active" : `${tracked.length} docs, all active`
          : active.length === 0
            ? tracked.length === 1 ? "1 doc, paused" : `All ${tracked.length} docs paused`
            : `${active.length} active, ${paused.length} paused`,
  };
}

/**
 * What active and paused mean, for tooltips, given how many of each there are.
 * Sync now only has its ▾ menu (Sync all docs) while some docs are active and
 * others paused, so that line only appears then.
 */
export function activePausedHelp(docs: DocLike[]): string {
  const { active, paused } = docStatus(docs);
  const lines: string[] = [];
  if (active > 0) lines.push("Active docs auto-sync while the app is open.");
  if (active > 0 && paused > 0) lines.push("Paused docs sync only from Sync now ▾ → Sync all docs.");
  if (active === 0 && paused > 0) lines.push("Sync now syncs them once, and they stay paused.");
  return lines.join("\n");
}
