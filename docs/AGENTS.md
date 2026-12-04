# AGENTS.md — orientation for AI agents

> Read this first. Then read whichever of the linked docs your task touches.
> Keep this file terse: it is a map, not a tutorial.

## What this project is

Internal, invitation-only web application for the Beauty Co. growth team
(~10 users, ~3 concurrent). Employees turn approved brand and product
knowledge, campaign context, and competitive references into on-brand
creative: advertorials, TOF ads, BOF ads, creator briefs, and connected Full
Journeys in which multiple deliverables share one campaign brief. The system
manages a governed reference Library, durable generation workflows,
conversational-but-versioned iteration, approvals, exports, retention, and
audit history. It produces actual copy and image assets, not descriptions of
hypothetical assets.

The product source of truth is
[`docs/product-brief.md`](./product-brief.md) (v1.1, 2026-08-27). Phases 1
through 3 are complete in code; Phase 3's production promotion waits on the
operator-owned evaluation gate in README § Individual generation, and the phase
order for everything after it is the brief's §25.
[`FOUNDATIONS.md`](../FOUNDATIONS.md) was the pre-code alignment record and is
now a pointer; completed execution plans are deleted with their final MR, so
their decision history lives in Git.

## Stack (one-liner)

React Router (framework mode, SSR) on Vercel · Neon Postgres + Drizzle ORM ·
Clerk auth with access scopes · private Vercel Blob store · Vercel Sandbox
asset processing (sharp) · OpenAI Responses API · Tailwind + shadcn/ui ·
TypeScript max-strict · GitLab CI as delivery authority. The whole Phase 1
foundation exists: the application shell, Sentry observability, the
unit/render/database/e2e test suites, the Neon schema foundation, Clerk
scope-based authentication, audit/outbox foundations, the private Blob storage
boundary, and the staged delivery pipeline whose manual, gated job is the only
thing that migrates production (README § Delivery). Phase 2 has added the asset
domain, purpose-bound uploads, the sandbox processing pipeline that takes a
quarantined file to `ready` or `rejected`, and the `/library` page an employee
uploads from and watches that lifecycle on. That page also gives reviewers and
admins an audited approval queue and gives every authorized employee the
approved Library read model. Approved images receive an immutable, versioned
visual profile from the existing safe raster and an environment-specific,
rebuildable File Search projection. Its derived observations remain
non-authoritative, and every retrieval candidate is reauthorized against
current database truth. Phase 3 has added the shared generation kernel — one
protected boundary that commits a request and its outbox event atomically,
runs a durable Vercel Workflow with live Clerk reauthorization, versioned
OpenAI text and image operations, novelty and quality gates, and immutable
private temporary outputs — plus the four deliverable workspaces that use it
(`/advertorial`, `/creator-brief`, `/tof-ad`, `/bof-ad`, each with a run page
beneath it) and the `/workflows` Workflow Center that lists every run a creator
started with its durable lifecycle state, progress, retry lineage, and
server-authorized cancel and retry. Later product features arrive with the
brief's later phases.

## Map of the repo

