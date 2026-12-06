# CS452 Final Project: Campaign Image Finder

Final project for BYU C S 452: Database Modeling Concepts.

A local app that reads D&D campaign notes from Google Docs, finds the characters, creatures, places and items that could use an image, and helps find and organize images for them in FoundryVTT.

- Design: [SPEC.md](SPEC.md)
- Time log: [LOG.md](LOG.md)
- Database schema: [server/migrations/](server/migrations/)

## Running it

Requires Node 24 or later.

```sh
npm install
npm run dev   # API on 127.0.0.1:3001, UI on http://127.0.0.1:5173
```

API keys go in a `.env` file in the project root (gitignored):

```sh
ANTHROPIC_API_KEY=...
BRAVE_API_KEY=...
```

The SQLite database and downloaded images live in `data/`, which is gitignored.

| Command | What it does |
|---|---|
| `npm run dev` | Runs the API and the UI with live reload |
| `npm test` | Runs the schema and API tests against an in-memory database |
| `npm run typecheck` | Type-checks the server and UI |
| `npm run build` | Builds the UI into `dist/web` |
