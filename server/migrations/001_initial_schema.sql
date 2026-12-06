-- Initial schema for Campaign Image Finder. See SPEC.md section 9.
--
-- Conventions:
--   * Timestamps are ISO-8601 UTC text, e.g. 2026-12-05T18:30:00.000Z.
--   * Fixed sets of values are enforced with CHECK constraints.
--   * Campaign isolation is enforced in the database: by composite foreign keys
--     where a table can carry campaign_id, and by triggers where it can't.

-- ---------------------------------------------------------------------------
-- Campaigns and documents
-- ---------------------------------------------------------------------------

CREATE TABLE campaign (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0),
    -- Folder (inside Foundry's Data folder) that exported images are copied to.
    export_folder TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE document (
    id                 INTEGER PRIMARY KEY,
    campaign_id        INTEGER NOT NULL REFERENCES campaign (id) ON DELETE CASCADE,
    google_file_id     TEXT NOT NULL,
    title              TEXT,
    state              TEXT NOT NULL DEFAULT 'active'
                       CHECK (state IN ('active', 'paused', 'removed', 'unavailable')),
    -- Drive's version and modifiedTime as of the last successful sync; used for the cheap change check.
    last_version       TEXT,
    last_modified_time TEXT,
    last_synced_at     TEXT,
    last_error         TEXT,
    created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (campaign_id, google_file_id),
    -- Lets chunk-level checks reach the campaign through a composite key.
    UNIQUE (id, campaign_id)
);

CREATE TABLE sync_run (
    id               INTEGER PRIMARY KEY,
    document_id      INTEGER NOT NULL REFERENCES document (id) ON DELETE CASCADE,
    started_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    finished_at      TEXT,
    status           TEXT NOT NULL DEFAULT 'running'
                     CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
    doc_version      TEXT,
    chunks_added     INTEGER NOT NULL DEFAULT 0 CHECK (chunks_added >= 0),
    chunks_removed   INTEGER NOT NULL DEFAULT 0 CHECK (chunks_removed >= 0),
    chunks_unchanged INTEGER NOT NULL DEFAULT 0 CHECK (chunks_unchanged >= 0),
    entities_created INTEGER NOT NULL DEFAULT 0 CHECK (entities_created >= 0),
    error            TEXT
);

CREATE INDEX sync_run_by_document ON sync_run (document_id, started_at);

-- One row per paragraph of a doc. Rows are never updated in place when text
-- changes: an edited paragraph is a removed chunk plus an added chunk.
CREATE TABLE chunk (
    id              INTEGER PRIMARY KEY,
    document_id     INTEGER NOT NULL REFERENCES document (id) ON DELETE CASCADE,
    -- SHA-256 of the normalized paragraph text.
    content_hash    TEXT NOT NULL,
    -- Distinguishes identical paragraphs in one doc (e.g. a repeated "[Chorus]").
    occurrence      INTEGER NOT NULL DEFAULT 0 CHECK (occurrence >= 0),
    heading_path    TEXT NOT NULL DEFAULT '',
    text            TEXT NOT NULL,
    position        INTEGER NOT NULL CHECK (position >= 0),
    added_sync_id   INTEGER NOT NULL REFERENCES sync_run (id),
    removed_sync_id INTEGER REFERENCES sync_run (id),
    -- NULL until extraction has processed this chunk. Lets an interrupted sync resume.
    extracted_at    TEXT
);

-- A live (non-removed) paragraph is identified by its hash and occurrence.
CREATE UNIQUE INDEX chunk_live_identity
    ON chunk (document_id, content_hash, occurrence)
    WHERE removed_sync_id IS NULL;

CREATE INDEX chunk_by_document ON chunk (document_id, removed_sync_id, position);

CREATE INDEX chunk_pending_extraction
    ON chunk (document_id)
    WHERE removed_sync_id IS NULL AND extracted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Entities
-- ---------------------------------------------------------------------------

CREATE TABLE entity_group (
    id          INTEGER PRIMARY KEY,
    campaign_id INTEGER NOT NULL REFERENCES campaign (id) ON DELETE CASCADE,
    label       TEXT NOT NULL CHECK (length(trim(label)) > 0),
    category    TEXT NOT NULL
                CHECK (category IN ('portrait', 'creature', 'scene', 'battlemap', 'item')),
    -- 'suggested' if sync created the group, 'manual' if I did.
    origin      TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('suggested', 'manual')),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- Target of the composite foreign keys from entity and scene_battlemap_link.
    UNIQUE (id, campaign_id, category)
);