| Area           | Path                                                                                  | What lives there                                                            |
| -------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Entrypoints    | [`CLAUDE.md`](../CLAUDE.md), [`AGENTS.md`](../AGENTS.md)                              | Thin per-tool entrypoints with the precedence order                         |
| Shared skill   | [`.agents/skills/beauty-co-ai-ad-generator/`](../.agents/skills/beauty-co-ai-ad-generator/) | Canonical cross-agent rules, workflows, references, and Codex metadata leaf |
| Claude adapter | [`.claude/`](../.claude/)                                                             | Claude Code settings, hooks, native skill adapters, and reviewer adapters   |
| Codex harness  | [`.codex/`](../.codex/)                                                               | Codex config, hooks, and native read-only specialist definitions            |
| Enforcement    | [`scripts/`](../scripts/)                                                             | `agent:check` validators, gardener, waiver-expiry checker                   |
| Lint rules     | [`eslint-rules/`](../eslint-rules/)                                                   | Project-local ESLint rules with tests                                       |
| Application    | [`app/`](../app/)                                                                     | Routes registry + modules, components, `schemas/`, lib modules              |
| Assets         | [`app/lib/assets/`](../app/lib/assets/)                                               | Governed Library reads, review policy and approval transitions              |
| Database       | [`app/lib/db/`](../app/lib/db/)                                                       | Drizzle schema, generated migrations, the server-only client                |
| Auth           | [`app/lib/auth/`](../app/lib/auth/)                                                   | The auth wall, access-scope policy, Clerk identity synchronization          |
| Audit          | [`app/lib/audit/`](../app/lib/audit/)                                                 | Append-only history: who did what to which thing                            |
| Effect edges   | [`app/lib/effect/`](../app/lib/effect/)                                               | Where an Effect program stops being one, and what it may throw              |
| Observability  | [`app/lib/observability/`](../app/lib/observability/)                                 | Sentry wiring, shutdown flushing, and the one line a caught failure logs    |
| Outbox         | [`app/lib/outbox/`](../app/lib/outbox/)                                               | The transactional outbox, its dispatcher, and the retry policy              |
| OpenAI         | [`app/lib/openai/`](../app/lib/openai/)                                               | Versioned image profiles, File Search projection, retrieval, reconciliation |
| Processing     | [`app/lib/processing/`](../app/lib/processing/)                                       | Deny-all sandbox image processing: claim, decode, derive, record            |
| Scheduled      | [`app/lib/cron/`](../app/lib/cron/)                                                   | The bearer guard and the secret every scheduled route checks                |
| Storage        | [`app/lib/storage/`](../app/lib/storage/)                                             | OIDC-only private Blob access, upload intents, and expiry sweeping          |
| E2E suite      | [`tests/`](../tests/)                                                                 | Playwright fixtures and the smoke specs; database suite setup               |
| Agent docs     | [`docs/`](./)                                                                         | This file + linked references below                                         |

## Scheduled jobs

Vercel crons are declared in `vercel.json` and mirrored here; the two must
match exactly, and `pnpm agent:check` fails when they do not. `vercel.json` must
exist even with zero crons — Vercel's build container materializes a settings
`vercel.json` into the clone when the repository ships none, and that generated
file fails `pnpm agent:check`.

| Schedule       | Path                             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `*/15 * * * *` | `/api/cron/outbox-dispatch`      | Recovers stale `asset.processing.requested` claims and drains work that upload completion's immediate background attempt did not finish. Its claim limit, concurrency, attempt timeout, retry policy, duration, and cadence are one tested recovery budget; every other event type stays untouched for its own compatible scheduled workload. Fails closed without `CRON_SECRET` — see the route.                                                                                                                                                         |
| `* * * * *`    | `/api/cron/image-enrichment`     | Reconciles eligible approved images that lack the current versioned visual profile, then claims at most one `asset.image_representation.requested` event per sweep. The one-minute cadence reduces the delay after approval without multiplying backlog throughput; slow attempts may overlap, while approval and the app-owned image remain usable through provider failure. Fails closed without `CRON_SECRET`.                                                                                                                                         |
| `*/5 * * * *`  | `/api/cron/retrieval-projection` | Consumes durable removal intent, reconciles current approved image profiles into the configured OpenAI vector store, polls ingestion, and repairs missing, excess, duplicate, and orphaned provider state. Claimed state-machine work persists operation identities before provider calls; complete-inventory excess/orphan cleanup is re-derived idempotently and never detaches an attachment for the current desired File, whose replacement belongs to the claimed synchronizer. It keeps one claim at a time and fails closed without `CRON_SECRET`. |
| `0 * * * *`    | `/api/cron/storage-expiry`       | Claims temporary upload intents after the callback grace, reconciles an exact object whose callback arrived late, otherwise makes the private quarantine pathname absent, and atomically records the result. Approved permanent originals are excluded under the same intent lock used by approval. Fails closed without `CRON_SECRET`.                                                                                                                                                                                                                   |
| `* * * * *`    | `/api/cron/generation-launch`    | Recovers stale `generation.run.requested` and `generation.cancellation.requested` claims. It starts the durable Workflow SDK run for each committed request and reconciles accepted cancellation state with SDK cancellation before confirming terminal state. Request actions attempt launch dispatch in request-scoped background work; this isolated one-minute route is the durable recovery lane and never claims asset-processing work. Fails closed without `CRON_SECRET`.                                                                         |

