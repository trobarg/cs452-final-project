import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type Category, type EntityChanges, type EntityDetail as EntityDetailData, type MentionDetail } from "./api.ts";
import { EntityPicker } from "./EntityPicker.tsx";
import { ImagesPanel } from "./ImagesPanel.tsx";
import { CheckIcon, DismissIcon, GroupIcon, LinkIcon, MergeIcon, RestoreIcon, ReviewedIcon, TrashIcon, XIcon } from "./icons.tsx";
import { shortcutBlocked } from "./keys.ts";

const CATEGORY_LABELS: Record<Category, string> = {
  portrait: "Portrait",
  creature: "Creature",
  scene: "Scene",
  battlemap: "Battlemap",
  item: "Item",
};

/** Distinct appearance notes from paragraphs still in the docs. */
function docNotes(entity: EntityDetailData): string[] {
  return [...new Set(entity.mentions.filter((m) => !m.removed).map((m) => m.appearance_notes).filter(Boolean))];
}

/** What the description box starts with: the saved description, or the doc's notes as a draft. */
function startingDescription(entity: EntityDetailData): string {
  return entity.description || docNotes(entity).join("; ");
}

/** Shows the paragraph with the entity's name highlighted where the doc uses it. */
function Excerpt(props: { mention: MentionDetail }) {
  const { text, surface_text } = props.mention;
  const at = text.toLowerCase().indexOf(surface_text.toLowerCase());
  let body: ReactNode = text;
  if (surface_text && at >= 0) {
    body = (
      <>
        {text.slice(0, at)}
        <mark>{text.slice(at, at + surface_text.length)}</mark>
        {text.slice(at + surface_text.length)}
      </>
    );
  }
  return <p className="excerpt__text">{body}</p>;
}