CREATE TABLE entity (
    id                    INTEGER PRIMARY KEY,
    campaign_id           INTEGER NOT NULL REFERENCES campaign (id) ON DELETE CASCADE,
    category              TEXT NOT NULL
                          CHECK (category IN ('portrait', 'creature', 'scene', 'battlemap', 'item')),
    name                  TEXT NOT NULL CHECK (length(trim(name)) > 0),
    -- The one user-written description that all of this entity's images come from.
    description           TEXT NOT NULL DEFAULT '',
    -- 'orphaned' is deliberately not a status: it is derived (see entity_summary).
    status                TEXT NOT NULL DEFAULT 'new'
                          CHECK (status IN ('new', 'active', 'dismissed')),
    origin                TEXT NOT NULL CHECK (origin IN ('extracted', 'manual')),
    group_id              INTEGER,
    -- How the entity's group membership was last set:
    --   'none'      never grouped or ungrouped by anyone,
    --   'suggested' put in a group by sync,
    --   'manual'    grouped or ungrouped by me. Sync never changes these.
    group_source          TEXT NOT NULL DEFAULT 'none'
                          CHECK (group_source IN ('none', 'suggested', 'manual')),
    -- A hint shown in the UI when resolution wasn't sure; cleared on merge or dismissal.
    possible_duplicate_of INTEGER REFERENCES entity (id) ON DELETE SET NULL,
    created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (id, campaign_id),
    UNIQUE (id, campaign_id, category),
    CHECK ((group_source = 'none' AND group_id IS NULL)
        OR (group_source = 'suggested' AND group_id IS NOT NULL)
        OR group_source = 'manual'),
    -- A group member must be in the same campaign and category as its group.
    -- Changing a group's category cascades to all of its versions.
    FOREIGN KEY (group_id, campaign_id, category)
        REFERENCES entity_group (id, campaign_id, category) ON UPDATE CASCADE
);

CREATE INDEX entity_tab_list ON entity (campaign_id, category, status);
CREATE INDEX entity_by_group ON entity (group_id) WHERE group_id IS NOT NULL;

-- Deleting a group ungroups its members (ON DELETE SET NULL can't be used on
-- the composite key because it would also null campaign_id and category).
-- Members that sync had grouped go back to 'none'; manual ones stay 'manual'.
CREATE TRIGGER entity_group_ungroup_before_delete
BEFORE DELETE ON entity_group
BEGIN
    UPDATE entity
       SET group_id = NULL,
           group_source = CASE group_source WHEN 'suggested' THEN 'none' ELSE group_source END
     WHERE group_id = OLD.id;
END;

CREATE TRIGGER entity_touch_updated_at
AFTER UPDATE ON entity
WHEN NEW.updated_at IS OLD.updated_at
BEGIN
    UPDATE entity
       SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = NEW.id;
END;

-- Every name an entity goes by, including its own current name.
CREATE TABLE entity_alias (
    entity_id  INTEGER NOT NULL REFERENCES entity (id) ON DELETE CASCADE,
    alias      TEXT NOT NULL CHECK (length(trim(alias)) > 0),
    -- Lowercased, accents and punctuation stripped, leading "the" removed (done in app code).
    normalized TEXT NOT NULL CHECK (length(normalized) > 0),
    PRIMARY KEY (entity_id, normalized)
) WITHOUT ROWID;

CREATE INDEX entity_alias_by_normalized ON entity_alias (normalized);

-- A place in a chunk where an entity is mentioned.
CREATE TABLE mention (
    id               INTEGER PRIMARY KEY,
    entity_id        INTEGER NOT NULL REFERENCES entity (id) ON DELETE CASCADE,
    chunk_id         INTEGER NOT NULL REFERENCES chunk (id) ON DELETE CASCADE,
    -- The name as written in the doc, e.g. "the Grovekeeper".
    surface_text     TEXT NOT NULL,
    -- Appearance details quoted from the doc, used to pre-fill descriptions.
    appearance_notes TEXT NOT NULL DEFAULT '',
    UNIQUE (entity_id, chunk_id, surface_text)
);

CREATE INDEX mention_by_chunk ON mention (chunk_id);

-- A mention's entity and chunk must belong to the same campaign. The chunk
-- side is two joins away, so this needs triggers rather than a foreign key.
CREATE TRIGGER mention_same_campaign_insert
BEFORE INSERT ON mention
WHEN (SELECT campaign_id FROM entity WHERE id = NEW.entity_id)
     IS NOT (SELECT d.campaign_id
               FROM chunk c JOIN document d ON d.id = c.document_id
              WHERE c.id = NEW.chunk_id)