`pnpm vercel:check-cron-config`, part of `pnpm build`, additionally reads the
final Vercel Build Output to prove each scheduled path resolves to exactly one
function with an explicit `maxDuration`. Nitro's `vercel.functionRules` in
`vite.config.ts` are the deployed source for those budgets; route-module
`export const config` literals remain synchronized inputs to the workload
policy tests.

Some scheduled work runs through GitLab pipeline schedules instead; one job is
defined so far:

- **Daily `dependency-waiver-expiry`** — runs
  `node scripts/check-dependency-waiver-expiry.mjs` against `main`. Red means
  a release-age waiver in `pnpm-workspace.yaml` passed its removal date; see
  [`docs/dependency-policy.md`](./dependency-policy.md). The schedule is
  created by an operator in GitLab (Build → Pipeline schedules), not by the
  repository.

## Linked agent references

- [`docs/product-brief.md`](./product-brief.md) — the product, architecture,
  and implementation brief; outranks every other document here.
- [`docs/secrets.md`](./secrets.md) — where every credential lives, the human
  `bws run --` pattern, and the agent-specific transcript protections.
- [`docs/dependency-policy.md`](./dependency-policy.md) — rules for adding /
  upgrading dependencies, the release-age waiver ledger, and audit
  exceptions.
- [`docs/migration-safety.md`](./migration-safety.md) — the
  destructive-migration lint's classification rules and the per-file
  acknowledgment ledger a flagged migration must be recorded in.
- [`docs/production-data.md`](./production-data.md) — why nothing here writes
  production _rows_, and the ledger of the hand edits that were made anyway.
- [`docs/codex-specialist-agents.md`](./codex-specialist-agents.md) — project-scoped
  provider definitions around the shared read-only specialist contract.

## Glossary (must-know)

| Term                | Meaning                                                                                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Library**         | The governed store of approved, permanent reference material. Entry is an explicit human action (invariant 2).                                                                                                                                                |
| **Full Journey**    | A connected set of deliverables (advertorial, TOF/BOF ads, creator brief) sharing one campaign brief.                                                                                                                                                         |
| **TOF / BOF**       | Top-of-funnel / bottom-of-funnel ad stages.                                                                                                                                                                                                                   |
| **Campaign brief**  | Product, audience, funnel, angle, offer, evidence, visual direction — the shared input to a Full Journey.                                                                                                                                                     |
| **Quarantine**      | The untrusted state of every upload until `uploading → quarantined → processing → ready` completes (invariant 3). `rejected` is terminal.                                                                                                                     |
| **Access scope**    | One of `admin`, `reviewer`, `creator`, held on a person's Clerk public metadata and read from the verified session token (invariant 6).                                                                                                                       |
| **Workflow Center** | The `/workflows` page: a creator's generation runs across all four deliverables with lifecycle state, progress, failure classification, retry lineage, and server-authorized cancel and retry (brief §6.5).                                                   |
| **Approval**        | One request that one immutable generated output version be judged, and the one decision it receives: `requested`, then `approved` or `rejected` with feedback. It never changes the version's content, retention, or indexing (brief §6.6, §17; invariant 2). |
| **Cooldown**        | The window after an approval or rejection during which that concept is avoided or penalized in later generation. Enforced by exactly one retained semantic fingerprint and never outliving it (brief §13, §15.6).                                             |
| **Export**          | A final package cut once from one approved output version to a server-generated pathname under the private store's `exports/` prefix, downloadable only through exact-path short-lived grants until its policy-set expiry (brief §6.7, §14; invariant 7).     |

This table grows with the domain; treat missing terms as a gap to fill, not
as license to improvise definitions.

## Project invariants (don't violate)

Violations are defects, regardless of where they appear. 1–10 are product
invariants; 11–16 are settled architecture decisions (deliberate divergences
from the reference repository — never port a pattern that contradicts them).

1. **Generated assets are temporary by default;** permanence is an explicit,
   authorized human action.
2. **Promotion to the Library is explicit.** Iteration, download, export, or
   final approval never implicitly promotes an asset into future reference
   material.
3. **Uploads are untrusted until `uploading → quarantined → processing →
ready` completes.** Agents and users never consume a quarantined or
   unprocessed file as a reference. `rejected` is a terminal processing
   state.