export function EntityDetail(props: {
  entityId: number;
  refreshKey: number;
  onChanged: () => void;
  onSelect: (entityId: number, category: Category) => void;
  onSelectGroup: (groupId: number, category: Category) => void;
  /** Called after this entry is deleted, so the parent can clear the selection. */
  onDeleted: () => void;
}) {
  const [newAlias, setNewAlias] = useState("");
  const [coverPickedGroup, setCoverPickedGroup] = useState(true);
  const [entity, setEntity] = useState<EntityDetailData | null>(null);
  const [grouping, setGrouping] = useState(false);
  const [groupLabel, setGroupLabel] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkWholeGroup, setLinkWholeGroup] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [merging, setMerging] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [newEntryName, setNewEntryName] = useState("");
  // Moving to another entry doesn't rebuild this view: the current entry stays
  // on screen until the next one has loaded, then the content swaps in place,
  // so stepping through the list doesn't flash. `wanted` is the entry asked
  // for, so a late answer about the previous one is ignored.
  const wanted = useRef(props.entityId);
  wanted.current = props.entityId;
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .getEntity(props.entityId)
      .then((detail) => {
        if (cancelled) return;
        if (entity?.id !== detail.id) {
          // A different entry: close whatever was open for the previous one.
          setNewAlias("");
          setCoverPickedGroup(true);
          setGrouping(false);
          setGroupLabel("");
          setLinking(false);
          setLinkWholeGroup(false);
          setMerging(false);
          setPicked(new Set());
          setNewEntryName("");
        }
        setEntity(detail);
        setName(detail.name);
        // Keep an unsaved draft across refreshes of the same entry.
        setDescription((draft) => (entity && entity.id === detail.id && draft.trim() !== entity.description ? draft : startingDescription(detail)));
      })
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [props.entityId, props.refreshKey]);

  // A newly shown entry starts at the top.
  useEffect(() => {
    sectionRef.current?.scrollTo(0, 0);
  }, [entity?.id]);

  // R marks the open entry reviewed (keys.ts says when shortcuts are ignored).
  // The handler is refreshed every render, so it always sees the current entry.
  const markReviewedKey = useRef<() => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "r" && !shortcutBlocked(e)) markReviewedKey.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!entity) {
    return <section className="entity-detail">{error ? <p className="banner banner--error">{error}</p> : <p className="empty">Loading…</p>}</section>;
  }

  /** Runs an action that changes data, then refreshes the list. */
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

  const apply = (updated: EntityDetailData, resetDescription: boolean) => {
    // A change finishing after the list moved on to another entry.
    if (updated.id !== wanted.current) return;
    setEntity(updated);
    setName(updated.name);
    if (resetDescription) setDescription(startingDescription(updated));
  };

  /** Re-reads this entry after a change made through another endpoint (groups, links). */
  const reload = async () => apply(await api.getEntity(entity.id), false);

  const canDelete = entity.status === "dismissed" || entity.is_orphaned === 1 || entity.origin === "manual";
  const isPlace = entity.category === "scene" || entity.category === "battlemap";
  const otherKind: Category = entity.category === "scene" ? "battlemap" : "scene";

  const remove = () => {
    if (!window.confirm(`Delete "${entity.name}" permanently? Its names, mentions, links and images go with it.`)) return;
    run(async () => {
      await api.deleteEntity(entity.id);
      props.onDeleted();
    });
  };

  const linkTo = (otherId: number, otherIsGrouped: boolean) =>
    run(async () => {
      const mine = entity.category === "scene" ? "scene" : "battlemap";
      const otherWhole = coverPickedGroup && otherIsGrouped;
      await api.link({
        sceneId: mine === "scene" ? entity.id : otherId,
        battlemapId: mine === "battlemap" ? entity.id : otherId,
        sceneWholeGroup: mine === "scene" ? linkWholeGroup : otherWhole,
        battlemapWholeGroup: mine === "battlemap" ? linkWholeGroup : otherWhole,
      });
      setLinking(false);
      setLinkWholeGroup(false);
      await reload();
    });

  const save = (changes: EntityChanges) =>
    run(async () => apply(await api.updateEntity(entity.id, changes), changes.description !== undefined));

  markReviewedKey.current = () => {
    // Not while another entry is still loading in, or a change is being saved.
    if (entity.id === props.entityId && entity.status === "new" && !saving) save({ status: "active" });
  };

  const liveMentions = entity.mentions.filter((m) => !m.removed);
  const removedMentions = entity.mentions.filter((m) => m.removed);
  const notes = docNotes(entity);
  const otherNames = entity.aliases.filter((a) => a !== entity.name);
  const nameChanged = name.trim() !== entity.name && name.trim() !== "";
  const descriptionChanged = description.trim() !== entity.description;
  const isDraftFromDoc = !entity.description && notes.length > 0 && description.trim() === notes.join("; ");
  const duplicate = entity.possibleDuplicate;

  const togglePicked = (mentionId: number) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(mentionId)) next.delete(mentionId);
      else next.add(mentionId);
      return next;
    });

  const move = (target: { newName: string } | { targetId: number }) =>
    run(async () => {
      const result = await api.moveMentions(entity.id, [...picked], target);
      apply(result.source, false);
      setPicked(new Set());
      setNewEntryName("");
    });

  const mergeInto = (targetId: number, targetCategory: Category) =>
    run(async () => {
      await api.mergeEntity(entity.id, targetId);
      // This entry no longer exists; show the one it was merged into.
      props.onSelect(targetId, targetCategory);
    });

  return (
    <section className="entity-detail" aria-label="Details" ref={sectionRef} aria-busy={entity.id !== props.entityId}>
      {error && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}

      <div className="detail-header">
        <input
          className="detail-name"
          aria-label="Name"
          value={name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && nameChanged && save({ name })}
        />
        {nameChanged && (
          <button disabled={saving} onClick={() => save({ name })}>
            Rename
          </button>
        )}
        <select
          aria-label="Category"
          value={entity.category}
          disabled={saving}
          onChange={(e) => save({ category: e.target.value as Category })}
        >
          {(Object.keys(CATEGORY_LABELS) as Category[]).map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
      </div>

      <div className="detail-status">
        {entity.status === "new" && <span className="badge badge--new">new</span>}
        {entity.status === "dismissed" && <span className="badge">dismissed</span>}
        {entity.is_orphaned === 1 && (
          <span className="badge badge--warn" title="No paragraph in the docs mentions this any more">
            orphaned
          </span>
        )}
        {entity.origin === "manual" && <span className="badge">added by hand</span>}
        <span className="detail-status__actions">
          {entity.status === "new" && (
            <button
              className="secondary action action--ok"
              disabled={saving}
              title="Shortcut: R. Up and Down move to the next entry."
              onClick={() => save({ status: "active" })}
            >
              <ReviewedIcon /> Mark reviewed
            </button>
          )}
          <button className="secondary action" disabled={saving} onClick={() => setMerging((open) => !open)}>
            <MergeIcon /> Merge into…
          </button>
          <button
            className="secondary action"
            disabled={saving}
            onClick={() => {
              setGroupLabel(entity.group?.label ?? "");
              setGrouping((open) => !open);
            }}
          >
            <GroupIcon /> Versions…
          </button>
          {isPlace && (
            <button className="secondary action" disabled={saving} onClick={() => setLinking((open) => !open)}>
              <LinkIcon /> Link {otherKind}…
            </button>
          )}
          {entity.status === "dismissed" ? (
            <button className="secondary action" disabled={saving} onClick={() => save({ status: "active" })}>
              <RestoreIcon /> Restore
            </button>
          ) : (
            <button className="secondary action action--faint-danger" disabled={saving} onClick={() => save({ status: "dismissed" })}>
              <DismissIcon /> Dismiss
            </button>
          )}
          {canDelete && (
            <button className="secondary action danger" disabled={saving} onClick={remove}>
              <TrashIcon /> Delete
            </button>
          )}
        </span>
      </div>

      {grouping && (
        <div className="action-box">
          <p>
            A group holds different versions of the same thing (another age, form or disguise). Each version keeps its own
            description and images.
          </p>
          {entity.group && (
            <div className="move-new">
              <input aria-label="Group name" value={groupLabel} maxLength={200} onChange={(e) => setGroupLabel(e.target.value)} />
              <button
                disabled={saving || !groupLabel.trim() || groupLabel.trim() === entity.group.label}
                onClick={() =>
                  run(async () => {
                    await api.updateGroup(entity.group!.id, { label: groupLabel });
                    await reload();
                  })
                }
              >
                Rename group
              </button>
            </div>
          )}
          <EntityPicker
            campaignId={entity.campaign_id}
            category={entity.category}
            excludeIds={[entity.id, ...(entity.group?.members.map((m) => m.id) ?? [])]}
            placeholder={`Search for another version (${CATEGORY_LABELS[entity.category].toLowerCase()}s only)…`}
            onPick={(other) =>
              run(async () => {
                const updated = await api.groupWith(entity.id, other.id);
                apply(updated, false);
                setGroupLabel(updated.group?.label ?? "");
              })
            }
          />
        </div>
      )}

      {linking && isPlace && (
        <div className="action-box">
          <p>
            Link <strong>{entity.name}</strong> to a {otherKind}.
          </p>
          {entity.group && (
            <label className="hint">
              <input type="checkbox" checked={linkWholeGroup} onChange={(e) => setLinkWholeGroup(e.target.checked)} /> Link every
              version in “{entity.group.label}”, including versions added later
            </label>
          )}
          <label className="hint">
            <input type="checkbox" checked={coverPickedGroup} onChange={(e) => setCoverPickedGroup(e.target.checked)} /> If the{" "}
            {otherKind} I pick is in a group, link to all of its versions
          </label>
          <EntityPicker
            campaignId={entity.campaign_id}
            category={otherKind}
            excludeIds={linkWholeGroup || coverPickedGroup ? [] : entity.linked.filter((l) => !l.via_group).map((l) => l.id)}
            placeholder={`Search for a ${otherKind}…`}
            onPick={(other) => linkTo(other.id, other.group_id !== null)}
          />
        </div>
      )}

      {merging && (
        <div className="action-box">
          <p>
            Merge <strong>{entity.name}</strong> into another entry. Its mentions and names move there, and this entry goes away.
          </p>
          <EntityPicker
            campaignId={entity.campaign_id}
            excludeIds={[entity.id]}
            placeholder="Search for the entry to keep…"
            onPick={(target) => mergeInto(target.id, target.category)}
          />
        </div>
      )}

      {duplicate && (
        <div className="action-box action-box--warn">
          <p>
            This might be the same as{" "}
            <button className="ref" onClick={() => props.onSelect(duplicate.id, duplicate.category)}>
              {duplicate.name}
            </button>
          </p>
          <div className="detail-actions">
            <button disabled={saving} onClick={() => mergeInto(duplicate.id, duplicate.category)}>
              Yes, merge into {duplicate.name}
            </button>
            <button className="secondary" disabled={saving} onClick={() => run(async () => apply(await api.notDuplicate(entity.id), false))}>
              No, they're different
            </button>
          </div>
        </div>
      )}

      <div className="detail-row">
        <span className="detail-label">Also called</span>
        <div className="ref-list">
        {otherNames.map((alias) => (
          <span key={alias} className="name-chip">
            {alias}
            <button
              className="link-button"
              disabled={saving}
              aria-label={`Remove the name ${alias}`}
              title="Remove this name. Mentions under it will no longer match this entry."
              onClick={() => run(async () => apply(await api.removeAlias(entity.id, alias), false))}
            >
              ×
            </button>
          </span>
        ))}
        <input
          className="name-add"
          aria-label="Add another name"
          placeholder="Add a name…"
          value={newAlias}
          maxLength={200}
          onChange={(e) => setNewAlias(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !newAlias.trim()) return;
            run(async () => {
              apply(await api.addAlias(entity.id, newAlias), false);
              setNewAlias("");
            });
          }}
        />
        </div>
      </div>

      {entity.group && (
        <>
          {/* The group itself, kept apart from the list of its other versions. */}
          <div className="detail-row">
            <span className="detail-label">In group</span>
            <div className="ref-list">
              <button
                className="group-link"
                title="Open the group"
                onClick={() => props.onSelectGroup(entity.group!.id, entity.category)}
              >
                <GroupIcon />
                {entity.group.label}
              </button>
              {entity.group_source === "suggested" && (
                <>
                  <span className="badge" title="Grouped automatically by sync">
                    suggested
                  </span>
                  <button
                    className="link-button icon-link"
                    disabled={saving}
                    title="Keep this entry in the group. Sync won't change it, and the badge goes away."
                    onClick={() => run(async () => apply(await api.keepGroupMembership(entity.id), false))}
                  >
                    <CheckIcon /> Keep
                  </button>
                </>
              )}
              <button
                className="link-button icon-link"
                disabled={saving}
                title="Take this entry out of the group. Sync won't group it again."
                onClick={() => run(async () => apply(await api.ungroup(entity.id), false))}
              >
                <XIcon /> Remove from group
              </button>
            </div>
          </div>
          <div className="detail-row">
            <span className="detail-label">Other versions</span>
            <div className="ref-list">
              {entity.group.members.length <= 1 ? (
                <span className="hint">None yet.</span>
              ) : (
                entity.group.members
                  .filter((m) => m.id !== entity.id)
                  .map((m) => (
                    <button key={m.id} className="ref" onClick={() => props.onSelect(m.id, entity.category)}>
                      {m.name}
                    </button>
                  ))
              )}
            </div>
          </div>
        </>
      )}

      {entity.linked.length > 0 && (
        <div className="detail-row">
          <span className="detail-label">{entity.category === "scene" ? "Battlemaps" : "Scenes"}</span>
          <ul className="link-list">
            {entity.linked.map((l) => (
              <li key={`${l.link_id}-${l.id}`}>
                <button className="ref" onClick={() => props.onSelect(l.id, l.category)}>
                  {l.name}
                </button>{" "}
                {l.via_group === 1 && (
                  <span className="badge" title="This link covers a whole group of versions">
                    whole group
                  </span>
                )}{" "}
                {l.origin === "suggested" && (
                  <>
                    <span className="badge" title="Linked automatically by sync">
                      suggested
                    </span>{" "}
                    <button
                      className="link-button icon-link"
                      disabled={saving}
                      title="Keep this link. The badge goes away."
                      onClick={() =>
                        run(async () => {
                          await api.keepLink(l.link_id);
                          await reload();
                        })
                      }
                    >
                      <CheckIcon /> Keep
                    </button>
                  </>
                )}{" "}
                <button
                  className="link-button icon-link"
                  disabled={saving}
                  title={
                    l.via_group === 1
                      ? "Remove this link for every version it covers"
                      : "Remove this link. Sync won't suggest it again."
                  }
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

      <h3>Description</h3>
      {isDraftFromDoc && <p className="hint">Pre-filled from the doc and not saved yet. Use it as is, or edit it first.</p>}
      {!isDraftFromDoc && notes.length > 0 && (
        <p className="hint">
          From the doc: {notes.join("; ")}{" "}
          <button
            className="link-button"
            onClick={() => setDescription((d) => (d.trim() ? `${d.trim()}\n${notes.join("; ")}` : notes.join("; ")))}
          >
            Add to description
          </button>
        </p>
      )}
      <textarea
        aria-label="Description"
        rows={5}
        placeholder="Describe how this should look. Image searches use this text."
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <div className="detail-actions">
        <button disabled={saving || !descriptionChanged} onClick={() => save({ description })}>
          {saving ? "Saving…" : "Save description"}
        </button>
        {descriptionChanged && !isDraftFromDoc && (
          <button className="secondary" onClick={() => setDescription(startingDescription(entity))}>
            Discard changes
          </button>
        )}
      </div>

      <ImagesPanel
        entityId={entity.id}
        description={description}
        unsaved={descriptionChanged}
        notes={notes.join("; ")}
        refreshKey={props.refreshKey}
        onChanged={props.onChanged}
      />

      <h3>Mentions ({liveMentions.length})</h3>
      {liveMentions.length === 0 && <p className="empty">Nothing in the docs mentions this right now.</p>}
      {liveMentions.length > 1 && picked.size === 0 && (
        <p className="hint">If some of these are about something else, tick them to move them to another entry or remove them.</p>
      )}
      {picked.size > 0 && (
        <div className="action-box">
          <p>
            Move {picked.size} selected mention{picked.size === 1 ? "" : "s"} to:
          </p>
          <div className="move-new">
            <input
              aria-label="Name for a new entry"
              placeholder="A new entry named…"
              value={newEntryName}
              maxLength={200}
              onChange={(e) => setNewEntryName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && newEntryName.trim() && move({ newName: newEntryName })}
            />
            <button disabled={saving || !newEntryName.trim()} onClick={() => move({ newName: newEntryName })}>
              Create and move
            </button>
          </div>
          <EntityPicker
            campaignId={entity.campaign_id}
            excludeIds={[entity.id]}
            placeholder="…or search for an existing entry"
            onPick={(target) => move({ targetId: target.id })}
          />
          <div className="detail-actions">
            <button
              className="secondary danger"
              disabled={saving}
              title="For mentions that are simply wrong: the paragraph isn't about this entry or any other."
              onClick={() =>
                run(async () => {
                  apply(await api.removeMentions(entity.id, [...picked]), false);
                  setPicked(new Set());
                })
              }
            >
              Remove from this entry
            </button>
            <button className="secondary" onClick={() => setPicked(new Set())}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <ul className="excerpts">
        {liveMentions.map((m) => (
          <li key={m.id} className={`excerpt${picked.has(m.id) ? " excerpt--picked" : ""}`}>
            <label className="excerpt__where">
              <input type="checkbox" checked={picked.has(m.id)} onChange={() => togglePicked(m.id)} />{" "}
              {[m.document_title, m.heading_path].filter(Boolean).join(" › ") || "Top of the doc"}
            </label>
            <Excerpt mention={m} />
          </li>
        ))}
      </ul>
      {removedMentions.length > 0 && (
        <details>
          <summary>
            {removedMentions.length} earlier mention{removedMentions.length === 1 ? "" : "s"} no longer in the docs
          </summary>
          <ul className="excerpts excerpts--removed">
            {removedMentions.map((m) => (
              <li key={m.id} className="excerpt">
                <Excerpt mention={m} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