BEGIN
    SELECT RAISE(ABORT, 'mention: entity and chunk belong to different campaigns');
END;

CREATE TRIGGER mention_same_campaign_update
BEFORE UPDATE OF entity_id, chunk_id ON mention
WHEN (SELECT campaign_id FROM entity WHERE id = NEW.entity_id)
     IS NOT (SELECT d.campaign_id
               FROM chunk c JOIN document d ON d.id = c.document_id
              WHERE c.id = NEW.chunk_id)
BEGIN
    SELECT RAISE(ABORT, 'mention: entity and chunk belong to different campaigns');
END;

-- Links scenes to battlemaps. Each end is an "exclusive arc": it points at
-- either a single entity or a whole group, never both and never neither. That
-- covers entity <-> entity, group <-> group and mixed links in one table.
--
-- The category columns are fixed by CHECK and included in every composite
-- foreign key, so the database itself rejects anything but scene -> battlemap,
-- and anything that crosses campaigns. A composite foreign key with a NULL
-- column isn't enforced, so only the arc that's in use gets checked.
CREATE TABLE scene_battlemap_link (
    id                  INTEGER PRIMARY KEY,
    campaign_id         INTEGER NOT NULL REFERENCES campaign (id) ON DELETE CASCADE,
    scene_entity_id     INTEGER,
    scene_group_id      INTEGER,
    scene_category      TEXT NOT NULL DEFAULT 'scene' CHECK (scene_category = 'scene'),
    battlemap_entity_id INTEGER,
    battlemap_group_id  INTEGER,
    battlemap_category  TEXT NOT NULL DEFAULT 'battlemap' CHECK (battlemap_category = 'battlemap'),
    origin              TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('suggested', 'manual')),
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK ((scene_entity_id IS NULL) <> (scene_group_id IS NULL)),
    CHECK ((battlemap_entity_id IS NULL) <> (battlemap_group_id IS NULL)),
    FOREIGN KEY (scene_entity_id, campaign_id, scene_category)
        REFERENCES entity (id, campaign_id, category) ON DELETE CASCADE,
    FOREIGN KEY (scene_group_id, campaign_id, scene_category)
        REFERENCES entity_group (id, campaign_id, category) ON DELETE CASCADE,
    FOREIGN KEY (battlemap_entity_id, campaign_id, battlemap_category)
        REFERENCES entity (id, campaign_id, category) ON DELETE CASCADE,
    FOREIGN KEY (battlemap_group_id, campaign_id, battlemap_category)
        REFERENCES entity_group (id, campaign_id, category) ON DELETE CASCADE
);

-- NULLs never collide in a UNIQUE index, so uniqueness is enforced on
-- expressions that turn the unused arc into 0 (ids start at 1).
CREATE UNIQUE INDEX scene_battlemap_link_unique ON scene_battlemap_link (
    ifnull(scene_entity_id, 0), ifnull(scene_group_id, 0),
    ifnull(battlemap_entity_id, 0), ifnull(battlemap_group_id, 0)
);

CREATE INDEX scene_battlemap_link_by_scene_entity
    ON scene_battlemap_link (scene_entity_id) WHERE scene_entity_id IS NOT NULL;
CREATE INDEX scene_battlemap_link_by_scene_group
    ON scene_battlemap_link (scene_group_id) WHERE scene_group_id IS NOT NULL;
CREATE INDEX scene_battlemap_link_by_battlemap_entity
    ON scene_battlemap_link (battlemap_entity_id) WHERE battlemap_entity_id IS NOT NULL;
CREATE INDEX scene_battlemap_link_by_battlemap_group
    ON scene_battlemap_link (battlemap_group_id) WHERE battlemap_group_id IS NOT NULL;

