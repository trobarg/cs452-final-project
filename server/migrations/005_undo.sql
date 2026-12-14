-- Undo and redo (Cmd+Z / Cmd+Shift+Z) for my edits in the app.
--
-- Each undoable action I take (an edit, a merge, a group change, ...) gets an
-- UNDO_ACTION row. While it runs, the triggers below copy every row it
-- inserts, updates or deletes in the tracked tables into UNDO_CHANGE, as JSON
-- before and after images. Undo puts each touched row back the way it was
-- before the action; redo puts it back the way the action left it. Both first
-- check that the rows still look the way the action left them (or found them),
-- so a sync or other change made since is never overwritten (undo.ts).
--
-- Capturing is switched on only inside an action's transaction, through the
-- single UNDO_STATE row. Sync never turns it on, so sync's own writes aren't
-- recorded. History is kept per campaign and trimmed to the latest actions.

CREATE TABLE undo_action (
    id          INTEGER PRIMARY KEY,
    campaign_id INTEGER NOT NULL REFERENCES campaign (id) ON DELETE CASCADE,
    label       TEXT NOT NULL CHECK (length(trim(label)) > 0),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- 1 once undone (it's then on the redo list until a new action replaces it).
    undone      INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1))
);

CREATE INDEX undo_action_by_campaign ON undo_action (campaign_id, undone, id);

CREATE TABLE undo_change (
    id         INTEGER PRIMARY KEY,
    action_id  INTEGER NOT NULL REFERENCES undo_action (id) ON DELETE CASCADE,
    table_name TEXT NOT NULL CHECK (table_name IN ('entity', 'entity_alias', 'mention', 'entity_group',
                                                   'scene_battlemap_link', 'suggestion_rejection',
                                                   'image_candidate', 'image')),
    -- The row's primary key values as a JSON array (two tables have composite keys).
    row_key    TEXT NOT NULL CHECK (json_valid(row_key)),
    -- The whole row as a JSON object; NULL before an insert or after a delete.
    before     TEXT CHECK (before IS NULL OR json_valid(before)),
    after      TEXT CHECK (after IS NULL OR json_valid(after)),
    CHECK (before IS NOT NULL OR after IS NOT NULL)
);

CREATE INDEX undo_change_by_action ON undo_change (action_id, id);

-- One row: which action is being recorded right now (NULL: none), and whether
-- an undo or redo is putting rows back (so side-effect triggers stand aside).
CREATE TABLE undo_state (
    id                INTEGER PRIMARY KEY CHECK (id = 1),
    capture_action_id INTEGER,
    replaying         INTEGER NOT NULL DEFAULT 0 CHECK (replaying IN (0, 1))
);

INSERT INTO undo_state (id) VALUES (1);

-- Putting an entry back must restore its updated_at too, not stamp a new one.
DROP TRIGGER entity_touch_updated_at;

CREATE TRIGGER entity_touch_updated_at
AFTER UPDATE ON entity
WHEN NEW.updated_at IS OLD.updated_at AND (SELECT replaying FROM undo_state) = 0
BEGIN
    UPDATE entity
       SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = NEW.id;
END;

-- Capture triggers, one set per tracked table (generated from the table
-- definitions; a column added to one of these tables must be added here too).

-- entity
CREATE TRIGGER undo_entity_insert AFTER INSERT ON entity
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'entity', json_array(NEW.id), NULL,
            json_object('id', NEW.id, 'campaign_id', NEW.campaign_id, 'category', NEW.category, 'name', NEW.name, 'description', NEW.description, 'status', NEW.status, 'origin', NEW.origin, 'group_id', NEW.group_id, 'group_source', NEW.group_source, 'possible_duplicate_of', NEW.possible_duplicate_of, 'created_at', NEW.created_at, 'updated_at', NEW.updated_at));
END;

CREATE TRIGGER undo_entity_delete AFTER DELETE ON entity
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'entity', json_array(OLD.id),
            json_object('id', OLD.id, 'campaign_id', OLD.campaign_id, 'category', OLD.category, 'name', OLD.name, 'description', OLD.description, 'status', OLD.status, 'origin', OLD.origin, 'group_id', OLD.group_id, 'group_source', OLD.group_source, 'possible_duplicate_of', OLD.possible_duplicate_of, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at), NULL);
END;

