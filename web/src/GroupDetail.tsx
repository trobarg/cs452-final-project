import { useEffect, useRef, useState } from "react";
import { api, type Category, type GroupDetail as GroupDetailData } from "./api.ts";
import { EntityPicker } from "./EntityPicker.tsx";
import { DRAFT_SAVE_DELAY_MS } from "./EntityDetail.tsx";
import { CheckIcon, GroupIcon, LinkIcon, TrashIcon, XIcon } from "./icons.tsx";

const CATEGORY_LABELS: Record<Category, string> = {
  portrait: "Portrait",
  creature: "Creature",
  scene: "Scene",
  battlemap: "Battlemap",
  item: "Item",
};

/** A group of versions viewed on its own: rename it, change its category, manage versions and group-wide links. */
export function GroupDetail(props: {
  groupId: number;
  refreshKey: number;
  onChanged: () => void;
  onSelectEntity: (entityId: number, category: Category) => void;
  onSelectGroup: (groupId: number, category: Category) => void;
  /** Called after the group is deleted, so the parent can clear the selection. */
  onDeleted: () => void;
}) {
  const [group, setGroup] = useState<GroupDetailData | null>(null);
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [linking, setLinking] = useState(false);
  const [coverPickedGroup, setCoverPickedGroup] = useState(true);
  // Description text being edited, per version. A version with no entry here shows its starting text.
  const [drafts, setDrafts] = useState<Record<number, string>>({});

  // As in EntityDetail: moving to another group keeps this view and swaps its
  // content once the next group has loaded, instead of rebuilding it.
  const wanted = useRef(props.groupId);
  wanted.current = props.groupId;
  const sectionRef = useRef<HTMLElement>(null);

  const show = (detail: GroupDetailData) => {
    // A change finishing after the list moved on to another group.
    if (detail.id !== wanted.current) return;
    if (group?.id !== detail.id) {
      setDrafts({});
      setLinking(false);
      setCoverPickedGroup(true);
    }
    setGroup(detail);
    setLabel(detail.label);
  };

  // A newly shown group starts at the top.
  useEffect(() => {
    sectionRef.current?.scrollTo(0, 0);
  }, [group?.id]);

  // As on an entry's own page, typing keeps a draft on the server after a
  // pause, one timer per version; leaving the group stores any still waiting.
  const pendingDrafts = useRef(new Map<number, { text: string; timer: number }>());
  const storeDraft = (entityId: number, text: string) => {
    const had = (group?.members.find((m) => m.id === entityId)?.draft ?? null) !== null;
    api
      .setDraft(entityId, text)
      .then(({ draft }) => {
        setGroup((g) => (g ? { ...g, members: g.members.map((m) => (m.id === entityId ? { ...m, draft } : m)) } : g));
        // Refresh the list only when a version's draft badge appears or goes away.
        if (had !== (draft !== null)) props.onChanged();
      })
      .catch((err: Error) => setError(`Couldn't keep the draft: ${err.message}`));
  };
  const flushDrafts = () => {
    for (const [entityId, pending] of pendingDrafts.current) {
      window.clearTimeout(pending.timer);
      storeDraft(entityId, pending.text);
    }
    pendingDrafts.current.clear();
  };
  const cancelDrafts = (ids: number[]) => {
    for (const id of ids) {
      const pending = pendingDrafts.current.get(id);
      if (pending) window.clearTimeout(pending.timer);
      pendingDrafts.current.delete(id);
    }
  };
  const flushRef = useRef(flushDrafts);
  flushRef.current = flushDrafts;
  useEffect(() => () => flushRef.current(), [props.groupId]);

  // Cmd+S (Ctrl+S elsewhere) saves every changed description in the group.
  const saveAllKey = useRef<() => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      saveAllKey.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .getGroup(props.groupId)
      .then((detail) => !cancelled && show(detail))
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [props.groupId, props.refreshKey]);

  if (!group) {
    return <section className="entity-detail">{error ? <p className="banner banner--error">{error}</p> : <p className="empty">Loading…</p>}</section>;
  }

  async function run(action: () => Promise<void>) {
    setSaving(true);
    setError(null);
    try {
      await action();
      props.onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const reload = async () => show(await api.getGroup(group.id));

  type Member = GroupDetailData["members"][number];
  /** A version's saved description, or the doc's notes as a starting point. */
  const savedText = (m: Member) => m.description || m.notes.join("; ");
  /** What a version's box starts with: its stored draft, else its saved description. */
  const startingText = (m: Member) => m.draft ?? savedText(m);
  const textFor = (m: Member) => drafts[m.id] ?? startingText(m);
  const isChanged = (m: Member) => textFor(m).trim() !== m.description;
  const isDocDraft = (m: Member) => !m.description && m.notes.length > 0 && textFor(m).trim() === m.notes.join("; ");
  const changed = group.members.filter(isChanged);

  const clearDrafts = (ids: number[]) =>
    setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.includes(Number(id)))));

  const typeDescription = (m: Member, text: string) => {
    setDrafts((current) => ({ ...current, [m.id]: text }));
    cancelDrafts([m.id]);
    const timer = window.setTimeout(() => {
      pendingDrafts.current.delete(m.id);
      storeDraft(m.id, text);
    }, DRAFT_SAVE_DELAY_MS);
    pendingDrafts.current.set(m.id, { text, timer });
  };

  const saveDescriptions = (members: Member[]) => {
    // Saving clears each draft, so draft writes still waiting mustn't follow.
    cancelDrafts(members.map((m) => m.id));
    return run(async () => {
      for (const m of members) await api.updateEntity(m.id, { description: textFor(m) });
      clearDrafts(members.map((m) => m.id));
      await reload();
    });
  };

  const discardDescription = (m: Member) => {
    cancelDrafts([m.id]);
    clearDrafts([m.id]);
    if (m.draft !== null) {
      run(async () => {
        await api.discardDraft(m.id);
        await reload();
      });
    }
  };

  saveAllKey.current = () => {
    if (group.id === props.groupId && changed.length > 0 && !saving) saveDescriptions(changed);
  };

  const isPlace = group.category === "scene" || group.category === "battlemap";
  const otherKind: Category = group.category === "scene" ? "battlemap" : "scene";
  const labelChanged = label.trim() !== group.label && label.trim() !== "";

  const remove = () => {
    const count = group.members.length;
    const detail = count ? ` Its ${count} version${count === 1 ? "" : "s"} are kept as separate entries.` : "";
    if (!window.confirm(`Delete the group "${group.label}"?${detail}`)) return;
    run(async () => {
      await api.deleteGroup(group.id);
      props.onDeleted();
    });
  };

  return (
    <section className="entity-detail" aria-label="Group details" ref={sectionRef} aria-busy={group.id !== props.groupId}>
      {error && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}

      <p className="hint">Group of versions</p>
      <div className="detail-header">
        <input
          className="detail-name"
          aria-label="Group name"
          value={label}
          maxLength={200}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && labelChanged && run(async () => show({ ...group, ...(await api.updateGroup(group.id, { label })) }))}
        />
        {labelChanged && (
          <button disabled={saving} onClick={() => run(async () => show({ ...group, ...(await api.updateGroup(group.id, { label })) }))}>
            Rename
          </button>
        )}
        <select
          aria-label="Category for every version"
          title="Changes the category of every version in the group"
          value={group.category}
          disabled={saving}
          onChange={(e) =>
            run(async () => {
              const updated = await api.updateGroup(group.id, { category: e.target.value as Category });
              await reload();
              // The group now lives in another tab; follow it there.
              props.onSelectGroup(group.id, updated.category);
            })
          }
        >
          {(Object.keys(CATEGORY_LABELS) as Category[]).map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
      </div>

      <div className="detail-status">
        {group.origin === "suggested" && (
          <span className="badge" title="Grouped automatically by sync">
            suggested
          </span>
        )}
        <span className="detail-status__actions">
          {(group.origin === "suggested" || group.members.some((m) => m.group_source === "suggested")) && (
            <button
              className="secondary action action--ok"
              disabled={saving}
              title="Keep this group and every version sync put in it. The suggested badges go away."
              onClick={() => run(async () => show(await api.keepGroup(group.id)))}
            >
              <CheckIcon /> Keep group
            </button>
          )}
          {isPlace && (
            <button className="secondary action" disabled={saving || group.members.length === 0} onClick={() => setLinking((open) => !open)}>
              <LinkIcon /> Link {otherKind}…
            </button>
          )}
          <button className="secondary action danger" disabled={saving} onClick={remove}>
            <TrashIcon /> Delete group
          </button>
        </span>
      </div>

      {linking && isPlace && (
        <div className="action-box">
          <p>
            Link every version in <strong>{group.label}</strong> to a {otherKind}.
          </p>
          <label className="hint">
            <input type="checkbox" checked={coverPickedGroup} onChange={(e) => setCoverPickedGroup(e.target.checked)} /> If the{" "}
            {otherKind} I pick is in a group, link to all of its versions too
          </label>
          <EntityPicker
            campaignId={group.campaign_id}
            category={otherKind}
            excludeIds={[]}
            placeholder={`Search for a ${otherKind}…`}
            onPick={(other) =>
              run(async () => {
                const mine = group.members[0]!.id;
                const otherWhole = coverPickedGroup && other.group_id !== null;
                await api.link(
                  group.category === "scene"
                    ? { sceneId: mine, battlemapId: other.id, sceneWholeGroup: true, battlemapWholeGroup: otherWhole }
                    : { sceneId: other.id, battlemapId: mine, sceneWholeGroup: otherWhole, battlemapWholeGroup: true },
                );
                setLinking(false);
                await reload();
              })
            }
          />
        </div>
      )}

      {isPlace && group.links.length > 0 && (
        <div className="detail-row">
          <span className="detail-label">{group.category === "scene" ? "Battlemaps" : "Scenes"} linked to the whole group</span>
          <ul className="link-list">
            {group.links.map((l) => (
              <li key={l.link_id}>
                <button
                  className={l.other_kind === "group" ? "group-link" : "ref"}
                  onClick={() =>
                    l.other_kind === "group"
                      ? props.onSelectGroup(l.other_id, l.other_category)
                      : props.onSelectEntity(l.other_id, l.other_category)
                  }
                >
                  {l.other_kind === "group" && <GroupIcon />}
                  {l.other_name}
                </button>{" "}
                <button
                  className="link-button icon-link"
                  disabled={saving}
                  title="Remove this link for every version in the group"
                  onClick={() =>
                    run(async () => {
                      await api.unlink(l.link_id);
                      await reload();
                    })
                  }
                >
                  <XIcon /> Unlink
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="versions-heading">
        <h3>Versions ({group.members.length})</h3>
        {changed.length > 1 && (
          <button disabled={saving} title="Shortcut: Cmd+S" onClick={() => saveDescriptions(changed)}>
            Save all {changed.length} descriptions
          </button>
        )}
      </div>
      {group.members.length === 0 && <p className="empty">No versions yet. Search below to add one.</p>}
      {group.members.length > 1 && (
        <p className="hint">Each version has its own description. Edit them side by side here to keep what they share consistent.</p>
      )}
      <ul className="excerpts">
        {group.members.map((m) => (
          <li key={m.id} className="excerpt">
            <div className="version__header">
              <button className="ref version__name" onClick={() => props.onSelectEntity(m.id, group.category)}>
                {m.name}
              </button>
              {m.status === "new" && <span className="badge badge--new">new</span>}
              {m.status === "dismissed" && <span className="badge">dismissed</span>}
              {m.is_orphaned === 1 && <span className="badge badge--warn">orphaned</span>}
              {m.group_source === "suggested" && (
                <>
                  <span className="badge" title="Added to this group automatically by sync">
                    suggested
                  </span>
                  <button
                    className="link-button icon-link"
                    disabled={saving}
                    title="Keep this version in the group. The badge goes away."
                    onClick={() =>
                      run(async () => {
                        await api.keepGroupMembership(m.id);
                        await reload();
                      })
                    }
                  >
                    <CheckIcon /> Keep
                  </button>
                </>
              )}
              <button
                className="link-button icon-link"
                disabled={saving}
                title="Take this version out of the group. Sync won't add it back."
                onClick={() =>
                  run(async () => {
                    await api.ungroup(m.id);
                    // A group sync suggested goes away when fewer than two versions remain.
                    try {
                      await reload();
                    } catch {
                      props.onDeleted();
                    }
                  })
                }
              >
                <XIcon /> Remove
              </button>
              <span className="entity-row__count" title="Mentions in the docs">
                {m.live_mention_count}
              </span>
            </div>
            {isDocDraft(m) && <p className="hint">Pre-filled from the doc and not saved yet.</p>}
            <textarea
              aria-label={`Description of ${m.name}`}
              rows={3}
              placeholder="Describe how this version should look."
              value={textFor(m)}
              onChange={(e) => typeDescription(m, e.target.value)}
            />
            {isChanged(m) && (
              <div className="detail-actions">
                <button disabled={saving} onClick={() => saveDescriptions([m])}>
                  Save
                </button>
                {!isDocDraft(m) && (
                  <button className="secondary" disabled={saving} onClick={() => discardDescription(m)}>
                    Discard changes
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      <h3>Add a version</h3>
      <EntityPicker
        campaignId={group.campaign_id}
        category={group.category}
        excludeIds={group.members.map((m) => m.id)}
        placeholder={`Search ${CATEGORY_LABELS[group.category].toLowerCase()}s to add…`}
        onPick={(entity) => run(async () => show(await api.addToGroup(group.id, entity.id)))}
      />
    </section>
  );
}
