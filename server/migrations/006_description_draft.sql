-- A description I've started but not saved yet: typed in the app, or staged
-- from a CSV import to review entry by entry. Saving the description deletes
-- the draft; so does discarding it.
--
-- Drafts live apart from ENTITY on purpose. Typing a draft isn't an edit of the
-- entry: it doesn't touch entity.updated_at (which the CSV import's "edited
-- since export" check reads, and which would make earlier undo steps look
-- stale), and drafts aren't part of undo history.
CREATE TABLE description_draft (
    entity_id  INTEGER PRIMARY KEY REFERENCES entity (id) ON DELETE CASCADE,
    text       TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