CREATE TRIGGER undo_entity_update AFTER UPDATE ON entity
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    -- The old row under its key; if the key itself changed, the new row is logged as a separate insert.
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'entity', json_array(OLD.id),
            json_object('id', OLD.id, 'campaign_id', OLD.campaign_id, 'category', OLD.category, 'name', OLD.name, 'description', OLD.description, 'status', OLD.status, 'origin', OLD.origin, 'group_id', OLD.group_id, 'group_source', OLD.group_source, 'possible_duplicate_of', OLD.possible_duplicate_of, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at),
            CASE WHEN json_array(OLD.id) = json_array(NEW.id) THEN json_object('id', NEW.id, 'campaign_id', NEW.campaign_id, 'category', NEW.category, 'name', NEW.name, 'description', NEW.description, 'status', NEW.status, 'origin', NEW.origin, 'group_id', NEW.group_id, 'group_source', NEW.group_source, 'possible_duplicate_of', NEW.possible_duplicate_of, 'created_at', NEW.created_at, 'updated_at', NEW.updated_at) END);
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    SELECT (SELECT capture_action_id FROM undo_state), 'entity', json_array(NEW.id), NULL,
           json_object('id', NEW.id, 'campaign_id', NEW.campaign_id, 'category', NEW.category, 'name', NEW.name, 'description', NEW.description, 'status', NEW.status, 'origin', NEW.origin, 'group_id', NEW.group_id, 'group_source', NEW.group_source, 'possible_duplicate_of', NEW.possible_duplicate_of, 'created_at', NEW.created_at, 'updated_at', NEW.updated_at)
     WHERE json_array(OLD.id) <> json_array(NEW.id);
END;

-- entity_alias
CREATE TRIGGER undo_entity_alias_insert AFTER INSERT ON entity_alias
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'entity_alias', json_array(NEW.entity_id, NEW.normalized), NULL,
            json_object('entity_id', NEW.entity_id, 'alias', NEW.alias, 'normalized', NEW.normalized));
END;

CREATE TRIGGER undo_entity_alias_delete AFTER DELETE ON entity_alias
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'entity_alias', json_array(OLD.entity_id, OLD.normalized),
            json_object('entity_id', OLD.entity_id, 'alias', OLD.alias, 'normalized', OLD.normalized), NULL);
END;

CREATE TRIGGER undo_entity_alias_update AFTER UPDATE ON entity_alias
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    -- The old row under its key; if the key itself changed, the new row is logged as a separate insert.
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'entity_alias', json_array(OLD.entity_id, OLD.normalized),
            json_object('entity_id', OLD.entity_id, 'alias', OLD.alias, 'normalized', OLD.normalized),
            CASE WHEN json_array(OLD.entity_id, OLD.normalized) = json_array(NEW.entity_id, NEW.normalized) THEN json_object('entity_id', NEW.entity_id, 'alias', NEW.alias, 'normalized', NEW.normalized) END);
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    SELECT (SELECT capture_action_id FROM undo_state), 'entity_alias', json_array(NEW.entity_id, NEW.normalized), NULL,
           json_object('entity_id', NEW.entity_id, 'alias', NEW.alias, 'normalized', NEW.normalized)
     WHERE json_array(OLD.entity_id, OLD.normalized) <> json_array(NEW.entity_id, NEW.normalized);
END;

-- mention
CREATE TRIGGER undo_mention_insert AFTER INSERT ON mention
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'mention', json_array(NEW.id), NULL,
            json_object('id', NEW.id, 'entity_id', NEW.entity_id, 'chunk_id', NEW.chunk_id, 'surface_text', NEW.surface_text, 'appearance_notes', NEW.appearance_notes));
END;

CREATE TRIGGER undo_mention_delete AFTER DELETE ON mention
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'mention', json_array(OLD.id),
            json_object('id', OLD.id, 'entity_id', OLD.entity_id, 'chunk_id', OLD.chunk_id, 'surface_text', OLD.surface_text, 'appearance_notes', OLD.appearance_notes), NULL);
END;

CREATE TRIGGER undo_mention_update AFTER UPDATE ON mention
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    -- The old row under its key; if the key itself changed, the new row is logged as a separate insert.
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'mention', json_array(OLD.id),
            json_object('id', OLD.id, 'entity_id', OLD.entity_id, 'chunk_id', OLD.chunk_id, 'surface_text', OLD.surface_text, 'appearance_notes', OLD.appearance_notes),
            CASE WHEN json_array(OLD.id) = json_array(NEW.id) THEN json_object('id', NEW.id, 'entity_id', NEW.entity_id, 'chunk_id', NEW.chunk_id, 'surface_text', NEW.surface_text, 'appearance_notes', NEW.appearance_notes) END);
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    SELECT (SELECT capture_action_id FROM undo_state), 'mention', json_array(NEW.id), NULL,
           json_object('id', NEW.id, 'entity_id', NEW.entity_id, 'chunk_id', NEW.chunk_id, 'surface_text', NEW.surface_text, 'appearance_notes', NEW.appearance_notes)
     WHERE json_array(OLD.id) <> json_array(NEW.id);