4. **Only approved, permanent references enter OpenAI File Search.**
   Temporary workflow inputs may be analyzed directly but are never silently
   indexed. Removing or superseding an approved reference triggers
   de-indexing and reconciliation.
5. **Iteration always creates a new version or child generation with full
   lineage** (parent, feedback, sources with exact versions, prompt version,
   model configuration, response ID, workflow ID, usage). Outputs are never
   overwritten.
6. **Authorization is a server-side read of the verified Clerk session,** and
   every loader, action, workflow, and webhook continuation performs it.
   Access scopes live on the person in Clerk; no database row grants or
   withholds access, and nothing the browser supplies is trusted. A session
   with no recognized scope is denied rather than defaulted.
7. **No public or long-lived stored-object URLs.** Access to private files is
   short-lived and authorized. Object pathnames are server-generated.
8. **Uploaded active content (HTML, SVG, scripts) is never rendered or
   executed.** The UI shows safe raster previews (JPEG/PNG/WebP) produced by
   processing.
9. **A generation request commits its business state and an outbox event in
   one database transaction before any external work starts.** Workflow
   starts, provider calls, and callbacks use deterministic idempotency keys.
10. **No browser automation, crawling, or arbitrary-URL inspection exists in
    production.** Playwright exists only in CI. Users reference competitors
    via Library assets, file uploads, or pasted text — never a URL the system
    claims to visit.
11. **Production migrations run only in a controlled GitLab pipeline stage.**
    Vercel never runs migrations on build; no developer or agent machine may
    migrate production. "Who can cause a production schema change" is an
    explicit, gated, independently retryable pipeline step.
12. **The database driver is transaction-capable from day one.** Invariant 9
    and approval-state transitions need real transactions (`SELECT … FOR
UPDATE SKIP LOCKED` for the outbox dispatcher); batch-first idioms are
    not a substitute.
13. **Clerk authenticates and Clerk holds the access scopes; Neon mirrors
    identity only.** Invitation-only, Google SSO, public signup disabled,
    organizations off. The `users` row exists so later tables have an actor to
    point at, never so a query can decide what someone may do. There is no
    development-mode auth bypass, in any form — the one pattern this
    repository refuses to port from `growth-team-analytics`, enforced by
    `app/lib/auth/no-auth-bypass.test.ts`.
14. **Zod schemas are shared** (`app/schemas/`) across client, server, forms,
    webhooks, and OpenAI structured outputs. Client/server validation parity
    is a test priority, not hand-rolled per-surface readers.
15. **The product AI vendor is OpenAI behind versioned model-routing
    configuration** — never a hard-coded model, and never Anthropic SDK usage
    in product code.
16. **The application is the primary workflow delivery surface.** Employees
    see durable lifecycle state, progress, failures, retry needs, approvals,
    exports, and expiration in authorized in-app views; external messaging is
    not required for a workflow to be observable or operable.

## Task conventions

Load the matching files under
`.agents/skills/beauty-co-ai-ad-generator/rules/` for implementation conventions,
verification requirements, Git workflow, and environment safety. The shared
skill's routing table is the canonical index for Codex, Claude Code, and other
repository agents; provider directories contain only native configuration and
execution adapters.

## Gotchas an agent will hit

