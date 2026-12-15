# Spec: Campaign Image Finder

**Status:** Final, 12/10/2026. Drafted 12/5 and kept up to date as the design changed during the build; section 12 compares the plan with how it went. **Due:** Thursday 12/10/2026, 11:59 PM MT.

## 1. Summary

A local app that reads my D&D campaign notes from Google Docs and finds everything that could use an image: characters, creatures, places, encounter sites and items. It lists them by category. When I choose to, I can edit/add to a description for an entry, and have the app find images for it (web search now, AI generation later). I pick the ones I want, and the app saves them for later use in FoundryVTT.

The hard parts are the data model and sync. The docs keep growing, and the app has to keep its entity list current without redoing work or overwriting my corrections.

## 2. Scope

**In scope (this week)**
- Separate campaigns, each made up of one or more Google Docs, with entities and images kept apart between campaigns.
- Add, pause and remove synced docs.
- Sync docs, processing only what changed.
- AI extraction of image-worthy entities from changed text.
- Browse entities by category, with sorting, groups and scene ↔ battlemap links.
- Fix extraction mistakes: merge, group, dismiss, recategorize and add manually.
- Write a description, run an image search, choose images and save them locally.
- Bulk export and import of descriptions as a CSV file, to write many descriptions at once in a spreadsheet or editor.
- Batch image search: run searches for many entities with one button, then review the results entity by entity.
- Copy chosen images into Foundry's `Data` folder.

Everything above was built. None of the stretch items below were reached.

**Later (stretch)**
- AI image generation from the description, through any provider (each one a new image source behind the existing interface).
- A desktop window (Electron) around the same app.
- A real FoundryVTT module.

**Future ideas from collaboration** (12/10 demo with a fellow DM; details and feasibility in [COLLABORATION.md](COLLABORATION.md))
- Hosting the app, with accounts, so it works for other people and on phones.
- Starting image searches automatically for new entries after a sync, with a cap on cost.
- Learning image preferences from what I keep and reject.
- Custom entity categories per campaign.
- Exports for other virtual tabletops, such as Fantasy Grounds and Roll20.

**Out of scope**
- Multiple users, hosting and accounts.
- License tracking (personal home use only).
- Audio.

## 3. Environment

- Runs on my Mac. I'm the only user.
- A Node + TypeScript backend serves a browser UI on `localhost`. The database and image files are local.
- External services: Google Docs/Drive API (read only), Claude API (extraction and query writing), Brave Search API (images), Openverse API (images, off by default; section 8). Later, an image generation API.

## 4. Workflow

