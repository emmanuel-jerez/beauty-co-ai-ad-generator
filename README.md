# Beauty Co. Growth Creative AI Workspace

## What it is

An internal web app where the Beauty Co. growth team uses AI to create on-brand marketing material: advertorials, ads, and creator briefs. It draws on a shared library of approved brand and product knowledge, so every draft starts from the right facts.

## Why it exists

The growth team needs a steady flow of new ads and content. Today, getting each piece right often needs one-off help from the brand team to check tone, product facts, scientific wording, visuals, and legal limits.

This app builds those rules into the process. Team members can move quickly on their own, while approved company knowledge keeps the output on-brand. Drafts stay separate from the approved library, and every step is recorded.

## Who uses it and what it produces

Only invited Beauty Co. employees can sign in. There are three kinds of users:

- **Creators** start new pieces of work, give campaign direction, and review and refine what the AI produces.
- **Reviewers** approve finished work and decide which files may join the shared library.
- **Administrators** manage products, audiences, brand and claim rules, and AI settings.

The app produces four kinds of deliverables:

- **Advertorials:** long-form articles written in an editorial style that promote a product.
- **Top-of-funnel (TOF) ads:** ads for people who don't know the brand yet.
- **Bottom-of-funnel (BOF) ads:** ads for people close to buying.
- **Creator briefs:** instructions for outside creators filming content.

Ads can include real AI-generated images as well as copy.

## How it works

1. **Build the library.** Employees upload reference files, such as product photos, brand examples, or competitor ads. Each file is safety-checked in an isolated environment before anyone sees it.
2. **Approve references.** A reviewer approves the files that should be reused. The AI then describes each approved image so it can be found by searching later.
3. **Start a piece of work.** A creator picks a deliverable type and fills in a short form: product, audience, funnel stage, angle, and so on. They pick approved library references, upload a one-off file, or paste text.
4. **AI generates the draft.** The work runs in the background. The app checks that the result is new enough (not a copy of a reference) and meets quality rules.
5. **Track and adjust.** The Workflow Center lists every run with its status. Creators can cancel a run or retry a failed one.
6. **Keep a record.** Every decision is logged. Generated drafts are temporary and private until approved.

### Status

The library and individual generation of all four deliverables are built. Turning generation on in production waits on a quality evaluation run by the team, which sets the final AI models and thresholds. Connected multi-piece campaigns ("Full Journeys") and other later features are planned; see [docs/product-brief.md](docs/product-brief.md) §25.

---

## For developers

