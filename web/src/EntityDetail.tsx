import { useEffect, useState, type ReactNode } from "react";
import { api, type Category, type EntityChanges, type EntityDetail as EntityDetailData, type MentionDetail } from "./api.ts";
import { EntityPicker } from "./EntityPicker.tsx";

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
}) {
  const [entity, setEntity] = useState<EntityDetailData | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [merging, setMerging] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [newEntryName, setNewEntryName] = useState("");

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .getEntity(props.entityId)
      .then((detail) => {
        if (cancelled) return;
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
    setEntity(updated);
    setName(updated.name);
    if (resetDescription) setDescription(startingDescription(updated));
  };

  const save = (changes: EntityChanges) =>
    run(async () => apply(await api.updateEntity(entity.id, changes), changes.description !== undefined));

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
    <section className="entity-detail" aria-label="Details">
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
            <button className="secondary" disabled={saving} onClick={() => save({ status: "active" })}>
              Mark reviewed
            </button>
          )}
          <button className="secondary" disabled={saving} onClick={() => setMerging((open) => !open)}>
            Merge into…
          </button>
          {entity.status === "dismissed" ? (
            <button className="secondary" disabled={saving} onClick={() => save({ status: "active" })}>
              Restore
            </button>
          ) : (
            <button className="secondary" disabled={saving} onClick={() => save({ status: "dismissed" })}>
              Dismiss
            </button>
          )}
        </span>
      </div>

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
            <button className="link-button" onClick={() => props.onSelect(duplicate.id, duplicate.category)}>
              {duplicate.name}
            </button>
            .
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

      {otherNames.length > 0 && (
        <p className="detail-line">
          <span className="detail-label">Also called</span> {otherNames.join(", ")}
        </p>
      )}

      {entity.group && (
        <p className="detail-line">
          <span className="detail-label">Versions</span>{" "}
          {entity.group.members.map((m, i) => (
            <span key={m.id}>
              {i > 0 && ", "}
              {m.id === entity.id ? (
                <strong>{m.name}</strong>
              ) : (
                <button className="link-button" onClick={() => props.onSelect(m.id, entity.category)}>
                  {m.name}
                </button>
              )}
            </span>
          ))}{" "}
          {entity.group_source === "suggested" && (
            <span className="badge" title="Grouped automatically by sync">
              suggested
            </span>
          )}
        </p>
      )}

      {entity.linked.length > 0 && (
        <p className="detail-line">
          <span className="detail-label">{entity.category === "scene" ? "Battlemaps" : "Scenes"}</span>{" "}
          {entity.linked.map((l, i) => (
            <span key={l.id}>
              {i > 0 && ", "}
              <button className="link-button" onClick={() => props.onSelect(l.id, l.category)}>
                {l.name}
              </button>{" "}
              {l.origin === "suggested" && (
                <span className="badge" title="Linked automatically by sync">
                  suggested
                </span>
              )}
            </span>
          ))}
        </p>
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

      <h3>Mentions ({liveMentions.length})</h3>
      {liveMentions.length === 0 && <p className="empty">Nothing in the docs mentions this right now.</p>}
      {liveMentions.length > 1 && picked.size === 0 && (
        <p className="hint">If some of these are about something else, tick them to move them to another entry.</p>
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
          <button className="link-button" onClick={() => setPicked(new Set())}>
            Cancel
          </button>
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