0. **Set up a campaign** (once): create a campaign such as "Myridia" and add its doc or docs by pasting each doc's URL. Docs can be added, paused (auto-sync off) or made active again, or removed later (section 6.1). Everything below happens inside the selected campaign.
1. **Sync** runs when the app starts, when I click *Sync now*, when a paused doc's auto-sync is resumed, and automatically while the app is open and at least one doc is active. The auto-sync interval is a campaign setting (`auto_sync_minutes`, 5 by default, 1 to 1440), set in the Docs dialog or in campaign settings, and is counted from the end of the latest sync, so a manual *Sync now* restarts the wait. If the browser delayed the timer (a background tab, a sleeping computer), an overdue auto-sync runs on returning to the tab. With no active docs, automatic sync is off. Being *in sync* means the last check succeeded, whether or not it found changes. Every doc the campaign has a link to is *tracked*. A tracked doc is **active** while it's auto-synced and **paused** once its auto-sync is paused (stored state `paused`; section 6.1). Automatic sync and plain *Sync now* only check active docs. While any doc is paused, *Sync now* turns into a split button whose menu can also **sync all docs, including paused ones**; that syncs each paused doc once and leaves it paused. The toolbar shows how many docs are active and paused, when the app was last in sync with **every** doc (the oldest `last_synced_at`), and, when some docs are active and others paused, a separate note for when the active docs alone were all in sync. Tooltips show what the last check found, when updates last came in, and when the next auto-sync is due. New entities show up in their tabs marked **new**. The app never prompts me for anything.
2. **Browse** the five tabs: *Portraits, Creatures, Scenes, Battlemaps, Items*. The Up and Down arrow keys step through the list and open each row, including group headers and the versions of expanded groups. The campaign overview sits in that loop between the last row and the first: Down from the last row and Up from the first go to it, and from it Down opens the first row and Up the last. Left and Right switch tabs, wrapping around at either end. Stepping through entries swaps the detail pane's content in place once the next entry has loaded, rather than rebuilding it, so it doesn't flash. **Several entries** can be picked at once: drag across them, Shift-click for a range from the last clicked entry, or Cmd-click to add or remove one (Escape lets go). The detail pane then shows a short summary of each (status, description or draft, notes from the doc, a few kept images), with actions for all of them: mark reviewed, find images, dismiss, and restore. Each is one undo step. Entries can be sorted by name, by mention count, by first appearance in the doc, or by recently added, and filtered by status or "has images." The default view hides dismissed and orphaned entries. A view switch with counts, such as *Orphaned (3) · Dismissed (12) · All*, shows them, and from there I can restore or permanently delete an entry.
3. **Review** an entity when I choose. *Mark reviewed* (or the R key) clears its **new** badge, and so does any edit. To acknowledge many at once, the list offers *Mark N new as reviewed* for the new entries in the current view and search. Its page shows the mentions (doc excerpts) and any appearance details the extraction found. From there I can rename, recategorize, dismiss, merge it with another entity, put it in a group, or link a scene to a battlemap.
4. **Describe** the entity. It has one description, which I write. The app may pre-fill it from appearance details in the doc. Text I type is a **draft** until I save it with *Save description* or Cmd+S: a pause in typing stores the draft (`DESCRIPTION_DRAFT`), so it survives moving to other entries and reloading, and entries with one show a dashed **draft** badge in the list. *Discard changes* drops it. A draft isn't an edit: it doesn't change the entry's `updated_at` and isn't part of undo history, while saving is an undoable step that also clears the draft. The group view works the same way per version, and Cmd+S there saves every changed version.
   - **In bulk:** export the current tab (or a selection) as a CSV with id, category, name, aliases, the doc's appearance notes and the description. I fill in descriptions in a spreadsheet or editor, then import the file. Import only changes descriptions, matched by id. A preview shows what would change; then I either **stage** the changes as drafts, to review and save entry by entry, or **save them all now** (one undoable step). It reports how many were updated, unchanged or skipped. A row is skipped if that entity was edited in the app after the export, so neither copy silently overwrites the other.
