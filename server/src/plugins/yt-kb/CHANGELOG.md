# Changelog

## 0.2.0

- New optional `summaryError` (text) on Video: why the last summary
  generation failed. The app writes it with `summaryStatus: 'failed'`;
  `yt_kb__save_summary` clears it. Adding a field needs no migration; Strapi
  creates the column at boot.
- `yt_kb__related_videos` compares a neighbour only when its
  `embeddingModel` and `embeddingVersion` match the target's own. It used to
  check both against the host's `OLLAMA_EMBEDDING_MODEL` /
  `EMBEDDING_VERSION`, which a hosted Strapi doesn't set the way the app
  does, so every vector could read as stale. The target now needs an
  embedding, not one the host considers current.

## 0.1.3

- `yt_kb__save_summary` now clears the video's `summaryEmbedding`,
  `valueScore`, `valueScoreSource` and `finalScore`. They described the
  summary being replaced, and kept they still looked current: embedding
  staleness compares only model and version. The app's `/settings`
  backfills rebuild them. Transcript-derived fields (`signalScore`,
  `passageEmbeddings`) are kept.
- `npm publish` now builds, verifies, typechecks and tests the plugin first
  (`prepublishOnly`), so a stale `dist/` cannot be published.

## 0.1.2 — 2026-11-09

- Every youtubei.js request (session, `getInfo`, `getBasicInfo`) aborts
  after 20 s and fails as a network error, instead of stalling a fetch.

## 0.1.1 — 2026-11-09

- Five string fields that allowed more than 255 characters (takeaway text,
  four digest title fields) are `text`. PostgreSQL stores a Strapi `string`
  as `varchar(255)`, so long values failed to save.
- `yt_kb__fetch_transcript` also adds a pending video card when the video
  isn't in the library, so a transcript fetched from an agent shows up in
  the app.

## 0.1.0 — 2026-11-09

- First release: yt-kb's content types, REST routes under `/api/yt-kb`,
  Document Service rules, the transcript fetcher, and 21 MCP tools on
  Strapi's official MCP server.