END;

-- entity_group
CREATE TRIGGER undo_entity_group_insert AFTER INSERT ON entity_group
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'entity_group', json_array(NEW.id), NULL,
            json_object('id', NEW.id, 'campaign_id', NEW.campaign_id, 'label', NEW.label, 'category', NEW.category, 'origin', NEW.origin, 'created_at', NEW.created_at));
END;

CREATE TRIGGER undo_entity_group_delete AFTER DELETE ON entity_group
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'entity_group', json_array(OLD.id),
            json_object('id', OLD.id, 'campaign_id', OLD.campaign_id, 'label', OLD.label, 'category', OLD.category, 'origin', OLD.origin, 'created_at', OLD.created_at), NULL);
END;

CREATE TRIGGER undo_entity_group_update AFTER UPDATE ON entity_group
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    -- The old row under its key; if the key itself changed, the new row is logged as a separate insert.
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'entity_group', json_array(OLD.id),
            json_object('id', OLD.id, 'campaign_id', OLD.campaign_id, 'label', OLD.label, 'category', OLD.category, 'origin', OLD.origin, 'created_at', OLD.created_at),
            CASE WHEN json_array(OLD.id) = json_array(NEW.id) THEN json_object('id', NEW.id, 'campaign_id', NEW.campaign_id, 'label', NEW.label, 'category', NEW.category, 'origin', NEW.origin, 'created_at', NEW.created_at) END);
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    SELECT (SELECT capture_action_id FROM undo_state), 'entity_group', json_array(NEW.id), NULL,
           json_object('id', NEW.id, 'campaign_id', NEW.campaign_id, 'label', NEW.label, 'category', NEW.category, 'origin', NEW.origin, 'created_at', NEW.created_at)
     WHERE json_array(OLD.id) <> json_array(NEW.id);
END;

-- scene_battlemap_link
CREATE TRIGGER undo_scene_battlemap_link_insert AFTER INSERT ON scene_battlemap_link
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'scene_battlemap_link', json_array(NEW.id), NULL,
            json_object('id', NEW.id, 'campaign_id', NEW.campaign_id, 'scene_entity_id', NEW.scene_entity_id, 'scene_group_id', NEW.scene_group_id, 'scene_category', NEW.scene_category, 'battlemap_entity_id', NEW.battlemap_entity_id, 'battlemap_group_id', NEW.battlemap_group_id, 'battlemap_category', NEW.battlemap_category, 'origin', NEW.origin, 'created_at', NEW.created_at));
END;

CREATE TRIGGER undo_scene_battlemap_link_delete AFTER DELETE ON scene_battlemap_link
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'scene_battlemap_link', json_array(OLD.id),
            json_object('id', OLD.id, 'campaign_id', OLD.campaign_id, 'scene_entity_id', OLD.scene_entity_id, 'scene_group_id', OLD.scene_group_id, 'scene_category', OLD.scene_category, 'battlemap_entity_id', OLD.battlemap_entity_id, 'battlemap_group_id', OLD.battlemap_group_id, 'battlemap_category', OLD.battlemap_category, 'origin', OLD.origin, 'created_at', OLD.created_at), NULL);
END;