5. **Find images.** The app turns the description into 2–3 search queries, which I can edit. A search uses the text in the description box at that moment, even if it isn't saved, and records that text with the search so its results always show what they were based on. An empty box falls back to the doc's appearance notes; batch searches use the saved description. It runs them against Brave (and Openverse, if turned on) and shows one combined grid with duplicates removed.
   - **In bulk:** pick entries (or use "everything in this tab without images", or the overview's *Ready for images*) and press one button. A dialog shows the estimated number of API calls and what each search starts from: the saved description, an unsaved **draft** instead when there is one (on by default), and the notes pulled from the doc when there's no description (off by default). Entries with nothing to search from are skipped. The searches then run one after another in the background with a progress count, and the results wait on each entry for review. *Ready for images* lists entries with a saved description or a draft and no images.
6. **Choose.** Images I keep are downloaded and attached to the entity. I can mark the rest as rejected or just ignore them.
7. **Export.** The app copies an entity's kept images into Foundry's `Data` folder under `campaign-images/<category>/`.

## 5. Concepts and rules

| Concept | Rule |
|---|---|
| **Campaign** | A separate space with its own docs, entities, groups, links and images. Nothing is shared between campaigns: merges, groups and links only work within one campaign, and alias matching only looks in the current campaign. |
| **Document** | A synced Google Doc. It belongs to exactly one campaign, and a campaign can have many docs. |
| **Entity** | Something that needs an image. It has exactly one category, a name, aliases, one description, a status and an origin. |
| **Category** | One of portrait, creature, scene, battlemap or item. **Portrait:** a unique individual, named or singled out, of any shape (people, but also a named dragon, treant, construct, god or companion animal). **Creature:** a general variety rather than an individual (sea hags, skulks, frost giants), including a group of a kind. Scenes and battlemaps are separate entities. |
| **Status** | Stored values: `new` (not yet reviewed), `active` (reviewed) and `dismissed`. **Orphaned** is not stored. It's derived: an extracted entity with no mentions left in the current doc text. |
| **Origin** | `extracted` (found by sync) or `manual` (I added it). Manual entities are never orphaned. |
| **Alias** | Another name for the same entity, e.g. "Grover" and "the Grovekeeper." Aliases are used to match new mentions to existing entities. |
| **Merge** | "These are the same thing." The absorbed entity's name becomes an alias, and its mentions and images move over. It runs as one transaction. |
| **Group** | "These are different versions of one thing," e.g. Curtis and Uramaz, or a scene in four seasons. A group has a shared label and one category, and the UI shows it as an expandable row. Each version keeps its own description and images. A group can be opened on its own to rename it, change every version's category, add or remove versions, or link the whole group. Groups I make or edit stay until I delete them, even when empty. Groups sync suggested dissolve when fewer than two versions remain. Deleting a group keeps its members as separate entries and records their pairings as rejected. |
| **Dismiss** | Hides an entity without deleting it. If sync finds new mentions of it later, they attach to it and it stays dismissed, so it doesn't come back. Restoring it makes it `active` again. |
| **Delete** | Permanently removes an entity, along with its aliases, mentions, links and images (including the image files). Unlike dismiss, a later mention of the same name creates a new entity. Offered in the Orphaned and Dismissed views and for manual entities. |
| **Suggested groups and links** | Sync may group entities as versions of each other, or link a scene to a battlemap, when the doc makes the connection clear. These are applied automatically and marked *suggested* in the UI. **Keep** accepts one (a group, one version's membership, or a link), which makes it as good as made by hand: the badge goes away, and a kept group no longer dissolves on its own. If I remove one, the app records a rejection so it isn't suggested again. Suggestions never override my changes: an entity I've grouped or ungrouped by hand is never regrouped. Merges are only ever suggested ("possible duplicate"), never applied, because they're hard to undo. |
| **Scene ↔ battlemap link** | Connects scenes to battlemaps. Each end is either a single entity or a whole group, so a link can be entity ↔ entity (winter scene ↔ snowy map), group ↔ group (all Ravenscrest seasons ↔ all courtyard maps), or mixed (the Wreck ↔ its day and night deck maps). A group end covers every current member, including versions added later. |
| **Image** | Belongs to exactly one entity. |
| **Image request** | Saves a copy of the description and queries used, so older images still show what produced them after the description changes. |

## 6. Sync design

The goal is to do the minimum work each time and keep results stable. Re-extracting the whole doc on every sync would be affordable, but the AI would return slightly different entities each time, and my corrections would end up attached to records that keep changing. So the app processes only what changed.

1. **Change check.** A Drive `files.get` request returns `modifiedTime` and the version for each tracked doc. If nothing changed, sync stops there.
2. **Fetch.** A Docs API `documents.get` request returns structured paragraphs with heading styles and text formatting. Strikethrough text is dropped, and empty paragraphs are skipped.
3. **Chunk.** Each paragraph becomes a chunk, which records:
   - the **heading path** it sits under (e.g. "Chapter 3: Adoras Adventures"),
   - its position in the doc,
   - a **content hash** of its normalized text, plus an occurrence number so that identical paragraphs (like a repeated `[Chorus]`) stay distinct.
4. **Diff.** Compare the new chunk hashes with the stored, non-removed chunks for that doc:
   - *Unchanged:* update the position only. No AI call.
   - *New:* insert it and queue it for extraction.
   - *Gone:* mark it removed (soft delete). Its mentions stop counting, which is how entities become orphaned.

   An edited paragraph counts as one removal plus one addition. Entity identity lives in the Entity and Alias tables, not in chunks, so the re-extracted mention reattaches to the same entity.
5. **Extract.** Queued chunks are sent to Claude in batches. Each batch includes context-only neighbor paragraphs and the heading path. A short line like "Adoras" means little on its own, but it does under "Cities:". The prompt also includes the current entity roster (id, category, name and aliases), so Claude can return either an existing entity id or a new entity proposal.
6. **Resolve.** The code validates each result:
   - An existing id, or an exact alias match within the category, attaches the mention.
   - A close but uncertain name match creates a new entity flagged as a possible duplicate of the existing one.
   - Anything else creates a new entity with status `new`.
7. **Suggest relationships.** The extraction output can also say that a mention is a version of another entity ("Uramaz is what Curtis became") or that a battlemap belongs to a scene ("the main deck of the Wreck"). The code applies these as suggested groups and links (section 5), unless:
   - one side was grouped or ungrouped by hand, or
   - the same pair was rejected before.
8. **Record.** A SyncRun row records the counts (chunks added, removed, unchanged; entities created) and any error.

**Transactions.** Sync never keeps a transaction open while waiting on Google or Claude:
- The chunk diff (steps 3–4) is written in one short transaction, so the doc's chunks always match one version of the doc.
- Each extraction batch's results (steps 5–7) are written in their own short transaction, and that transaction also sets those chunks' `extracted_at`.
- If sync fails partway, everything already saved stays. The next sync skips the diff if the doc hasn't changed, and picks up the chunks whose `extracted_at` is still NULL.

**Not handled in v1:** moving a paragraph without editing it counts as unchanged, which is correct. Splitting or joining paragraphs counts as edits.

Extraction and resolution run per campaign: the entity list sent to Claude only includes that campaign's entities. So if one doc in a campaign mentions an entity that another doc in the same campaign introduced, both mentions attach to the same entity.

### 6.1 Document lifecycle

| Action | What happens |
|---|---|
| **Add** | Paste a doc URL into a campaign. The app checks that it can read the doc, stores it as `active`, and runs a first sync, which extracts every chunk. If the doc was removed from this campaign before, it's reactivated rather than added twice. |
| **Pause auto-sync** | The doc is **paused**: state becomes `paused`. Automatic sync and plain *Sync now* skip it. Its chunks, mentions and entities are kept as they are. *Sync all docs, including paused* still syncs it once, and it stays paused afterward; if it can't be read then, the error is recorded but it stays paused. |
| **Resume auto-sync** | The doc is **active** again: state returns to `active`, and it syncs right away to pick up whatever changed while it was paused. |
| **Remove** | State becomes `removed`. A final sync run marks all its chunks removed, so entities that only this doc mentioned become orphaned. **My work is never deleted:** entities with a description, images, a group, links or manual edits stay. An optional checkbox also deletes the doc's untouched entities (still `new`, no description, no images). |
| **Unavailable** | (Still active for auto-sync.) The doc was deleted in Drive or access was lost. Sync records the error, sets the state to `unavailable`, and changes nothing else. Fixing access and syncing again sets it back to `active`. |

Moving a doc to another campaign isn't supported in v1. Remove it and add it to the other campaign.

**Shared docs across campaigns (not in v1):** a lore doc used by two campaigns would need a many-to-many link between campaigns and docs, with mentions stored per campaign. The schema can be extended this way later.

## 7. AI usage in the app

| Task | Model | Notes |
|---|---|---|
| Entity extraction | Claude Opus 5.5 (`claude-opus-5-5`) | Structured output with a JSON schema for each mention: category, name, existing entity id or null, appearance details quoted from the text, and the chunk id. |
| Search query writing | Claude Opus 5.5 | Turns a description into 2–3 image search queries. |
| Image generation (stretch) | Not chosen yet | Claude doesn't generate images, so this needs a separate provider. |

**Cost:** the whole doc is about 16k tokens today, so the first full extraction costs well under a dollar. Incremental syncs and query writing cost cents.

**Opus vs. Haiku (tried during phase 3):** Claude Haiku 5.5 found capitalized names well but missed passing references to things that weren't capitalized, took longer because it spent many more tokens reasoning, and couldn't pull accurate appearance details. So extraction stays on Opus. The model is still a setting (`EXTRACTION_MODEL` in `.env`), and using different models for different tasks is an option later.

## 8. Image sources

| Source | Notes |
|---|---|
| **Brave Search API (images)** | General web image search. About $5 per 1,000 requests, and the $5 monthly credit covers personal use. Needs a card on file. Brave's terms limit storing search results, so the app keeps only the images I choose, for personal use. |
| **Openverse API** | Free Creative Commons images, limited to illustrations and digitized art. Thin on fantasy art, and in practice its results were mostly clutter, so it's **off by default**. The `OPENVERSE` setting in `.env` turns it back on: `on` for scenes and items (where it was used before), `all` for every category, or a list such as `scene,item,battlemap`. |
| Google Custom Search | **Not usable.** It's closed to new customers and shuts down on 1/1/2027. |
| Generation (stretch) | Expected to be the main source for specific NPC portraits, which web search rarely finds. |

## 9. Data model

```mermaid
erDiagram
    CAMPAIGN ||--o{ DOCUMENT : "made of"
    CAMPAIGN ||--o{ ENTITY : contains
    CAMPAIGN ||--o{ ENTITY_GROUP : contains
    DOCUMENT ||--o{ SYNC_RUN : "synced by"
    DOCUMENT ||--o{ CHUNK : contains
    CHUNK ||--o{ MENTION : contains
    ENTITY ||--o{ MENTION : "mentioned in"
    ENTITY ||--o{ ENTITY_ALIAS : "known as"
    ENTITY_GROUP |o--o{ ENTITY : "has versions"
    ENTITY |o--o{ SCENE_BATTLEMAP_LINK : "scene end"
    ENTITY_GROUP |o--o{ SCENE_BATTLEMAP_LINK : "scene end"
    ENTITY |o--o{ SCENE_BATTLEMAP_LINK : "battlemap end"
    ENTITY_GROUP |o--o{ SCENE_BATTLEMAP_LINK : "battlemap end"
    ENTITY ||--o{ IMAGE_REQUEST : "searched for"
    IMAGE_REQUEST ||--o{ IMAGE_CANDIDATE : returns
    ENTITY ||--o{ IMAGE : owns
    IMAGE_CANDIDATE |o--o| IMAGE : "kept as"
    ENTITY ||--o{ SUGGESTION_REJECTION : "rejected pair"
    CAMPAIGN ||--o{ UNDO_ACTION : "edit history"
    ENTITY ||--o| DESCRIPTION_DRAFT : "unsaved text"
    UNDO_ACTION ||--o{ UNDO_CHANGE : "rows touched"

    CAMPAIGN {
        int id PK
        text name UK
        text export_folder
        int auto_sync_minutes
        text created_at
    }
    DOCUMENT {
        int id PK
        int campaign_id FK
        text google_file_id
        text title
        text state
        text last_version
        text last_modified_time
        text last_error
    }
    SYNC_RUN {
        int id PK
        int document_id FK
        text started_at
        text finished_at
        text status
        int chunks_added
        int chunks_removed
        int entities_created
        text error
    }
    CHUNK {
        int id PK
        int document_id FK
        text content_hash
        int occurrence
        text heading_path
        text text
        int position
        int added_sync_id FK
        int removed_sync_id FK
        text extracted_at
    }
    ENTITY {
        int id PK
        int campaign_id FK
        text category
        text name
        text description
        text status
        text origin
        int group_id FK
        text group_source
        int possible_duplicate_of FK
        text created_at
        text updated_at
    }
    ENTITY_ALIAS {
        int entity_id FK
        text alias
        text normalized
    }
    MENTION {
        int id PK
        int entity_id FK
        int chunk_id FK
        text surface_text
        text appearance_notes
    }
    ENTITY_GROUP {
        int id PK
        int campaign_id FK
        text label
        text category
        text origin
    }
    SCENE_BATTLEMAP_LINK {
        int id PK
        int campaign_id FK
        int scene_entity_id FK
        int scene_group_id FK
        int battlemap_entity_id FK
        int battlemap_group_id FK
        text origin
    }
    SUGGESTION_REJECTION {
        int campaign_id FK
        text kind
        int first_entity_id FK
        int second_entity_id FK
        text rejected_at
    }
    IMAGE_REQUEST {
        int id PK
        int entity_id FK
        text kind
        text description_snapshot
        text queries
        text created_at
    }
    IMAGE_CANDIDATE {
        int id PK
        int request_id FK
        text source
        text image_url
        text page_url
        int width
        int height
        int rank
        text decision
    }
    IMAGE {
        int id PK
        int entity_id FK
        int candidate_id FK
        text file_path
        text sha256
        int width
        int height
        text exported_path
        text created_at
    }
    DESCRIPTION_DRAFT {
        int entity_id PK
        text text
        text updated_at
    }
    UNDO_ACTION {
        int id PK
        int campaign_id FK
        text label
        text created_at
        int undone
    }
    UNDO_CHANGE {
        int id PK
        int action_id FK
        text table_name
        text row_key
        text before
        text after
    }
```

`UNDO_STATE` (not drawn) is a single row saying which action is being recorded, if any, and whether an undo or redo is putting rows back.

**Constraints and indexes**
- `DOCUMENT`: unique `(campaign_id, google_file_id)`. `state` is limited to `active`, `paused`, `removed` or `unavailable` with a `CHECK` constraint.
- **Campaign isolation:** groups, links and merges must keep both sides in the same campaign.
  - Group membership: `ENTITY (group_id, campaign_id, category)` is a composite foreign key to `ENTITY_GROUP (id, campaign_id, category)`. The database rejects a member from another campaign or category, and changing a group's category cascades to its members.
  - Links: `SCENE_BATTLEMAP_LINK` stores `campaign_id` plus fixed category columns (`CHECK = 'scene'` / `'battlemap'`) inside composite foreign keys to `ENTITY (id, campaign_id, category)` and `ENTITY_GROUP (id, campaign_id, category)`.
  - Mentions: the chunk's campaign is two joins away (chunk → document → campaign), so triggers check that a mention's entity and chunk share a campaign.
  - Merges are checked in application code inside the merge transaction.
- `ENTITY`: indexed on `(campaign_id, category, status)` for the tab lists.
- `CHUNK`: unique `(document_id, content_hash, occurrence)` among rows where `removed_sync_id IS NULL`, as a partial unique index. Also indexed on `(document_id, removed_sync_id)`.
- `ENTITY_ALIAS`: primary key `(entity_id, normalized)`. Resolution looks up aliases by `normalized` within one campaign through a join on `ENTITY`, so `normalized` is indexed. The entity's own name is stored as an alias too, so lookups only need one table.
- `ENTITY.category`, `ENTITY.status` and `ENTITY.origin` are limited to fixed values with `CHECK` constraints.
- `SCENE_BATTLEMAP_LINK` is an **exclusive arc**:
  - `CHECK`s require exactly one of `scene_entity_id` / `scene_group_id`, and exactly one of `battlemap_entity_id` / `battlemap_group_id`.
  - A composite foreign key with a NULL column isn't enforced, so only the arc in use is checked.
  - Uniqueness is a unique index on `ifnull(column, 0)` for all four ends, since NULLs never collide in a plain unique index.
  - Each end column has a partial index.
  - Deleting an entity or group deletes the links at that end.
  - The `linked_entity_pair` view expands group ends into (scene entity, battlemap entity) pairs for the UI.
- `ENTITY_GROUP`: deleting a group ungroups its members (a trigger, since `ON DELETE SET NULL` would also null the member's campaign and category).
- `IMAGE.sha256` is indexed so the same file isn't downloaded twice for one entity.
- **Suggestion provenance:**
  - `ENTITY_GROUP.origin` and `SCENE_BATTLEMAP_LINK.origin` are `suggested` or `manual`.
  - `ENTITY.group_source` is `none` (never grouped), `suggested` (grouped by sync, so it must have a group) or `manual` (grouped *or ungrouped* by me, which sync never changes).
  - Deleting a group resets `suggested` members to `none`.
- `SUGGESTION_REJECTION`: primary key `(kind, first_entity_id, second_entity_id)`, with `kind` either `group` or `link`.
  - For `group`, a `CHECK` requires the smaller id first, so (a, b) and (b, a) are the same rejection.
  - Composite foreign keys keep both entities in the rejection's campaign.
  - Rows are deleted along with either entity.
- **Orphaned (derived):** `origin = 'extracted'` and no mention in a chunk where `removed_sync_id IS NULL`. This is a query or view, not a stored column.
- **Undo history** (section 9.1): `UNDO_CHANGE.row_key` is the row's primary key as a JSON array, and `before` / `after` are the whole row as JSON objects (NULL for an insert's before or a delete's after); `CHECK`s require valid JSON and at least one of the two. `UNDO_ACTION` is indexed on `(campaign_id, undone, id)` and `UNDO_CHANGE` on `(action_id, id)`; both cascade away with their campaign.

### 9.1 Undo and redo

Cmd+Z undoes my latest edit in the current campaign and Cmd+Shift+Z redoes it (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y elsewhere). In a text box the keys keep undoing typing instead, and they wait while a dialog is open. A toast in the top-right corner says what was undone or redone, and fades after a few seconds (hovering holds it).

- **What's undoable:** each edit is one step: entry edits (name, description, category, mark reviewed, dismiss, restore), *Mark N new as reviewed*, dismissing or restoring a selection, *Different* on a possible duplicate, merges, moving or removing mentions, adding and removing names, adding an entry by hand, everything about groups and links (including keeping suggestions), rejecting a search result or taking that back, and applying a CSV import. **Not undoable yet:** keeping or removing an image (the files would have to be kept around), permanent delete, doc actions (add, pause, resume, remove), campaign settings, searches and syncs.
- **Recording:** each undoable request runs as one transaction that first adds an `UNDO_ACTION` row and points `UNDO_STATE.capture_action_id` at it. While that's set, `AFTER INSERT/UPDATE/DELETE` triggers on the tracked tables (`ENTITY`, `ENTITY_ALIAS`, `MENTION`, `ENTITY_GROUP`, `SCENE_BATTLEMAP_LINK`, `SUGGESTION_REJECTION`, `IMAGE_CANDIDATE`, `IMAGE`) copy each changed row into `UNDO_CHANGE` as before and after JSON. Cascades and other triggers are captured the same way. Sync never sets the pointer, so its writes aren't recorded. An action that ends up changing nothing isn't kept.
- **Undo and redo:** the app folds an action's changes into one before and one after state per row. Undo first checks that every one of those rows still matches its *after* state (redo: its *before* state). If any doesn't, usually because a sync changed it since, the action is dropped from the history with a note instead of overwriting the newer data. Otherwise every row is put back in one transaction, walking the action backward for undo and forward for redo, with foreign key checks deferred to the commit. `UNDO_STATE.replaying` keeps the `updated_at` trigger from stamping restored rows.
- **History:** kept in the database per campaign, so it survives reloads and restarts, and trimmed to the latest 100 actions. A new action clears the redo list.

## 10. Tech stack

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node 24 LTS + TypeScript | The language I chose, and the same as a future Foundry module. Node 24 runs the server's `.ts` files directly, with no build step. |
| Server | Fastify | Small and well typed. |
| Database | SQLite via `better-sqlite3`, with hand-written SQL migrations | Local, one file, no server. Hand-written SQL keeps the database design visible, which suits the course. |
| Frontend | React + Vite | Tabs, grids and expandable groups are straightforward. |
| Google | `google-auth-library` with an OAuth desktop client (loopback redirect, PKCE), calling the Docs and Drive REST APIs directly | Read-only scopes: `documents.readonly` and `drive.metadata.readonly`. While the OAuth app is in Google's "testing" mode, its refresh token expires after 7 days, which is fine for this project. |
| Claude | `@anthropic-ai/sdk` with structured outputs | See section 7. |
| Image files | Stored on disk under `data/images/<entity-id>/`, with the path and hash in the database | Keeps the database small. |
| Secrets | `.env` (Anthropic and Brave keys) and the Google client JSON, both gitignored | Never committed. |

## 11. UI sketch

```
┌───────────────────────────────────────────────────────────────────────┐
│ Campaign: [Myridia ▾⚙] [Docs] [Sync now|▾] [+ Add]  2 active, 1 paused · All docs in sync as of 9:15 AM · Active docs in sync as of 2:15 PM │
├───────────────────────────────────────────────────────────────────────┤
│ Portraits | Creatures | Scenes | Battlemaps | Items                   │
├──────────────────────────────┬────────────────────────────────────────┤
│ Sort: mentions ▾ Filter: all │ Curtis Aberdee            [portrait ▾] │
│ ▾ Curtis / Uramaz (2)        │ Aliases: Curtis                        │
│     Curtis Aberdee      12 ● │ Group: Curtis / Uramaz                 │
│     Uramaz the Terrible  9   │ Mentions (12) ▸ "Curtis is born..."    │
│   Rosa Silverwinkle  NEW 1   │ Description:                           │
│   Khorda Bloodfist   NEW 2   │ ┌────────────────────────────────────┐ │
│   Alroyzo Allstaff       8   │ │ Young human wizard, early 20s...   │ │
│   ...                        │ └────────────────────────────────────┘ │
│ [Merge] [Group] [Dismiss]    │ [Find images]                          │
│                              │ Kept: [img] [img]   Candidates: ▦▦▦▦   │
└──────────────────────────────┴────────────────────────────────────────┘
```

Until an entry or group is opened, the detail pane shows the **campaign overview**: progress per tab, what needs attention (each possible duplicate can be merged or marked different right there, as on the entry's own page), recent finds, and the docs. Its Docs section sums them up (active and paused counts, when all docs and when the active docs were last in sync, total paragraphs and paragraphs waiting for extraction), then lists each doc with a link to it in Google Docs, whether it's active or paused, paragraphs, entries it mentions and how many are unique to it, when it was last in sync, last sent updates and was last edited in Google, what its latest sync did, when it was added, and its last error.

The list supports multi-select for merge and group. **Docs ⚙** opens the current campaign's doc list, with each doc's state, when it was last in sync (`last_synced_at`), when it last sent updates (derived from `SYNC_RUN`), and its last error, plus buttons to add docs, pause or resume their auto-sync, and remove them, and the campaign's auto-sync interval. **+ Add** adds an entity by hand.

## 12. Build plan

The phases add up to about 43 hours, a little over the expected 30–40. If time runs short, cut in this order:
1. Foundry export (phase 6).
2. Description import/export (4b).
3. The link UI in phase 4.

| # | Phase | Planned | Actual | Done when |
|---|---|---|---|---|
| 1 | Finish the spec, scaffold the project, write the SQL schema and migrations | 4 | 3 | `npm run dev` serves an empty UI and the DB is created |
| 2 | Google OAuth, campaigns and doc lifecycle, fetch, chunk, hash and diff, sync runs | 6 | 3 | Re-syncing the Myridia doc reports correct added/removed/unchanged counts. Pause and remove behave as in section 6.1. |
| 3 | Claude extraction, entity resolution, suggested groups and links | 7 | 4 | The first sync fills the tabs, and an edit to the doc changes only the affected entities. A rejected suggestion stays rejected after a re-sync. |
| 4 | UI: campaign switcher, docs panel, tabs, sorting, views (orphaned, dismissed, all), detail view, merge, group, dismiss, restore, delete, add, links | 9 | 5 | All the corrections in section 5 work and survive a re-sync |
| 4b | Description export/import (CSV) | 2 | in R | A round trip through a spreadsheet updates descriptions, and a row edited in the app meanwhile is skipped |
| 5 | Image search: query writing, Brave and Openverse, candidates, keep/download, batch search | 6 | 3 | I can find and keep a portrait for an NPC, and run searches for a whole tab at once |
| 6 | Export to Foundry's `Data` folder | 1 | 2 | Kept images appear in Foundry's file picker |
| R | *Not planned:* refinement from using the app: CSV, accepting suggestions, sync timing, active/paused docs, auto-sync setting, UI rework | — | 6 | — |
| 7 | Collaboration (required, at least 3 h, planned in class on Mon 12/7 and Wed 12/9) | 3 | 3 | Notes for the collaboration report |
| 8 | Final report, diagrams, demo GIF/video, class post, collaboration PDF | 5 | 4 | Submitted |
| — | *Stretch:* image generation | +3 | — | — |
| | **Total** | **43** | **33** | |

**Day by day** (about 6 hours a day, Sat 12/5 to Thu 12/10):

| Day | Focus | Milestone |
|---|---|---|
| Sat 12/5 | Phases 1–2 | Schema in place, Google sign-in works |
| Sun 12/6 | Phases 2–3 | Sync and extraction fill the database |
| Mon 12/7 (class) | Phase 3 + collaboration | Show the extracted entity list in class and get feedback on the data model |
| Tue 12/8 | Phase 4 | Corrections work in the UI |
| Wed 12/9 (class) | Phase 5 + collaboration | Demo finding a portrait in class |
| Thu 12/10 | Phases 6, 8 | Report, demo, class post and collaboration PDF submitted by 11:59 PM |

Phases 1–3 are the foundation. Leave Thursday evening for the report, no matter what.

### How it went

The full log is in [LOG.md](LOG.md): 33 hours, against 43 planned.
- **Nothing on the cut list was cut.** Foundry export, the CSV round trip, and the link UI were all built. Only the stretch items (image generation, Electron, a Foundry module) were left for later.
- **The foundation came in under plan.** The sync, extraction, and image search phases each took about half their planned time, partly because the spec had settled the data model before any code depended on it.
- **Refinement took the time instead.** About 6 hours went into changes that came from using the app on the real campaign doc rather than from the plan: the active/paused doc model and *Sync all docs, including paused*, an adjustable auto-sync interval, accepting suggested groups and links, the campaign overview's details, Openverse becoming opt-in, and a UI rework.
- **The schedule slipped a day in the middle.** Phases 1–3 matched the plan (12/4–12/6, with a planning session on 12/4). Monday 12/7 had only the in-class collaboration hour, so phase 4 moved to 12/8, phases 5 and 6 to 12/8–12/9, and refinement, the remaining collaboration, and the report to 12/9–12/10.
- **Collaboration changed shape.** The Wednesday 12/9 class session didn't happen for me, so the remaining 2 hours became a demo for a friend who is a CS major and a DM on 12/10. His feedback became the future ideas in section 2.

## 13. How this maps to the final report

| Report item | Source |
|---|---|
| Diagrams | ERD (section 9), architecture diagram, sync flow (section 6) |
| AI integration | Extraction and resolution, search query writing |
| How AI helped build it | Claude Code for design, schema, and implementation |
| Scaling and performance | Hash-based incremental sync, indexes, cost per sync |
| Authentication | Google OAuth with read-only scopes, keys kept local. What changes for multiple users. |
| Concurrency | Sync running while I edit: short transactions that never wait on network calls, one transaction per merge, SQLite WAL mode |
| Failover | Sync resumes from the last saved batch after a failure. The local DB can be backed up by copying one file. |

## 14. Open questions

1. Which image generation provider? Not decided, since generation wasn't reached. Following the 12/10 collaboration feedback, the plan is to support any provider behind the image source interface rather than pick one.

**Decided**
- Scene ↔ battlemap links use an exclusive arc, so each end is an entity or a group (section 9).
- Each doc belongs to one campaign in v1. Sharing a doc between campaigns is a possible extension (section 6.1).