1. **Eight application routes are public and every other application page is
   behind the auth wall, with no way around it.** The React Router public set is
   `/sign-in`, `robots.txt`, the five `/api/cron/*` routes, and
   `/api/storage/uploads/handle`. The crons are
   authorized by a bearer secret because Vercel's scheduler has no account;
   the upload handler independently requires Clerk before grant issuance and
   Vercel's Ed25519 callback signature before completion. It is an
   allowlist: `app/routes/public-route-allowlist.test.ts` fails the build when a
   route joins it without a recorded reason. The Workflow build additionally
   emits exactly three generated protocol families outside React Router:
   `/.well-known/workflow/v1/flow` and `/step` are queue-only consumers that
   refuse ordinary HTTP requests, while `/webhook/[token]` is authorized by an
   unguessable capability path. `scripts/check-workflow-build-output.ts`
   collapses only exact duplicate copies of those approved routes and the
   Workflow Node-require banner when repeated integration build passes emit
   them, syntax-checks every generated function source, then rejects any
   missing, distinct additional, or conflicting generated Workflow
   route/function; deployed
   smoke tests require anonymous flow/step calls and an invalid webhook token
   to return 404. The dev server boots with no
   secrets but cannot serve: with the Clerk keys absent, the SDK's middleware
   refuses every request, `robots.txt` included. A protected page additionally
   needs a real Clerk session carrying at least one recognized access scope, and
   writes a `users` row on first arrival, so
   work on any page needs both the Clerk keys and the connection string injected
   — see [`docs/secrets.md`](./secrets.md); this project's Bitwarden secrets
   are named exactly as the variables that read them, so a bare `bws run --`
   prefix is the whole step in an interactive human shell. Agents must use the
   tool-specific safe execution path in `docs/secrets.md`. There is deliberately
   no `NODE_ENV` bypass, and
   `app/lib/auth/no-auth-bypass.test.ts` fails the build if one appears. Do not
   write DAOs or route loaders for tables the schema does not have — it holds
   the Clerk-synchronized identity slice, audit history, outbox, short-lived
   Blob upload intents, the Phase 2 asset-ingestion slice (assets, safe
   derivatives, immutable image representations, mutable representation jobs,
   and environment-specific retrieval projections), and the Phase 3
   generation-domain slice (governed products/audiences/funnels, brand and
   claim rules, prompt and model-route versions, generation policies, the
   exact-copy cohort registry, generation workflows/sources/attempts/outputs/
   files/provider operations, and the novelty fingerprint/reservation/decision/
   hash foundation), and the Phase 4 governance slice (approvals of immutable
   output versions, concept cooldowns bound to the one fingerprint that
   enforces them, single-use reuse authorizations, and export packages, plus
   the iteration, promotion, and generated-origin columns on the Phase 3 rows
   they describe), and nothing else. The Phase 3 tables are written only by
   the shared generation kernel behind the four deliverable workflows and read
   by the run pages and the Workflow Center; the Phase 4 tables and columns
   have no writer or reader yet, and the Phase 4 plan's later MRs add them
   without changing the schema. The
   Playwright smoke under `tests/e2e/` needs the
   same injection plus `E2E_CLERK_USER_EMAIL`, and
   `scripts/e2e-port-preflight.mjs` names whatever is missing; with
   `E2E_BASE_URL` set it targets a deployed build instead, which is how the
   pipeline's `preview-smoke` job runs it.
2. **`pnpm build` is the aggregate gate and it grows.** Every MR extends it;
   it must never break at a merge. `.husky/pre-push` runs it, so a red gate
   blocks pushes — that is the design, not an obstacle.
3. **A merge to `main` is not a delivery.** The `main` pipeline stages a
   production candidate and then waits, visibly, at the manual
   `production-migration` job; `production-promote` runs only after it. That
   job — nothing else, anywhere — is what may change the production schema
   (invariant 11): `pnpm db:migrate:prod` refuses every other environment,
   including local shells and merge-request pipelines, and the refusal paths
   are unit-tested in `app/lib/db/production-migrate.server.ts`. The database
   suite (`pnpm test:db`) still has no CI lane of its own — it runs only
   locally against the BWS-injected development `DATABASE_URL`, and the
   `migration-validation` job proves SQL validity against a throwaway
   container, not Neon. What the button-presser does know at merge time:
   `pnpm check:migration-safety` (part of `pnpm build`) screens every
   committed migration for destructive, old-code-breaking, and apply-risk
   statements, and a flagged file fails the gate unless
   [`docs/migration-safety.md`](./migration-safety.md) acknowledges it with a
   reason. And before the button unblocks at all, the `main` pipeline's
   `migration-rehearsal` job has already applied those same migrations to an
   ephemeral copy-on-write Neon branch of production data
   (`scripts/migration-rehearsal.ts`) — a red rehearsal means they do not
   apply to production data, so do not press the button; fix forward on a
   branch. See README § Delivery for the pipeline's operator surface.
4. **The reference repository (`growth-team-analytics`) is an influence,
   never an override.** Its conventions answer "how do we do X here" only
   where invariants 11–16 do not say otherwise, and it must never be
   modified from this repository.