CREATE TRIGGER undo_scene_battlemap_link_update AFTER UPDATE ON scene_battlemap_link
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    -- The old row under its key; if the key itself changed, the new row is logged as a separate insert.
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'scene_battlemap_link', json_array(OLD.id),
            json_object('id', OLD.id, 'campaign_id', OLD.campaign_id, 'scene_entity_id', OLD.scene_entity_id, 'scene_group_id', OLD.scene_group_id, 'scene_category', OLD.scene_category, 'battlemap_entity_id', OLD.battlemap_entity_id, 'battlemap_group_id', OLD.battlemap_group_id, 'battlemap_category', OLD.battlemap_category, 'origin', OLD.origin, 'created_at', OLD.created_at),
            CASE WHEN json_array(OLD.id) = json_array(NEW.id) THEN json_object('id', NEW.id, 'campaign_id', NEW.campaign_id, 'scene_entity_id', NEW.scene_entity_id, 'scene_group_id', NEW.scene_group_id, 'scene_category', NEW.scene_category, 'battlemap_entity_id', NEW.battlemap_entity_id, 'battlemap_group_id', NEW.battlemap_group_id, 'battlemap_category', NEW.battlemap_category, 'origin', NEW.origin, 'created_at', NEW.created_at) END);
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    SELECT (SELECT capture_action_id FROM undo_state), 'scene_battlemap_link', json_array(NEW.id), NULL,
           json_object('id', NEW.id, 'campaign_id', NEW.campaign_id, 'scene_entity_id', NEW.scene_entity_id, 'scene_group_id', NEW.scene_group_id, 'scene_category', NEW.scene_category, 'battlemap_entity_id', NEW.battlemap_entity_id, 'battlemap_group_id', NEW.battlemap_group_id, 'battlemap_category', NEW.battlemap_category, 'origin', NEW.origin, 'created_at', NEW.created_at)
     WHERE json_array(OLD.id) <> json_array(NEW.id);
END;

-- suggestion_rejection
CREATE TRIGGER undo_suggestion_rejection_insert AFTER INSERT ON suggestion_rejection
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'suggestion_rejection', json_array(NEW.kind, NEW.first_entity_id, NEW.second_entity_id), NULL,
            json_object('campaign_id', NEW.campaign_id, 'kind', NEW.kind, 'first_entity_id', NEW.first_entity_id, 'second_entity_id', NEW.second_entity_id, 'rejected_at', NEW.rejected_at));
END;

CREATE TRIGGER undo_suggestion_rejection_delete AFTER DELETE ON suggestion_rejection
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'suggestion_rejection', json_array(OLD.kind, OLD.first_entity_id, OLD.second_entity_id),
            json_object('campaign_id', OLD.campaign_id, 'kind', OLD.kind, 'first_entity_id', OLD.first_entity_id, 'second_entity_id', OLD.second_entity_id, 'rejected_at', OLD.rejected_at), NULL);
END;

CREATE TRIGGER undo_suggestion_rejection_update AFTER UPDATE ON suggestion_rejection
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    -- The old row under its key; if the key itself changed, the new row is logged as a separate insert.
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'suggestion_rejection', json_array(OLD.kind, OLD.first_entity_id, OLD.second_entity_id),
            json_object('campaign_id', OLD.campaign_id, 'kind', OLD.kind, 'first_entity_id', OLD.first_entity_id, 'second_entity_id', OLD.second_entity_id, 'rejected_at', OLD.rejected_at),
            CASE WHEN json_array(OLD.kind, OLD.first_entity_id, OLD.second_entity_id) = json_array(NEW.kind, NEW.first_entity_id, NEW.second_entity_id) THEN json_object('campaign_id', NEW.campaign_id, 'kind', NEW.kind, 'first_entity_id', NEW.first_entity_id, 'second_entity_id', NEW.second_entity_id, 'rejected_at', NEW.rejected_at) END);
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    SELECT (SELECT capture_action_id FROM undo_state), 'suggestion_rejection', json_array(NEW.kind, NEW.first_entity_id, NEW.second_entity_id), NULL,
           json_object('campaign_id', NEW.campaign_id, 'kind', NEW.kind, 'first_entity_id', NEW.first_entity_id, 'second_entity_id', NEW.second_entity_id, 'rejected_at', NEW.rejected_at)
     WHERE json_array(OLD.kind, OLD.first_entity_id, OLD.second_entity_id) <> json_array(NEW.kind, NEW.first_entity_id, NEW.second_entity_id);
END;

-- image_candidate
CREATE TRIGGER undo_image_candidate_insert AFTER INSERT ON image_candidate
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'image_candidate', json_array(NEW.id), NULL,
            json_object('id', NEW.id, 'request_id', NEW.request_id, 'source', NEW.source, 'image_url', NEW.image_url, 'thumbnail_url', NEW.thumbnail_url, 'page_url', NEW.page_url, 'title', NEW.title, 'width', NEW.width, 'height', NEW.height, 'rank', NEW.rank, 'decision', NEW.decision));
END;

CREATE TRIGGER undo_image_candidate_delete AFTER DELETE ON image_candidate
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'image_candidate', json_array(OLD.id),
            json_object('id', OLD.id, 'request_id', OLD.request_id, 'source', OLD.source, 'image_url', OLD.image_url, 'thumbnail_url', OLD.thumbnail_url, 'page_url', OLD.page_url, 'title', OLD.title, 'width', OLD.width, 'height', OLD.height, 'rank', OLD.rank, 'decision', OLD.decision), NULL);