-- Suggestions I've undone, so sync doesn't make them again.
--   kind 'group': these two entities aren't versions of each other
--                 (stored with the smaller id first, so the pair is unordered).
--   kind 'link':  this scene (first) shouldn't link to this battlemap (second).
CREATE TABLE suggestion_rejection (
    campaign_id      INTEGER NOT NULL,
    kind             TEXT NOT NULL CHECK (kind IN ('group', 'link')),
    first_entity_id  INTEGER NOT NULL,
    second_entity_id INTEGER NOT NULL,
    rejected_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (kind, first_entity_id, second_entity_id),
    CHECK (first_entity_id <> second_entity_id),
    CHECK (kind <> 'group' OR first_entity_id < second_entity_id),
    FOREIGN KEY (first_entity_id, campaign_id) REFERENCES entity (id, campaign_id) ON DELETE CASCADE,
    FOREIGN KEY (second_entity_id, campaign_id) REFERENCES entity (id, campaign_id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE INDEX suggestion_rejection_by_second ON suggestion_rejection (second_entity_id);

-- ---------------------------------------------------------------------------
-- Images
-- ---------------------------------------------------------------------------

CREATE TABLE image_request (
    id                   INTEGER PRIMARY KEY,
    entity_id            INTEGER NOT NULL REFERENCES entity (id) ON DELETE CASCADE,
    kind                 TEXT NOT NULL CHECK (kind IN ('search', 'generate')),
    -- Copy of the entity's description at request time.
    description_snapshot TEXT NOT NULL,
    -- JSON array of the search queries (or the generation prompt) actually used.
    queries              TEXT NOT NULL CHECK (json_valid(queries) AND json_type(queries) = 'array'),
    created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX image_request_by_entity ON image_request (entity_id, created_at);

CREATE TABLE image_candidate (
    id            INTEGER PRIMARY KEY,
    request_id    INTEGER NOT NULL REFERENCES image_request (id) ON DELETE CASCADE,
    source        TEXT NOT NULL CHECK (source IN ('brave', 'openverse', 'generated')),
    image_url     TEXT NOT NULL,
    thumbnail_url TEXT,
    page_url      TEXT,
    title         TEXT,
    width         INTEGER CHECK (width > 0),
    height        INTEGER CHECK (height > 0),
    rank          INTEGER NOT NULL CHECK (rank >= 0),
    decision      TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'kept', 'rejected')),
    UNIQUE (request_id, image_url)
);

CREATE TABLE image (
    id            INTEGER PRIMARY KEY,
    entity_id     INTEGER NOT NULL REFERENCES entity (id) ON DELETE CASCADE,
    candidate_id  INTEGER UNIQUE REFERENCES image_candidate (id) ON DELETE SET NULL,
    -- Relative to the app's data folder.
    file_path     TEXT NOT NULL UNIQUE,
    sha256        TEXT NOT NULL,
    mime_type     TEXT NOT NULL,
    width         INTEGER CHECK (width > 0),
    height        INTEGER CHECK (height > 0),
    -- Where the file was last copied in Foundry's Data folder, if exported.
    exported_path TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- The same file is never stored twice for one entity.
    UNIQUE (entity_id, sha256)
);

-- ---------------------------------------------------------------------------
-- Derived views
-- ---------------------------------------------------------------------------

-- One row per entity with the derived values the tab lists sort and filter on.
-- Only mentions in live (non-removed) chunks count.
CREATE VIEW entity_summary AS
SELECT e.id,
       e.campaign_id,
       e.category,
       e.name,
       e.description,
       e.status,
       e.origin,
       e.group_id,
       e.possible_duplicate_of,
       e.created_at,
       e.updated_at,
       COUNT(c.id) AS live_mention_count,
       (e.origin = 'extracted' AND COUNT(c.id) = 0) AS is_orphaned,
       -- Sortable "first appearance": earliest doc (by id), then earliest position in it.
       MIN(printf('%010d:%010d', c.document_id, c.position)) AS first_appearance,
       (SELECT COUNT(*) FROM image i WHERE i.entity_id = e.id) AS image_count
  FROM entity e
  LEFT JOIN mention m ON m.entity_id = e.id
  LEFT JOIN chunk c ON c.id = m.chunk_id AND c.removed_sync_id IS NULL
 GROUP BY e.id;

-- Every (scene entity, battlemap entity) pair a link connects, with group ends
-- expanded to their current members. One link can produce several pairs, and
-- one pair can come from several links (e.g. a direct link and a group link).
CREATE VIEW linked_entity_pair AS
SELECT l.id     AS link_id,
       l.campaign_id,
       l.origin,
       s.id     AS scene_id,
       b.id     AS battlemap_id,
       (l.scene_group_id IS NOT NULL OR l.battlemap_group_id IS NOT NULL) AS via_group
  FROM scene_battlemap_link l
  JOIN entity s
    ON (l.scene_entity_id IS NOT NULL AND s.id = l.scene_entity_id)
    OR (l.scene_group_id IS NOT NULL AND s.group_id = l.scene_group_id)
  JOIN entity b
    ON (l.battlemap_entity_id IS NOT NULL AND b.id = l.battlemap_entity_id)
    OR (l.battlemap_group_id IS NOT NULL AND b.group_id = l.battlemap_group_id);
