# Campaign Image Finder: Final Report

CS 452 final project, Fall 2026. Repo: <https://github.com/trobarg/cs452-final-project>

## Summary

Campaign Image Finder is a local web app that reads my D&D campaign notes from Google Docs, uses Claude to find everything in them that could use an image (characters, creatures, places, battlemaps, and items), and helps me find, choose, and save artwork for each one for my virtual tabletop, Foundry VTT. As the docs keep growing, it syncs only what changed, so my corrections and descriptions survive every sync.

On my real campaign doc (about 10,600 words, 401 paragraphs), it found 300 entries from 689 mentions: 138 portraits, 18 creatures, 96 scenes, 17 battlemaps, and 31 items.

## Demo

[Watch the demo video](https://drive.google.com/file/d/1N4tRNFk_ugDkG7zR4dl9LlF1dbaofpMG/view?usp=sharing) (about 5 minutes, on Google Drive).

## Diagrams

### Architecture

```mermaid
flowchart LR
    subgraph Mac["My computer"]
        UI["Browser UI<br/>React + Vite"]
        API["API server<br/>Node 24 + Fastify"]
        DB[("SQLite<br/>data/app.db")]
        Files[["Image files<br/>data/images/"]]
        Foundry[["Foundry Data folder<br/>campaign-images/"]]
    end
    Google["Google Docs + Drive APIs<br/>(read only, OAuth)"]
    Claude["Claude API<br/>extraction + query writing"]
    Brave["Brave Search API<br/>images"]

    UI -- "JSON over HTTP, 127.0.0.1 only" --> API
    API --> DB
    API --> Files
    API -- "export kept images" --> Foundry
    API -- "change check, fetch" --> Google
    API -- "new paragraphs, descriptions" --> Claude
    API -- "search queries" --> Brave
```

Everything runs on one computer for one user. The server only listens on `127.0.0.1`, so nothing else on the network can reach it.

### Data model

The core tables are below. The full ERD with every column, constraint, and index is in [SPEC.md, section 9](SPEC.md#9-data-model).

```mermaid
erDiagram
    CAMPAIGN ||--o{ DOCUMENT : "made of"
    CAMPAIGN ||--o{ ENTITY : contains
    CAMPAIGN ||--o{ ENTITY_GROUP : contains
    DOCUMENT ||--o{ SYNC_RUN : "synced by"
    DOCUMENT ||--o{ CHUNK : "split into"
    CHUNK ||--o{ MENTION : contains
    ENTITY ||--o{ MENTION : "mentioned in"
    ENTITY ||--o{ ENTITY_ALIAS : "known as"
    ENTITY_GROUP |o--o{ ENTITY : "has versions"
    ENTITY |o--o{ SCENE_BATTLEMAP_LINK : "either end"
    ENTITY_GROUP |o--o{ SCENE_BATTLEMAP_LINK : "either end"
    ENTITY ||--o{ IMAGE_REQUEST : "searched for"
    IMAGE_REQUEST ||--o{ IMAGE_CANDIDATE : returns
    ENTITY ||--o{ IMAGE : owns
    IMAGE_CANDIDATE |o--o| IMAGE : "kept as"
```

Key ideas in the design:
- **Chunks are paragraphs, identified by a hash of their text.** An edited paragraph becomes a removed chunk plus a new one. Removed chunks are soft-deleted (`removed_sync_id`), so the history of what each sync did is kept.
- **Entities live apart from the text.** A mention links an entity to the chunk it appears in. When a paragraph is edited and re-extracted, its new mention reattaches to the same entity through its name or aliases, so descriptions and images stay put.
- **"Orphaned" is derived, not stored.** An extracted entity with no mentions left in live chunks is orphaned. The `entity_summary` view computes it, so it can never go stale.
- **Scene ↔ battlemap links are an exclusive arc.** Each end is either a single entity or a whole group. `CHECK` constraints require exactly one of the two columns per end, and composite foreign keys keep both ends in the same campaign and the right category.
- **Campaign isolation is enforced by the database.** Composite foreign keys on `(id, campaign_id, category)` stop a group, link, or rejection from mixing campaigns or categories. Triggers cover mentions, whose campaign is two joins away.
- **Suggestions record their source.** Groups and links that sync suggests are marked `suggested`. Ones I make or accept are `manual`, and sync never changes those. Rejections are stored so the same suggestion isn't made again.

### Sync flow

```mermaid
flowchart TD
    A["Sync a hot doc<br/>(timer, Sync now, or resume)"] --> B{"Drive: has the doc's<br/>version changed?"}
    B -- no --> C["Mark in sync<br/>(no other work)"]
    B -- yes --> D["Docs API: fetch structured paragraphs<br/>drop strikethrough and empty ones"]
    D --> E["Chunk: heading path, position,<br/>hash of normalized text"]
    E --> F["Diff against live chunks<br/>(one short transaction)"]
    F --> G["Unchanged: update position"]
    F --> H["Gone: soft-delete"]
    F --> I["New: insert, queue for extraction"]
    I --> J["Claude: batches of new paragraphs<br/>with nearby context and the entity roster"]
    J --> K["Resolve each mention: existing entity,<br/>alias match, possible duplicate, or new entry"]
    K --> L["Apply suggested groups and links<br/>unless I changed or rejected them"]
    L --> M["Save the batch and mark its chunks extracted<br/>(one short transaction per batch)"]
    C --> N["Record the sync run"]
    M --> N
```

Docs can be **hot** (auto-synced on a timer I set per campaign) or **cold** (auto-sync paused). Cold docs can still be synced by hand with **Sync all docs, including cold**.

## AI in the app

The app makes two kinds of Claude calls, both with **structured outputs** (a JSON schema the response must match), so the code never has to parse free text.

1. **Entity extraction** (Claude Opus 5.5). After each sync, new paragraphs go to Claude in batches of up to 60 paragraphs or about 7,000 characters. Each batch includes:
   - the paragraphs to extract from, each labeled so the answer can point back to it;
   - two neighboring paragraphs on each side as context only, plus the heading path, because a line like "Adoras" only makes sense under a heading like "Cities";
   - the campaign's current entity roster (id, category, name, and aliases), so Claude can say "this is entity 42" instead of inventing a duplicate.

   Claude returns each mention's category, name, existing entity id (if any), and any appearance details quoted from the text, which later pre-fill descriptions. It can also say that one entity is a version of another (a character and the villain he became) or that a battlemap belongs to a scene. **The code checks everything Claude returns** before saving it. A label that doesn't refer to a real paragraph or entity is dropped. A near-miss name match is flagged as a *possible duplicate* instead of being merged, because merges are hard to undo.

2. **Image search queries** (Claude Opus 5.5). Search engines don't know invented names like "Uramaz", so Claude turns an entry's description (or the doc's appearance notes, if there's no description yet) into three short queries that describe what the thing looks like. The prompt shapes queries by category ("battle map top down" for battlemaps, a single figure for portraits) and avoids words that pull results toward unwanted images.

**Why AI and not rules:** a campaign doc is free-form prose. Deciding that "the Grovekeeper" and "Grover" are the same treant, that a named dragon is a *portrait* but "frost giants" are a *creature*, or that "the main deck of the Wreck" is a battlemap for a scene, needs language understanding a hand-written rule can't match.

**Opus vs. Haiku.** I compared Claude Opus 5.5 and Claude Haiku 5.5 on extraction.

Haiku 5.5 actually performed better than I expected. It was very good at identifying capitalized names as entities needing images. It definitely struggled to pick up passing references to things that weren't capitalized, and it also took longer because it spent many more tokens reasoning. Haiku's clearest failing, however, was that it couldn't pull accurate entity descriptions from the text. I didn't experiment much with Sonnet, partly because the savings it offered compared to Opus weren't that dramatic. In the future, I could use different models for the kinds of tasks each one seems best suited for.

## How I used AI to build it

- I built it with Claude Code as a pair programmer, in sessions from Dec 4 to Dec 10.
- Design first: with some fairly exhaustive back-and-forth discussion, we wrote SPEC.md together, which detailed the data model, sync design, doc lifecycle, and build plan, before writing any code. I reviewed and revised it, and it pretty much stayed the source of truth as behavior changed.
- I made the product and UI decisions, tried each change in the browser, and reported what looked or felt wrong. Claude wrote most of the code, SQL, and tests. When I felt stuck and needed ideas, Claude also proposed designs I accepted, changed, or rejected.
- The work was checked by an automated test suite (110 tests against an in-memory database), type checking, and running the app on my real campaign doc. At times, the tests needed to be adjusted to match the evolving functionality.
- A few examples of judgment calls I had to make: reclassifying portraits vs. creatures, what "in sync" should mean, hot/cold docs, and turning Openverse off after its results were mostly clutter.
- Claude Code was less adept at UI/visual polish, requiring many rounds of iteration and bug fixing, probably because it can't actually see the rendered results in the app.

## Things I learned

1. **Write the spec before the code.** Going back and forth on SPEC.md before writing anything felt slow at first, but it meant the data model was pretty much settled before any code depended on it. When I changed my mind about how something should work, updating the spec first kept me and Claude on the same page.
2. **Model the history, not just the current state.** Soft-deleting chunks with the sync run that added or removed them made orphaned entries, "last update received", and safe re-syncs all fall out of the data instead of needing extra bookkeeping.
3. **Incremental processing keeps AI API calls affordable and stable.** Only changed paragraphs go to Claude, so cost follows how much I edit, and existing entries don't shift around between syncs.
4. **Naming things is a design decision.** I went through a few rounds on what "tracked", "paused", and "in sync" should actually mean before landing on hot and cold docs. Once the terms were clear, both the UI and the code got simpler, because every message could point back to one definition.

## Why this project interests me

I love writing D&D campaigns, especially the work of worldbuilding that goes into making them feel like they have real depth. My worldbuilding process involves coming up with lots of geography, history, points of interest, and non-player characters to fill out the setting. I do this incrementally in Google Docs, constantly adding new ideas piece by piece until I've finished running the campaign with some friends and can put it back on the shelf to work on the next one. In the interest of making the campaigns as engaging as possible, I use a piece of software called Foundry Virtual Tabletop that can represent the player characters and the world they interact with in a unified manner. One of the most time-consuming and tedious stages of preparing to run a campaign I've written is finding images for all the non-player characters, creatures, locations, and items that make up the world I'll be representing in Foundry VTT. Thus, I was naturally pretty interested in creating an application that could streamline and automate this process so I could spend more of my time working on the parts I really love.

## Failover, scaling, performance, authentication, and concurrency

This is a single-user app on my own computer, so some of these apply in a small way. For each one, here's what the app does now and what would change with many users.

### Authentication and secrets
- **No app login**, because the server only listens on `127.0.0.1`, so only my computer can reach it.
- **Google access uses OAuth** (a desktop client with PKCE) with **read-only** scopes, `documents.readonly` and `drive.metadata.readonly`. The app can read the campaign docs but never change them. The token is stored in the gitignored `data/` folder.
- **API keys** (Anthropic and Brave) live in a gitignored `.env` file and are never logged. The Brave key is only ever sent to Brave, in a request header.
- **Image downloads are checked** so a search result can't make the server fetch a private or local network address.
- *With many users:* real accounts and sessions, each user's Google token stored encrypted, and every query scoped to the user's campaigns.

### Concurrency
- **Short transactions, never held across network calls.** Sync talks to Google and Claude *outside* any transaction, then writes each result in one short transaction: the chunk diff in one, each extraction batch in its own. So my edits in the UI are never blocked for long, and a failure never leaves a half-applied diff.
- **SQLite in WAL mode** lets the UI read while a sync writes, with a busy timeout for brief write overlaps.
- **No overlapping syncs.** The server tracks which docs are syncing, so two syncs of one doc can't run at once. The UI also won't start a second campaign sync while one is running.
- **Merges are one transaction.** Moving the mentions, aliases, and images, and deleting the absorbed entry, all happen together or not at all.
- **Optimistic concurrency for the CSV round trip.** Descriptions can be exported to a spreadsheet, edited, and imported. A row whose entry was edited in the app after the export is skipped and reported, so neither copy silently overwrites the other.
- *With many users:* the in-memory "syncing" set would move to the database (a lock row or a job queue), and SQLite would likely give way to Postgres for many concurrent writers.

### Failover and recovery
There's no second server to fail over to. Instead, the app is built so that failures are safe and recoverable:
- **All-or-nothing writes.** A sync that fails partway changes nothing for that step. Batches saved before a failure stay saved, and the next sync picks up the paragraphs still waiting for extraction.
- **Interrupted runs are closed out.** A sync cut off by a server restart is marked failed on startup, so nothing is left "running" forever.
- **Lost access is a state, not a crash.** If a doc is deleted or unshared, it's marked *unavailable* with the error. Its data is kept, and it recovers on the next successful sync.
- **One failing image source doesn't fail a search.** Its error becomes a warning, and results from the others still show.
- **Backups are one file.** The database is a single SQLite file, and Google Docs remains the source of truth for the campaign text.
- *With many users:* a managed database with backups and replicas, and retries with backoff for Google and Claude rate limits.

### Performance and scaling
- **Cheap change check first.** Each sync asks Drive only for the doc's version. If it hasn't changed, sync stops there.
- **Only changed paragraphs reach Claude.** Hash-based diffing means a one-paragraph edit costs one small extraction call, not a re-read of the whole doc. Extracting the whole 16k-token doc from scratch costs well under a dollar, and an incremental sync costs cents.
- **Indexes match the queries.** For example, `(campaign_id, category, status)` for the tab lists, a partial unique index on live chunks, and an index on normalized aliases for name matching.
- **Background batch work.** A batch image search runs one entry after another in the background with a progress count, so the UI stays responsive and API use stays steady instead of bursting.
- **Images are files, not blobs.** Kept images are stored on disk with their path and SHA-256 hash in the database, which keeps the database small, and the hash stops the same image from being saved twice for one entry.
- *With many users:* syncs and searches would move to a job queue with workers, Google push notifications could replace polling, and the database and image storage would move to a server and object storage.

## Future work

- **AI image generation** from an entry's description, for NPCs that web search will never find. Following a friend's suggestion, it should work with any image generator rather than one provider, as one more image source behind the same interface Brave and Openverse use.
- **Automatic image searches** for new entries after a sync, once they have enough of a description, with a cap so a big first sync can't run up API costs.
- **Learning my image preferences** from the images I keep and reject, which the app already records but doesn't use yet.
- **Custom categories** per campaign, replacing the five built-in ones with a category table.
- **Exports for other virtual tabletops,** such as Fantasy Grounds and Roll20.
- **Hosting the app** with accounts, so other DMs could use it, including on their phones.
- **A Foundry VTT module** that links kept images directly to actors and scenes, instead of only copying files into Foundry's Data folder.
- **Tooltip review.** Go over every tooltip in the app, shorten the long ones (the doc-status notes in the top bar), and add them where they'd help.
- **Sharing a doc between campaigns** (for example, a lore doc), which needs a many-to-many link between campaigns and docs.
- **A desktop window** (Electron) around the same app.

## Project facts

- **Time:** see [LOG.md](LOG.md).
- **Stack:** Node 24 + TypeScript, Fastify, SQLite (`better-sqlite3`) with hand-written SQL migrations, React + Vite, the Claude API (`@anthropic-ai/sdk`), the Google Docs and Drive REST APIs, and the Brave Search API.
- **Tests:** 110 automated tests (`npm test`) covering the schema constraints, sync and diff, extraction and resolution, entity corrections, image search and downloads, CSV import, and Foundry export.
- **Design:** [SPEC.md](SPEC.md) has the full design: concepts and rules, sync design, document lifecycle, data model, and build plan.
- **Running it:** see [README.md](README.md).
- **Class post:** [my post in the Report - Final Project channel](https://teams.cloud.microsoft/l/message/19:b7a9fa30a7b445a086318d36000bc4af@thread.tacv2/1796967431670?tenantId=c6fc6e9b-51fb-48a8-b779-9ee564b40413&groupId=a934451f-d246-405c-b387-774fdd5b47c2&parentMessageId=1796967431670&teamName=CS%20452%20(Fall%202026)%20001&channelName=Report%20-%20Final%20Project&createdTime=1796967431670)
- **Sharing:** no, don't share. Please don't link to this repo as an example for future students.