END;

CREATE TRIGGER undo_image_candidate_update AFTER UPDATE ON image_candidate
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    -- The old row under its key; if the key itself changed, the new row is logged as a separate insert.
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'image_candidate', json_array(OLD.id),
            json_object('id', OLD.id, 'request_id', OLD.request_id, 'source', OLD.source, 'image_url', OLD.image_url, 'thumbnail_url', OLD.thumbnail_url, 'page_url', OLD.page_url, 'title', OLD.title, 'width', OLD.width, 'height', OLD.height, 'rank', OLD.rank, 'decision', OLD.decision),
            CASE WHEN json_array(OLD.id) = json_array(NEW.id) THEN json_object('id', NEW.id, 'request_id', NEW.request_id, 'source', NEW.source, 'image_url', NEW.image_url, 'thumbnail_url', NEW.thumbnail_url, 'page_url', NEW.page_url, 'title', NEW.title, 'width', NEW.width, 'height', NEW.height, 'rank', NEW.rank, 'decision', NEW.decision) END);
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    SELECT (SELECT capture_action_id FROM undo_state), 'image_candidate', json_array(NEW.id), NULL,
           json_object('id', NEW.id, 'request_id', NEW.request_id, 'source', NEW.source, 'image_url', NEW.image_url, 'thumbnail_url', NEW.thumbnail_url, 'page_url', NEW.page_url, 'title', NEW.title, 'width', NEW.width, 'height', NEW.height, 'rank', NEW.rank, 'decision', NEW.decision)
     WHERE json_array(OLD.id) <> json_array(NEW.id);
END;

-- image
CREATE TRIGGER undo_image_insert AFTER INSERT ON image
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'image', json_array(NEW.id), NULL,
            json_object('id', NEW.id, 'entity_id', NEW.entity_id, 'candidate_id', NEW.candidate_id, 'file_path', NEW.file_path, 'sha256', NEW.sha256, 'mime_type', NEW.mime_type, 'width', NEW.width, 'height', NEW.height, 'exported_path', NEW.exported_path, 'created_at', NEW.created_at));
END;

CREATE TRIGGER undo_image_delete AFTER DELETE ON image
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'image', json_array(OLD.id),
            json_object('id', OLD.id, 'entity_id', OLD.entity_id, 'candidate_id', OLD.candidate_id, 'file_path', OLD.file_path, 'sha256', OLD.sha256, 'mime_type', OLD.mime_type, 'width', OLD.width, 'height', OLD.height, 'exported_path', OLD.exported_path, 'created_at', OLD.created_at), NULL);
END;

CREATE TRIGGER undo_image_update AFTER UPDATE ON image
WHEN (SELECT capture_action_id FROM undo_state) IS NOT NULL
BEGIN
    -- The old row under its key; if the key itself changed, the new row is logged as a separate insert.
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    VALUES ((SELECT capture_action_id FROM undo_state), 'image', json_array(OLD.id),
            json_object('id', OLD.id, 'entity_id', OLD.entity_id, 'candidate_id', OLD.candidate_id, 'file_path', OLD.file_path, 'sha256', OLD.sha256, 'mime_type', OLD.mime_type, 'width', OLD.width, 'height', OLD.height, 'exported_path', OLD.exported_path, 'created_at', OLD.created_at),
            CASE WHEN json_array(OLD.id) = json_array(NEW.id) THEN json_object('id', NEW.id, 'entity_id', NEW.entity_id, 'candidate_id', NEW.candidate_id, 'file_path', NEW.file_path, 'sha256', NEW.sha256, 'mime_type', NEW.mime_type, 'width', NEW.width, 'height', NEW.height, 'exported_path', NEW.exported_path, 'created_at', NEW.created_at) END);
    INSERT INTO undo_change (action_id, table_name, row_key, before, after)
    SELECT (SELECT capture_action_id FROM undo_state), 'image', json_array(NEW.id), NULL,
           json_object('id', NEW.id, 'entity_id', NEW.entity_id, 'candidate_id', NEW.candidate_id, 'file_path', NEW.file_path, 'sha256', NEW.sha256, 'mime_type', NEW.mime_type, 'width', NEW.width, 'height', NEW.height, 'exported_path', NEW.exported_path, 'created_at', NEW.created_at)
     WHERE json_array(OLD.id) <> json_array(NEW.id);
END;
