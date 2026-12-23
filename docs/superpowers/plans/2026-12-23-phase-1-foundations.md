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
- Tasks 1–2: complete (375e547, 8055372, 98fc89b). Client 481 pass + 2 skip;
  lint, tsc clean; live smoke against local Ollama (chat, embed, timeout →
  `timeout`, unknown model → `model-missing`).
  - Ruling: `chat({ stream: false })` drops RUN_ERROR in @tanstack/ai 0.47 and
    resolves `''` (pre-existing bug found by the smoke) — fixed with
    `collectText` and a guard, inside this task, because the gate's error
    classification is useless if errors never surface.
  - Ruling: interactive lane is served strictly first (no starvation cap) —
    a person waiting beats a queue; revisit if the bulk-add queue stalls
    behind long chats.
- Task 3: complete (9d3e5cb). Client 519 pass + 2 skip; lint, tsc clean.
  Generation fails with a `kind`; registry on `globalThis`; the `/learn`
  poll nudges the job in memory (`summary-jobs.ts`) instead of reading the
  full row from Strapi every 3 s.
  - Ruling: `aborted` added to the failure kinds (the gate can report it) —
    cost if wrong: one unused enum member.
- Task 4: partly done (f051829 plugin, ebf288b app). Plugin 147 pass;
  build, verify, typecheck clean. Client 523 pass + 2 skip.
  - Ruling: the app writes `summaryError` through `putVideo`, which retries
    without it on 400 "Invalid key summaryError", so marking a row failed
    keeps working against Cloud on 0.1.3 — cost if wrong: one extra PUT per
    failure until Cloud is on 0.2.0.
  - Ruling: reading `summaryError` back (the `/learn` failed state, cards)
    waits for Cloud on 0.2.0. Strapi 5.61 answers a GET whose `fields` names
    an unknown attribute with 400 "Invalid key", and the detail read names
    its fields, so adding it now would break `/learn` against Cloud — cost
    if wrong: the reason shows only from memory (5 min) until then.
  - Ruling: private derived blobs and the corpus route move out of 0.2.0
    into their own release. `private: true` hides a field from REST output
    and rejects it in `fields`/`populate` (checked in @strapi/utils 5.61);
    writes still pass. The app reads `transcriptSegments` and the
    embeddings over REST, so it must switch to a plugin route before the
    blobs go private: two steps, deployed in order — cost if wrong: the
    `yt-kb-site` token can still request the blobs until then.
  - Ruling: no git tag yet — tag `strapi-plugin-yt-kb@0.2.0` on the commit
    that is actually published.
- Task 5: complete. Client 532 pass + 2 skip; lint, tsc clean.
  `scores.ts` owns the verdict bands, the Content-score blend and
  `scoresFromTranscript`; generation, the single recompute and the bulk
  backfill all go through it (no more three inline copies). Named field
  sets (`VIDEO_FIELD_SETS.ref` / `.embedding`) for regenerate, the
  mark-failed hook and the embedding-status read.
  - Ruling: `relatedVideos` keeps the full-row read for its target —
    `rankRelatedVideos` queries BM25 with the target's whole search text,
    so the embedding set isn't enough — cost if wrong: one heavier read per
    Related card.
  - Ruling: the card's colour bands (70/50/30 in VideoCard) stay in the
    component: they are display, not a score writer, and differ from the
    verdict bands on purpose — cost if wrong: two places to edit to retune.
- Task 6: complete. Client 534 pass + 2 skip; lint, tsc, build clean.
  `server-functions/videos.ts` (1,725 lines) split along its own section
  banners into 8 files, re-exported from `videos.ts`; the routes
  `learn.$videoId` (953 → 204), `digest` (937 → 88) and `feed` (704 → 408)
  keep their loaders and the components that call `Route.use…`; the rest
  moved to `components/{learn,digest,feed}/`. Checked as pure moves: no
  body line lost or added (imports reflowed, `export` added).
  - Ruling: components that read `Route.useLoaderData/useSearch`
    (`LearnPage`, `SummaryView`, `DigestPage`, `FeedPage`, `FeedResults`)
    stay in the route file — moving them would make the component import
    its own route, a cycle — cost if wrong: feed.tsx stays at 408 lines.
  - Ruling: found and fixed a phase-1 regression on the way (2ddf531): UI
    imported label constants from services that now import the Ollama
    gateway, shipping the `ollama` package to /feed, /search, /learn and
    /video. The remaining path through server-function modules on /digest
    predates phase 1 and is offered as a separate task — cost if wrong: a
    68 KB chunk on /digest until then.
  - Not verified in a browser: the app's `.env` points at the production
    Strapi, and checks stay off production data. Build, typecheck and the
    jsdom component tests cover the moves.
- Final review (fresh reviewer, Opus, e851e2f..d7c743f). Client 539 pass +
  2 skip after fixes; lint, tsc, build clean.
  - Final: fixed CRITICAL deadlock — `/api/ask` holds a gate slot for its
    whole agent loop and its `search_library` tool embeds through the gate;
    with one slot that waited forever and wedged every later Ollama call.
    The gate is now re-entrant (AsyncLocalStorage): a call made inside a
    held slot runs on it. Tests "a call made inside a held stream runs on
    its slot" / "a run nested in a run…" RED (deadlocked) → GREEN; the
    reviewer's repro script now resolves.
  - Final: fixed (re-graded Minor → Important) every successful save
    against a 0.1.3 plugin made a rejected full-payload PUT first and
    logged an error; `putVideo` now remembers rejected fields per process.
    Test "drops the field from later writes…" (RED was the missing export,
    not the behaviour — the old code makes 4 PUTs where it expects 3).
  - Final: minor (deferred): releasing a slot doesn't abort the call's
    signal, so a consumer that stops a stream early (other than a client
    disconnect, which aborts request.signal) leaves Ollama generating.
  - Final: minor (deferred): `mapChunk` / `processChunk` ignore mapPool's
    signal, so the first failed map window waits for siblings (up to their
    600 s timeout each) before the failure is reported.
  - Final: minor (deferred): failure kinds — transcript 5xx and 401/403
    read as `transcript`, 401/403 on save as `save-failed`, any lookup
    error as `backend-unreachable`, Ollama 500s (OOM) as `model-output`.
    Nothing reads `kind` yet; fix before the bulk-add queue pauses on it.
  - Final: minor (deferred): the 300 s stream timeout covers the whole
    answer including web-search tool calls, not idle time.