**Detailed status:** Phase 1 foundation is complete: toolchain, agent guidance, docs system, app shell (React Router + Tailwind/shadcn, Sentry, unit and render tests with coverage floors), database (Neon + Drizzle, migrations, database tests), the Clerk auth wall with access scopes, audit and outbox machinery, the private Blob storage boundary, and the staged delivery pipeline (preview deploy → authenticated smoke → gated production migration → promote). Phase 2 Library ingestion covers upload, validation, review, approval, versioned image profiles, removal and supersession, and a rebuildable OpenAI File Search projection. Phase 3 individual generation is complete in code: governed configuration, atomic request and outbox commits, durable Vercel Workflow execution, live Clerk reauthorization, versioned OpenAI text and image operations, novelty and quality gates, immutable private temporary outputs, cancellation and audited retry, the four deliverable workspaces, and the Workflow Center. Promoting Phase 3 to production waits on the operator-owned evaluation gate (see [Individual generation](#individual-generation)).

### Reading order

1. [docs/product-brief.md](docs/product-brief.md) — the product and
   architecture source of truth (v1.0, 2026-08-14).
2. [docs/AGENTS.md](docs/AGENTS.md) — project orientation, repo map, and the
   numbered invariants. Written for agents, correct for humans.
3. [FOUNDATIONS.md](FOUNDATIONS.md) — the pre-code alignment record, retired
   to a pointer when Phase 1 completed.

### Getting started

Prerequisites: Node 24+, corepack (ships with Node), and — once you need
secrets — a Bitwarden Secrets Manager machine token in your OS keychain (see
[docs/secrets.md](docs/secrets.md)).

```bash
corepack enable pnpm
pnpm install --frozen-lockfile
pnpm dev
```

The dev server needs no `.env` file. `.env` files may only hold non-sensitive configuration (see [.env.example](.env.example)). It does need the Clerk keys injected, or it refuses every request, including the public routes. That is the intended fail-closed behavior. So in practice the last command is `bws run -- pnpm dev` (see [docs/secrets.md](docs/secrets.md)).

The public routes are `/sign-in`, `robots.txt`, the five scheduled (cron) routes, and Vercel Blob's dual-auth upload handler. Vercel Workflow separately exposes queue-only flow and step consumers and a capability-token webhook, all guarded in the final build output.

`pnpm install` also installs the Husky Git hooks. Use `pnpm` only, never `npm`, `npx`, `yarn`, or `bun`.

#### Database

The connection string is a credential, so it is fetched per-process from
Bitwarden rather than kept in a file, and every database command
(`pnpm db:migrate`, `pnpm test:db`, `pnpm db:studio`) needs it present as
`DATABASE_URL`. This project has its own Bitwarden machine account, and the
secret is named `DATABASE_URL` there too, so prefixing the command is the whole
step: `bws run -- pnpm db:migrate`. See
[docs/secrets.md](docs/secrets.md).

It points at the **development** Neon branch. That branch was reset from the
production state when it was created, but it is isolated from production and
its contents are disposable. Local migrations, database tests, seeds, and
debugging run only against that development branch; production migrations run
only through the manual gated GitLab job. Read the boundary in
[docs/secrets.md](docs/secrets.md) before changing either environment.

Changing the schema is always two steps: edit
[app/lib/db/schema.ts](app/lib/db/schema.ts), then `pnpm db:generate` and commit
the generated migration with its snapshot and journal. CI regenerates and fails
if the two ever disagree.

#### Storage

Browser uploads use short-lived grants for an exact, server-created quarantine
pathname. The server passes the request-scoped OIDC token and `BLOB_STORE_ID`
explicitly to every Blob operation and refuses to run when
`BLOB_READ_WRITE_TOKEN` exists. That token reaches a deployment as a request
header and a developer machine as `VERCEL_OIDC_TOKEN`, and the reader consults
both. Private reads receive exact-path short-lived URLs signed from a
server-held `get`-only delegation. The public completion callback also requires
`BLOB_WEBHOOK_PUBLIC_KEY` for signature verification. These values belong to
the Vercel runtime, not BWS or a repository `.env` file. See
[docs/secrets.md](docs/secrets.md) for setup and the remaining live-acceptance
checks.

A local server can read and write the BWS-backed development Neon branch, but
it is not a complete asset-ingestion environment. Browser upload, the signed
completion callback, Vercel's cron scheduler, private Blob access, and Sandbox
processing form one deployed runtime chain; this repository has no supported
file-free way to reproduce that chain locally. Create and process live
evaluation assets in a Vercel Preview deployment whose database has already
been migrated by the protected `main` pipeline.

Expired upload grants receive a bounded callback grace before cleanup. If the
expiry worker still finds an object whose signed callback has not arrived, it
reconciles the exact object's metadata into quarantine instead of deleting a
successful upload; the callback retry then becomes idempotent.

Approval makes both the reference row and its uploaded original permanent in
one database transaction. The expiry worker uses the same intent row lock as
approval and excludes permanent assets, so it cannot delete an original after
approval wins the race. Originals remain private and server-only; approval does
not create a browser URL for them. If Blob deletion has an uncertain outcome, or
succeeds but recording that outcome fails, the intent keeps its exclusionary
claim until a later sweep retries deletion and completion; approval cannot
mistake the missing original for an available one during recovery.

The non-sensitive upload type allowlist, byte ceiling, and quarantine window
can be narrowed with the variables documented in
[.env.example](.env.example). Their defaults are all processor-supported image
types, 25 MiB, and 24 hours.

Only a re-encoded derivative or a safe generated output is ever given a URL.
The read-grant operation accepts only typed preview paths or the exact
generated-output path shape, and originals are read server-side without signing
anything — so no URL for an uploaded file exists to leak. The browser reaches
both the Blob API and the private store directly, which is why the content
security policy names those two origins; without them an upload is refused
before it starts.

#### Individual generation

The protected `/generation` workspace commits a structured request and its
`generation.run.requested` outbox event in one transaction. It accepts approved
Library references, a one-workflow temporary upload, or bounded pasted text.
The request attempts an immediate generation-only dispatch, while the
`/api/cron/generation-launch` schedule recovers pending launches and durable
`generation.cancellation.requested` reconciliation. The kernel checkpoints at
most one new provider operation per Workflow step, reacquires the physical
execution lease before every chunk, and replays completed provider/Blob
receipts locally. Every durable continuation reauthorizes the original Clerk
user and session before an effect. Safe source-preview bytes are checked against
their persisted size and SHA-256 derivative receipt, and that derivative
identity is part of the governed execution authority. Terminal failure or
cancellation atomically closes any active attempt and pending provider receipt,
so child progress cannot outlive the workflow shown to the user.

An administrator provisions products, audiences, funnels, brand and claim
rules, immutable prompt/model versions, the active generation policy, and the
current exact-copy cohort at `/generation/configuration`. Provider models and
parameters live in those versioned rows rather than in application code.
Generation needs `OPENAI_API_KEY` plus the versioned secret registry
`GENERATION_EXACT_COPY_KEYS`; see [docs/secrets.md](docs/secrets.md). Generated
rasters are private, safe PNGs at immutable server-owned paths, and the status
page issues only short-lived exact-path read grants.

Each deliverable has its own protected workspace — `/advertorial`,
`/creator-brief`, `/tof-ad`, and `/bof-ad` — with structured brief fields, the
authorized source picker (approved Library references by exact pick or semantic
File Search, one-run temporary uploads, bounded pasted text), and a run page at
`<workspace>/<workflowId>` that shows durable progress, attempt lineage, the
accepted version, and safe provenance. The shell header links to all of them;
`/generation` remains the kernel-level entry point that accepts a raw
structured brief.

`/workflows` is the Workflow Center: every run the signed-in creator has
started, across all four deliverables, filterable by lifecycle state (active,
queued, running, completed, failed, cancelled, retrying) through the URL so a
view survives refresh. Each row carries attempt and accepted-attempt counts,
version and source counts, the temporary-retention expiry, the authored
failure classification, retry lineage, and a deep link to the run's own page,
which is the only place generated content appears. Cancel and retry are
server-authorized from the row, never from the form. Cancellation is the shared
lifecycle compare-and-swap, so a completed run asked to cancel stays completed
and a provider result arriving after cancellation wins is never published.
Retry commits a fresh run from the terminal run's persisted brief and sources
through the deliverable's own retry policy and lands on that fresh run; the two
are linked by a `generation.workflow.retried` audit record, which is what the
list reads to show "retry of" and "retried as" and to mark the original as
retrying while its latest retry is still active. The page polls while any
listed run is active and rests once all are terminal. Only creators have runs,
so the page answers 403 to other scopes, and an unknown filter is a 400 rather
than a silently empty list.

`pnpm exec tsx scripts/evaluations/run-phase-3-synthetic.ts` is the
deterministic half of the Phase 3 evaluation gate: it evaluates the
novelty-foundation synthetic corpus and the four deliverables' synthetic slices
twice through the shared versioned evaluator, requires the replay to reproduce
the first result exactly, and prints each dataset's versioned configuration
with its duplicate-detection, quality-after-filtering, and bounded-retry
metrics. The human-labeled held-out Beauty Co. corpus stays in its approved private
boundary and runs through the reviewer/admin-authorized held-out adapter.
Selecting production model routes, novelty thresholds, retention, and
budget/concurrency numbers (product brief §27) is an operator decision made
from those results and recorded as new versioned rows at
`/generation/configuration`, never as code; until that gate passes, the shipped
defaults are non-production configuration. Live acceptance of the deployed
system belongs on the shared Preview the protected `main` pipeline deploys:
start one run per deliverable, watch it in the Workflow Center, cancel one,
retry a failed one, and confirm generated images stay private before anyone
presses the production migration and promotion buttons.

#### Asset processing

A quarantined upload is validated and re-encoded in a disposable Vercel Sandbox
and ends as `ready` or `rejected` with a recorded reason. The order inside that
sandbox is the safety property: the image decoder is installed while the machine
can still reach the package registry, its network is then closed to `deny-all`,
and only after that does the uploaded file go in over the control plane. The
sandbox holds no credential of any kind, and the previews it produces are the
only bytes the UI is ever allowed to render.

The work is driven by the transactional outbox rather than by the request that
uploaded the file, so the scheduled dispatch route is where it happens. That
couples three numbers: the route's duration budget (300 seconds), the events one
sweep claims (2), and the attempts one event may cost inside one invocation (1,
so a second sandbox is the queue's decision rather than the dispatcher's).
`app/lib/processing/processing-policy.test.ts` holds the three together: it reads
the budget and the attempt count out of the route's own source, checks that the
route still asks for this batch size by name rather than falling back to the
dispatcher's much larger default, and asserts the product fits. None of the three
can be changed alone, and dropping one of them is a failing test rather than a
quietly oversized sweep.
At the fifteen-minute cadence that is roughly eight assets an hour; a faster
dispatch path is the fix for that, not a bigger batch.

A failure that is this deployment's fault — a sandbox that will not start, a
decoder that will not install, storage that is briefly unreachable — is retried
by the queue and never recorded as a rejection. `pnpm spike:sandbox` remains the
reference harness that proves deny-all networking and the decoder against the
real platform.

#### Reference library

`/library` is where an employee adds reference files and watches what happens to
them. It also lists the workspace's approved references. Reviewers and admins
see the global queue of ready candidates and can explicitly approve or decline
one; creators can see approved references but cannot submit a review decision.
Every decision is server-authorized and audited. Approval grants permanent
retention and makes the current derived profile eligible for File Search.

Approval also commits a versioned visual-profile job and its outbox event in
the same transaction. A separate one-minute cron reads only the existing safe
1600-pixel WebP preview server-side, sends those bytes inline to the OpenAI
Responses API under a strict structured-output schema, and persists an
immutable profile plus deterministic searchable Markdown. The artifact records
its source checksum, prompt/schema/model-route versions, provider response id,
model, and token usage. It remains non-authoritative derived evidence: visible
text is untrusted OCR, and neither it nor inferred product or brand observations
may grant approval, access, or claims truth.

Operational state lives on a separate mutable job. The Library shows pending,
ready, or failed enrichment without changing the approved reference itself;
reviewers and administrators can requeue a failed job under the same logical
identity. Configure the credential and evaluated model route described in
[docs/secrets.md](docs/secrets.md) wherever that cron runs.

A separate five-minute projection sweep uploads only that deterministic
Markdown as an OpenAI `user_data` File and attaches it to the configured stable
vector store. App-owned rows record desired presence, provider objects,
ingestion state, claims, and durable mutation identities before each provider
call. The sweep adopts ambiguous creates, polls indexing, removes superseded or
deleted references, repairs missing and excess provider state, and rebuilds
into a replacement store without treating OpenAI as the source of truth.
Semantic results are candidates only: the application rechecks the verified
Clerk scope and current database eligibility before returning them. Exact
selected-reference lookup skips semantic ranking but applies the same checks.
Configure the environment and vector-store coordinates described in
[docs/secrets.md](docs/secrets.md); provider excerpts and private image bytes do
not enter the retrieval boundary or logs.

The picker is a plain file input and a drop target — no upload library — driving
the presigned transport described above, and it refuses a format or a size the
deployment does not admit before anything is sent.

Below it, every file this person uploaded is listed with the state it is in:
uploading, quarantined, processing, and then ready or rejected with the recorded
reason. The page re-reads the server while anything can still move — every few
seconds while a transfer is being confirmed, every half minute afterwards,
because the next move belongs to the fifteen-minute dispatch cron — and stops
entirely once everything is terminal. A file that reaches quarantine and sits
there for a few minutes is the pipeline working, not a stall.

The only image the page can show is the thumbnail processing re-encoded,
fetched through a short-lived URL that authorizes that one object. An asset with
no derivative shows a placeholder; an original is never rendered.

### Scripts

| Command                            | What it does                                                                                                                                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                         | Vite dev server with the Sentry boot instrumentation preloaded (reporting stays off outside production).                                                                                                                                 |
| `pnpm build`                       | The aggregate quality gate: deploy/agent/lint/database/delivery/migration checks, the Nitro + React Router + Workflow production build, Workflow output validation, then Vercel cron validation.                                         |
| `pnpm typecheck`                   | `react-router typegen` then `tsc`, so it works in fresh worktrees.                                                                                                                                                                       |
| `pnpm test`                        | Unit + render suites once (`pnpm test:watch` to watch).                                                                                                                                                                                  |
| `pnpm test:render`                 | Render (jsdom) suite alone.                                                                                                                                                                                                              |
| `pnpm test:coverage`               | Unit + render under one merged v8 report, enforcing the ratchet floors in `vite.config.ts`.                                                                                                                                              |
| `pnpm test:db`                     | Database suite: migrates the development database, sweeps its reserved `db_test` namespace, then runs the suite. Needs the BWS-injected development `DATABASE_URL` — see [docs/secrets.md](docs/secrets.md).                             |
| `pnpm test:e2e`                    | The Playwright smoke. Against a self-started dev server by default (`bws run -- pnpm test:e2e` — it needs the Clerk keys and `DATABASE_URL`), or against a deployed build when `E2E_BASE_URL` is set, which is how the pipeline runs it. |
| `pnpm db:generate`                 | Generates a migration from the Drizzle schema. Commit the SQL, snapshot, and journal together.                                                                                                                                           |
| `pnpm db:migrate`                  | Applies pending migrations to the BWS-injected development database.                                                                                                                                                                     |
| `pnpm db:migrate:prod`             | The gated production migration. Refuses to run anywhere but the pipeline's manual `production-migration` job — running it locally demonstrates the refusal.                                                                              |
| `pnpm preview:write-marker`        | Stamps the smoke user's row on the preview branch with a synthetic timestamp, so the next sign-in has to rewrite it. Pipeline-only, like the resolver it uses.                                                                           |
| `pnpm preview:write-proof`         | Fails when that marker survived the smoke, which means the preview deployment read some other database. Pipeline-only.                                                                                                                   |
| `pnpm db:studio`                   | Drizzle Studio against that same development database. Needs `DATABASE_URL`.                                                                                                                                                             |
| `pnpm lint`                        | ESLint flat config, including the project-local rules in `eslint-rules/`.                                                                                                                                                                |
| `pnpm check:effect-diagnostics`    | `@effect/language-service` diagnostics over the whole project (`react-router typegen` first, so it works in fresh worktrees). The pipeline's `verify` job gates on it; no Git hook does.                                                 |
| `pnpm agent:check`                 | Validates the agent-guidance trees, docs links, plan lifecycle, and Codex specialist contract, and runs the tooling and hook test suites.                                                                                                |
| `pnpm agent:garden`                | Read-only documentation-gardener report (broken links, duplicated guidance, stale plans).                                                                                                                                                |
| `pnpm check:dependency-waivers`    | Release-age waiver shape and expiry check; the daily scheduled pipeline runs the expiry half.                                                                                                                                            |
| `pnpm vercel:check-cron-config`    | Reads the final Vercel Build Output to prove every scheduled route resolves to one function with an explicit `maxDuration`. Needs a build first.                                                                                         |
| `pnpm vercel:check-deploy-config`  | Pins the exact migration-free package-script graph Vercel may execute, rejects surrounding install/build hooks and repository overrides, disables git deploys, and pins `db:migrate:prod` to the gated CLI.                              |
| `pnpm workflow:check-build-output` | Deduplicates approved Workflow routes and its Node-require banner, syntax-checks generated functions, and verifies the private Workflow surface, React Router catch-all, manifest, and duration limits.                                  |
| `pnpm format` / `format:check`     | Prettier write / check.                                                                                                                                                                                                                  |

### Git hooks

- **pre-commit:** `lint-staged` (ESLint + Prettier on staged files, plus
  `pnpm typecheck`) and `pnpm audit --audit-level=high`.
- **pre-push:** `pnpm test:coverage` then `pnpm build`.

Never bypass hooks (`--no-verify`); the agent guard hooks block it and the CI
gate re-runs everything anyway.

### Working in this repo (devs & agents)

Every change ships as a GitLab merge request from a `<type>/<kebab-slug>`
branch; `main` is protected and merge requests require a green pipeline.
Commit subjects are imperative sentences without conventional-commit
prefixes. MR descriptions follow the repository template (see the git rule
file); after an MR is created, the independent MR review loop runs until a
fresh reviewer has no actionable feedback.

Agent guidance lives in three trees:

- `.claude/` — Claude Code: router skill, task rules, workflows, PreToolUse
  guard hooks (`git-guard`, `bws-guard`), settings allowlist.
- `.agents/` — canonical Codex skill: the same rules in Codex flavor, plus
  the git-proceed/review workflows and plan templates.
- `.codex/` — Codex CLI harness config: command-policy and stop-validation
  hooks, read-only specialist agents. Owned by Codex; Claude Code never
  edits it.

`CLAUDE.md` and `AGENTS.md` are the per-tool entrypoints; both put the
numbered invariants in [docs/AGENTS.md](docs/AGENTS.md) above everything but
direct user instructions.

### Dependencies

Exact-pinned, pnpm-only, frozen lockfile everywhere. A 7-day release-age gate
(`minimumReleaseAge`) applies to every dependency, with a dated waiver ledger
for security-patch exceptions and a daily scheduled expiry check. See
[docs/dependency-policy.md](docs/dependency-policy.md).

### Continuous integration

`.gitlab-ci.yml` runs three kinds of pipelines:

- **Merge requests** run the two merge gates and nothing else, with no
  secrets. **`verify`**: frozen install in a clean container, then
  `pnpm typecheck`, `pnpm check:effect-diagnostics`, `pnpm test:coverage`, and
  `pnpm build` — retries are allowed only for infrastructure failures, so a red
  pipeline always means the commit is red. **`migration-validation`**: applies the committed migrations
  to a throwaway Postgres container, then regenerates from the schema and
  fails if the two have drifted; it holds no credentials and never touches a
  real database.
- **`main` pushes** rerun both gates and then carry the delivery chain below.
- **The daily schedule** runs only **`dependency-waiver-expiry`**: a waiver
  expiring is a date event, not a commit event, so it must never redden open
  merge requests — and a red run means exactly one thing.

Every job that installs the workspace restores pnpm's content-addressed store
from a GitLab cache keyed by the lockfile and by whether the ref is protected.
`migration-validation` refreshes that cache after a successful install; the
other installing jobs only read it, so the delivery chain does not repeatedly
upload the same packages. The explicit protection-status key keeps an
unprotected merge request from seeding a cache consumed by protected `main`,
independently of GitLab's project-level protected-cache setting. A miss is only
a performance event: the existing frozen-lockfile install downloads everything
from the registry and performs the same checks. The daily
`dependency-waiver-expiry` job remains both install-free and cache-free, so its
one-red-means-one-thing contract gains no new failure mode.

Separately, Vercel's connected GitLab integration automatically builds every
non-`main` branch push and attaches its Preview URL to the merge request. Those
review deployments use the project's Preview-scoped environment variables and
do not run a GitLab delivery job or migrate any database. A merge request that
changes the schema can therefore need the current `main` schema migration to
land before its Preview URL becomes usable; the protected `main` pipeline
remains the only migration authority. Because unreviewed branch code executes
with those Preview-scoped runtime capabilities, repository write access is also
the trust boundary: limit it to team members and automation trusted with the
development Clerk instance, preview Neon branch, and private Preview storage.

For schema-changing asset work, the connected-Git review deployment is neither
a local-workflow substitute nor a live acceptance environment: it has the new
code before the shared Preview database has the new migration. Merge after the
normal review and merge gates, let the protected `main` pipeline migrate and
deploy shared Preview, and perform the live asset check there before anyone
runs the manual production migration or promotes the production candidate.

### Delivery

A merge to `main` flows through the staged pipeline (product brief §22.1):

1. **`deploy-preview`** ships the merge commit to a Vercel preview deployment,
   built remotely. Before it deploys, the job resolves the pinned preview Neon
   branch and passes that connection string to this one deployment, so the
   pipeline — not a dashboard row — decides which database a preview reads. The
   resolver
   ([scripts/preview-database.ts](scripts/preview-database.ts)) runs only in a
   protected `main` push pipeline and refuses any branch that could be
   production's: the pinned production id, the project's default branch, a
   Neon-protected branch, or a root branch. This is the one place a runtime
   connection string reaches a runner; it is always a non-production branch, and
   the job deletes it as soon as the Vercel CLI has it.
2. **`migration-rehearsal`** creates an ephemeral copy-on-write Neon branch
   of the production branch, applies the committed migrations to it with the
   same node-postgres transport the real migration uses, and deletes the
   branch in `after_script` regardless of outcome (every created branch also
   carries a one-hour `expires_at`, so a dead runner cannot leak one). Its
   fail-closed gate, fresh-child validation, and delete-only-its-own-branch
   rule live unit-tested in
   [scripts/migration-rehearsal.ts](scripts/migration-rehearsal.ts). **A red
   rehearsal means the committed migrations do not apply to production
   data: do not press the migration button.** Cancel the pipeline, fix
   forward on a branch, and let the next merge rehearse again — there is
   nothing to clean up, since the rehearsal never touches the production
   branch itself.
3. **`preview-migration`** applies those same committed migrations to the
   long-lived preview branch itself — the one `deploy-preview` resolved — so
   the smoke drives this commit against the schema it expects, and a branch
   cloned from production on 2026-08-25 does not sit on that day's schema
   forever. It runs on every `main` pipeline and no-ops when nothing is
   pending, and it waits for the rehearsal on purpose: **retry a red here
   once; a red that repeats behind a green rehearsal means the migrations
   apply to a copy of production data but not to preview's own** — a
   preview-data problem, remedied by the reset lever described under
   `NEON_PREVIEW_BRANCH_ID` below, and never a reason to press the production
   button. A single red can also be a connection timeout or a Neon blip, and a
   reset is a complete overwrite, so it is the repeat that earns one. Its
   refusals are the resolver's;
   [scripts/preview-migration.ts](scripts/preview-migration.ts) migrates only
   what the resolver returned and never logs the connection string.
4. **`preview-write-marker`** stamps the smoke user's `users.updated_at` on
   that same branch with a fixed, obviously synthetic timestamp
   (`2000-01-01T00:00:00.000Z`), so the sign-in the smoke is about to perform
   has to rewrite it. This is the setup for step 6, and it exists because the
   sign-in does not otherwise write on every run: identity sync refreshes that
   row only when it is absent or a day stale, so two merges in one day would
   leave the second pipeline reading the first one's evidence. If a person
   browsing preview data finds that date on a row, this is what put it there.
5. **`preview-smoke`** runs the authenticated Playwright suite against the
   preview URL once its schema is level: auth wall, security headers,
   `private, no-store`, robots deny-all, cron 401s, and a real Clerk sign-in
   reaching home with no CSP violation. Deployed mode exchanges the Vercel
   bypass secret once at the exact preview origin, then initializes every
   browser and request jar from the resulting host-scoped cookie; the raw
   secret is never a global Playwright header. Traces and the HTML report stay
   disabled because the derived cookie and Clerk session remain credentials;
   CI retains only failure screenshots and videos, never text contexts or
   whole result directories. Chromium binaries live in a separate GitLab cache
   keyed to the exact Playwright package version. The job still runs
   `playwright install --with-deps chromium` every time so Linux system
   dependencies are present; a cache hit skips the browser download, while a
   miss performs the complete install. When the Playwright package pin moves,
   update `PLAYWRIGHT_CACHE_VERSION` in `.gitlab-ci.yml` in the same change —
   the job fails before the smoke if those versions disagree rather than using
   a stale cache key.
6. **`preview-write-proof`** fails if that marker is still there. It can only
   have been replaced by a deployment writing to the branch `deploy-preview`
   resolved, so this is what turns "the `-e DATABASE_URL` we pass no longer
   wins" from invisible into a red job — today both it and the Vercel
   Preview-scoped row name the same branch, and an `-e` that is silently
   ignored looks exactly like one that works. **A red here does not block the
   production button, deliberately**: it says preview deployments may be
   reading some other _non-production_ database — production's is refused
   outright by any deployment that is not production — which has no bearing on
   whether production's schema should move. Two innocent causes look the same:
   a Clerk Backend API failure during the smoke (the profile refresh is
   best-effort by design), and two `main` pipelines overlapping, where the
   later marker lands after the earlier smoke. Re-run
   `preview-write-marker`, `preview-smoke`, and this job in that order to
   repeat the measurement; retrying this job alone cannot help, because the
   evidence is written during the smoke.

   Overlapping `main` pipelines are the shared cause of that second case and of
   a red `preview-migration` complaining that something already exists. Nothing
   serializes them: `resource_group: production` keeps the migration and promote
   jobs from overlapping across pipelines, and no job in the `preview` stage has
   an equivalent. Cancel a superseded pipeline rather than racing it. Making
   that mechanical — a `resource_group` on the preview jobs, pinned in
   [scripts/check-delivery-pipeline-config.mjs](scripts/check-delivery-pipeline-config.mjs)
   the way `production-migration` already pins its own — is the only real
   mitigation and is a pipeline-wide change with its own blast radius, so it is
   deliberately not done yet.

7. **`deploy-production-candidate`** stages a production build at its own URL
   (`--skip-domain`) without assigning the domain.
8. **`production-migration`** — the only thing anywhere that may change the
   production schema — waits for a person to press play only after the
   preview smoke, the migration rehearsal, and the production candidate all
   succeed. It then runs
   `pnpm db:migrate:prod`, whose fail-closed environment gate and explicit
   node-postgres migration transport are unit-tested in the
   [environment gate](app/lib/db/production-migrate.server.ts) and
   [migration runner](app/lib/db/node-postgres-migrate.server.ts). The button
   is informed, not just gated: every pipeline that reaches it has already had
   its committed migrations screened by the destructive-migration lint
   (`pnpm check:migration-safety`, part of `pnpm build`), which fails the
   merge gate on data-destructive, old-code-breaking, or apply-risk
   statements unless [docs/migration-safety.md](docs/migration-safety.md)
   carries a per-file acknowledgment with the reason — and, on `main`, those
   same migrations have just applied cleanly to a copy of production data.
9. **`production-promote`** assigns the migrated candidate built from the
   smoked commit to the production domain. It needs the candidate artifact and
   migration job, which is what makes "failed required checks block promotion"
   mechanical.

Vercel's Git integration is enabled for review branches and disabled for
`main` in [vercel.json](vercel.json)
(`git.deploymentEnabled: { "main": false }`). This gives merge requests an
automatic Preview URL without racing the protected pipeline's staged `main`
deployment. The deploy-config guard pins that exact split, pins the
package-script graph every Vercel build may execute, rejects install/build
lifecycle hooks, and runs before `pnpm build` and before either pipeline job
invokes the Vercel CLI. Dashboard overrides are the one surface no repository
check can see — keep the GitLab repository connected and leave the project's
build settings on the framework defaults.

Operator setup, all in GitLab **Settings → CI/CD → Variables** unless noted
(none of these reaches merge-request pipelines):

- `VERCEL_TOKEN` (masked, protected) — a deploy token for the Vercel project.
- `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` (protected) — from the project's
  settings; they replace interactive `vercel link`.
- `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` (secret key masked; both
  protected) — the **development** Clerk instance, which is the only kind
  that issues the Testing Tokens the smoke signs in with, and the instance
  the Preview environment already serves.
- `E2E_CLERK_USER_EMAIL` (protected) — a dedicated smoke user in that
  development instance whose `public_metadata.accessScopes` carries at least
  one scope. Its sign-ins write a real `users` row into whichever database the
  deployment under test reaches, which is why `deploy-preview` pins that
  database rather than inheriting it. Until 2026-08-25 the database it reached
  was production's — though no such row was ever found there, across the
  twenty-five pushes to `main` between this job arriving and that being fixed,
  which is a loose end recorded in
  [docs/production-data.md](docs/production-data.md) along with what preview
  did leave in production and how it was removed.
  `preview-write-marker` and `preview-write-proof`
  read this variable too: that row is the evidence they bracket the smoke to
  collect, so the value has to be the same user the smoke signs in as.
- `VERCEL_AUTOMATION_BYPASS_SECRET` (masked, protected) — required while the
  Vercel project has deployment protection enabled; created under the
  project's Deployment Protection settings.
- `NEON_API_KEY` (masked, protected) — the Neon API key `migration-rehearsal`,
  `deploy-preview`, `preview-migration`, `preview-write-marker`, and
  `preview-write-proof` share. Four of those five sit upstream of
  `preview-smoke`, so a Neon outage or a key rotated without updating this
  variable blocks the manual production button — and the red job will be named
  for preview rather than for Neon, so check this variable and Neon's status
  before reading such a stall as anything about the code being delivered. Create it **project-scoped**
  (Neon organization settings → API keys, restricted to this one project) so it
  can create and delete branches here and touch nothing else. Deliberately
  **not** environment-scoped to `production`: none of those jobs may declare
  that environment, and the delivery-pipeline guard fails the build if any does.
- `NEON_PROJECT_ID` (protected) — the Neon project the production branch
  lives in. An identifier, not a secret.
- `NEON_PRODUCTION_BRANCH_ID` (protected) — the production branch's id
  (`br-…`), pinned explicitly so the rehearsal refuses any create response
  whose parent is anything else, and so `deploy-preview` can refuse to hand it
  to a deployment. Also mark the production branch **protected** in the Neon
  console — an independent belt for the branch a CI job is allowed to copy, and
  a signal the preview resolver refuses on without consulting these ids. Treat
  it as a belt rather than a guarantee: Neon's protected-branches feature is
  plan-gated, and a response that omits the flag reads as unprotected.
- `NEON_PREVIEW_BRANCH_ID` (protected) — the id of the long-lived, non-production
  Neon branch preview deployments run on (named `preview`, a copy-on-write child
  of the production branch). `deploy-preview` refuses to start when it is unset
  or equal to `NEON_PRODUCTION_BRANCH_ID`. **Do not mark this branch protected
  in Neon** — that is the right instinct for a branch you do not want deleted,
  and it is exactly what the resolver refuses on, which would fail
  `deploy-preview` and leave the manual production button blocked behind a red
  `preview-smoke`. The branch is a snapshot rather than a follower, so
  `preview-migration` applies the committed migrations to it on every `main`
  pipeline before the smoke; nobody has to reset it after a schema change. The
  only other thing a pipeline writes to it is the marker in step 4 — one column
  of the smoke user's own row.
  **Resetting it from parent in the Neon console is the recovery lever**, for
  the two cases a migration cannot fix: preview's data has gone stale, or a
  reverted migration left the branch ahead of the committed set — Drizzle
  compares only timestamps, so a branch that is ahead applies nothing and
  reports nothing until a later migration fails on the leftover. Retry a red
  `preview-migration` once before reaching for it, since a connection timeout
  or a Neon blip reddens the job the same way, because a reset is a complete
  overwrite: every row preview wrote is gone, objects in the preview
  Blob store are orphaned, and Neon refuses it on a branch with children and for
  24 hours after the parent was restored from a snapshot. Connection details
  survive it, so this id and the Preview-scoped Vercel row stay valid, and the
  next `main` pipeline migrates the fresh copy.
- `DATABASE_URL` and `PRODUCTION_DATABASE_HOST` (masked/protected, **scoped
  to the `production` environment**) — the production connection string and,
  separately, its hostname. The migration gate refuses when the two disagree.
  `PRODUCTION_DATABASE_HOST` is also set as a readable Vercel variable, where it
  is what lets a non-production deployment recognize production's database and
  refuse to serve from it — under either of the two hostnames Neon gives that
  database, the direct one and the `-pooler` one, since the runtime guard
  normalizes that suffix away before comparing. The migration gate above does
  not: there the two values must agree exactly. Preview and Development are the
  scopes the runtime reads; a production deployment never consults it — see
  `docs/secrets.md`.
  GitLab also injects them into `production-promote` because both jobs share
  that environment for outdated-deployment protection; promote unsets them
  before starting any tool and removes them again at the Vercel CLI process
  boundary. `migration-validation` independently refuses any `DATABASE_URL`
  that is not its own throwaway container.
- Confirm **Prevent outdated deployment jobs** is enabled (Settings → CI/CD →
  Deployments; GitLab's default). The production resource group serializes
  deliveries but not their order, so this setting is what mechanically stops
  a superseded pipeline's migration/promote pair from putting an older
  candidate on the domain — cancel superseded pipelines rather than pressing
  their buttons either way.

### Secrets

No secrets in repository files, ever. Local development fetches secrets from
Bitwarden Secrets Manager per-process (`bws run --`); deployed runtime uses
Vercel sensitive environment variables. Read
[docs/secrets.md](docs/secrets.md) before touching anything
credential-shaped.
