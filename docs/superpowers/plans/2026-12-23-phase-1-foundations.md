# Phase 1: foundations for the bulk-add queue

**Source:** `docs/architecture-review/2026-12/README.md`, "Phase 1", and the
slice reports it cites (`app-server.md` F2–F8 and P1–P5, `plugin.md` F3).

**Goal:** make background AI work safe to queue: every Ollama call bounded,
abortable and counted against one limit; every generation run ending in a
typed outcome that survives a restart; the plugin storing the failure reason
and no longer serving the derived blobs over REST.

Commits go on `main`, unpushed until the owner asks. Plugin changes ship as
0.2.0, which the owner publishes; Strapi Cloud gets it only when main-site is
bumped and pushed, after the owner's go-ahead.

## Tasks

1. **Ollama gateway** (`client/src/lib/ai/ollama.ts`)
   - One process-wide gate on `globalThis`, sized by `OLLAMA_NUM_PARALLEL`
     (falls back to `MAP_CONCURRENCY`); `start.sh` exports the value so the
     app and Ollama read the same number.
   - Two lanes: `interactive` (chat, query rewrite, query embeddings) is served
     before `background` (generation, reading mode, digests, backfills).
   - Slots are taken per call, never per job, so a job cannot deadlock itself.
   - Each call gets `AbortSignal.any([parent, timeout])`; the signal reaches
     the HTTP request through a `fetch` wrapper on the `ollama` client.
   - Errors classified once: `unreachable | model-missing | timeout | aborted
     | other` (`OllamaCallError`), reusing `ollama-errors.ts` patterns.
   - `streamOllama` holds the slot until the stream ends or is cancelled.
2. **Migrate every Ollama call** to the gateway, in the review's order:
   `embedText`/`embedBatch`; `learning.ts` (single pass, map-reduce through a
   `lib/ai/map-reduce.ts` runner that stops on the first failure and keeps
   counters in `finally`); `reader.ts`, `digest.ts`, `notes.ts`; the four
   streaming routes with `request.signal`; `chat-retrieval.ts`.
3. **Typed generation outcome**
   - `GenerationOutcome` = ok, or failed with `kind: backend-unreachable |
     ollama-unreachable | ollama-timeout | model-missing | transcript |
     model-output | save-failed | not-found` and a message.
   - `resolveGenerationInputs` uses the `*WithStatus` lookup, so Strapi down
     no longer reads as "row not found".
   - The registry (`inflight`, progress, recent failures) moves to
     `globalThis`.
   - The `/learn` loader stops refetching the full row every 3 s to trigger.
4. **Plugin 0.2.0**
   - `summaryError` (text) on Video, written by the app on failure and cleared
     on success.
   - Neighbors in `relatedVideos` compared on the target's own embedding model
     and version, not the host's environment.
   - Derived blobs `private`, with the plugin routes the app needs to read
     and write them (only after checking how Strapi 5.61 treats private
     attributes on REST input).
   - CHANGELOG, version, git tag `strapi-plugin-yt-kb@0.2.0`.
5. **`scores.ts`** owning `computeFinalScore`, the verdict band and the signal
   composite; every score writer goes through it. Named field sets for the
   single-video reads.
6. **Pure moves:** split `data/server-functions/videos.ts` by domain and the
   three big routes' private components into their own files.

## Ledger

(One line per finished task: commits, tests run, rulings.)
