# Phase 4: Iteration and Governance

```yaml
plan:
  id: phase-4-iteration-and-governance
  version: 1
  status: active # proposed | active | blocked | complete
  primary_consumer: codex
  repository: beauty-co-ai-ad-generator
  current_mr: null
  completed_mrs: [MR-01]
  next_mr: MR-02
  merge_order: [MR-01, MR-02, MR-03, MR-04, MR-05, MR-06, MR-07, MR-08]
  parallel_groups: [[MR-04, MR-05, MR-06]]
  branch: feat/phase-4-governance-foundation
  worktree: ../beauty-co-ai-ad-generator-feat-phase-4-governance-foundation
  head_ref: refs/heads/feat/phase-4-governance-foundation
  head_sha: resolve_from_head_ref # exact SHA, or resolve_from_head_ref for a self-checkpoint
  reviewed_head_sha: null
  updated_at: 2026-09-03T03:40:00Z
  checkpoint_phase: implementing
progress:
  MR-01: complete # pending | active | blocked | complete
  MR-02: pending
  MR-03: pending
  MR-04: pending
  MR-05: pending
  MR-06: pending
  MR-07: pending
  MR-08: pending
next_action: after MR-01 merges, start MR-02 from main; its first step is to
  confirm the landed L-1 and L-2 contracts (D-P4-7, D-P4-8) before reusing the
  retry commit path for the iterate action
```

## Executor Contract

- Startup: load repository rules and this plan; verify every lead an MR depends
  on before implementing it, together rather than one failure at a time.
- Implementation: one write owner per MR; treat every path, column, and API
  detail below as a lead unless the plan marks it verified, and correct the plan
  in the same branch when a load-bearing lead turns out to be wrong.
- Completion: satisfy the MR's exit conditions, record verification evidence,
  and run the independent GitLab MR review loop.
- Stop: preserve repository invariants, checkpoint evidence and safe
  alternatives, and request the minimum human decision or external state
  change.

## Objective

Deliver the product brief's Phase 4 (§25): a creator can refine a generated
output through conversational, versioned iteration that preserves full lineage;
a reviewer can approve or reject an immutable output version with feedback from
an in-app queue; approved and rejected concepts inform later generation cycles
through configurable cooldowns with similarity disclosure and an audited
authorized-reuse path; an authorized person can explicitly promote an approved
output into the Library or export it as a final package through short-lived
authorized downloads; temporary outputs, fingerprints, exact-copy hashes, and
export objects expire and are deleted according to versioned policy; and
scheduled reconciliation keeps Neon, the Blob store, and OpenAI state
consistent while every material event stays visible in authorized in-app views.

Done means the brief's §13 transitions for a generated temporary output exist
end to end: `iterated`, `approved final`, `promoted to Library`, and
`expired -> deleted`, each explicit, server-authorized, audited, and visible in
the Workflow Center and run pages, without any path that promotes, indexes, or
extends the life of an output implicitly.

## Scope Exclusions

- Full Journey parent/child orchestration, large-batch progress and partial
  retry, cross-deliverable consistency, version-comparison tooling across
  arbitrary versions, and evaluation dashboards (Phase 5). Phase 4 approvals
  show a version beside the parent it iterated on; a general comparison
  surface is Phase 5.
- Library collections. A schema comment in `app/lib/db/schema.ts` assigns
  `library_collections` to Phase 4, but §25 does not list them and the brief
  wins. They arrive when a promotion or Library need demonstrates them.
- Malware scanning, additional compliance controls, and document
  rasterization (post-launch hardening).
- External messaging or notifications. The application remains the delivery
  surface (invariant 16, §19.3).
- Automatic or implicit promotion, indexing, or retention extension of any
  output. Approval, export, download, and iteration never change
  `retention_class` (invariant 2).
- Final numbers §27 leaves unresolved (retention windows, cooldown durations,
  export formats, reuse permissions, role matrix). They must be explicit,
  versioned configuration selected by an operator, not literals in code.
- Production promotion of Phase 4 ahead of Phase 3's operator-owned evaluation
  gate (README § Individual generation). Phase 4 code may merge to `main`
  while that gate is open; the deployed acceptance in MR-08 depends on it.

## Initiative Invariants

Beyond all numbered invariants in `docs/AGENTS.md`, these dominate Phase 4:

- Every new product action (iterate, request approval, approve, reject,
  authorize reuse, promote, export, download) authorizes from the verified
  Clerk session in the loader or action, then re-reads current database truth.
  Browser-supplied output identifiers, approval state, retention state, or
  scope are never trusted; ownership and target kind come from the row.
- Outputs remain immutable. Iteration creates a new output version with a
  parent link, the feedback that caused it, exact sources and versions, prompt
  and model-route versions, response identifiers, workflow identifiers, and
  usage (§12). Nothing rewrites an existing output's content, files, or
  lineage.
- Approval decisions are stored before anything resumes or acts on them
  (§17). An approval targets one immutable output version, records who
  decided and why, and never mutates the output it judges.
- Promotion is the only writer of `retention_class = 'permanent'` on a
  generated output, and it is an explicit, audited human action by a scope the
  configured policy permits. Promoted material enters the Library through the
  same approval semantics and File Search boundary as uploaded references
  (invariants 2 and 4); nothing indexes a temporary output.
- Historical cooldown is enforced only while its enforcing representation
  exists. A cooldown never outlives the semantic fingerprint that enforces it;
  when fingerprint retention ends first, the cooldown ends and that end is
  audited (§13). A policy that would promise otherwise is rejected at
  validation, not at sweep time.
- Novelty failure is never evidence of novelty. Historical comparison, like
  active-cycle comparison, fails closed to `failed_unknown`, compares only
  within one embedding space, and records the nearest matches and outcome it
  used. Authorized reuse is an explicit, scoped, audited decision bound to one
  target run and one prior concept, never a standing bypass.
- Deletion removes bytes exactly and records that it did. A sweep deletes the
  exact server-generated pathnames it owns, never a prefix by guess, keeps the
  minimum non-sensitive audit record, and never makes a deleted output
  recoverable through a retained fingerprint or hash. A permanent output, its
  files, and its Library asset are never swept.
- Exact-copy hash expiry deletes the hash and records that coverage ended;
  cohort retirement happens only when no unexpired hash depends on it. The
  application never claims coverage it cannot execute.
- Export packages and downloads use server-generated immutable pathnames under
  the private store, are written once behind a persisted intent, and are read
  only through exact-path short-lived grants. No public or long-lived URL
  exists (invariant 7). Exports carry their own audit trail (§6.7).
- Scheduled work is bounded, claim-based, idempotent, and fails closed without
  `CRON_SECRET`. Each new cost class gets its own scheduled workload and
  budget rather than sharing an existing lane (Phase 3 D-P3-8 precedent).
- Workflow Center and run pages remain the truth surface: approval requested,
  accepted or rejected, export completed, expiration or cleanup, and
  reconciliation failures are visible, durable, and linked to the authorized
  record (§19.1), while revealing no private URL or content to an unauthorized
  session.

## Source Authority

1. `docs/product-brief.md` §6.5–6.8, §11 steps 13–14, §12, §13, §14, §15.6,
   §17, §19.1, §20, §25 Phase 4, §26, §27.
2. `docs/AGENTS.md` invariants 1–16 and the scheduled-jobs contract.
3. `.agents/skills/beauty-co-ai-ad-generator/SKILL.md` and the rule files it
   routes to (`db.md`, `route-modules.md`, `effect.md`, `auth.md`,
   `testing.md`, `react.md`, `frontend-interactions.md`, `docs-plans.md`).
4. The repository at `main` as verified below. Repository facts beat this
   plan's prose wherever they disagree.

## Architecture And Dependencies

### Verified baseline on `main` at `61474ec` (2026-09-03)

Each item below was confirmed by reading the code during planning. The MR
split rests on them.

- `generation_outputs` already carries the Phase 4 seams: `parent_output_id`
  (self-referencing, documented as the conversational lineage seam),
  `version_number` unique per workflow, `retention_class` defaulting to
  `temporary`, `expires_at`, `deleted_at`, and a CHECK holding
  `retention_class = 'temporary'` equivalent to `expires_at IS NOT NULL`. It
  has no approval, feedback, promotion, finalization, or export column, and no
  code path writes `permanent`.
- `generation_workflows` has no parent, feedback, or approval column and its
  status CHECK admits only `queued | running | cancel-requested | completed |
failed | cancelled`. Terminal runs never reopen; today's retry commits a
  fresh run linked only by the `generation.workflow.retried` audit record
  (Phase 3 DISC-P3-17).
- The strict `generationPolicyConfigSchema` in `app/schemas/generation-config.ts`
  carries `retention.outputRetentionDays`, `fingerprintRetentionDays`, and
  `exactCopyProtectionDays`, plus budgets and quantity, and has no cooldown,
  disclosure, or reuse-permission block; a unit test asserts that a
  `cooldowns` key is rejected. Adding the block is a versioned, additive
  schema change with the existing tests as the parity contract.
- `generation_fingerprints` has `expires_at` and no human outcome or cooldown
  state; its doc comment defers both to Phase 4. Nearest-match search in
  `app/lib/novelty/fingerprint-store.server.ts` is scoped to the owning
  workflow. `evaluateNoveltyPolicy` never emits `similar_with_disclosure` or
  `authorized_reuse`, although the novelty-decision CHECK already admits
  both. Exact-copy comparison is already cross-workflow and historical.
- No `approvals` or `exports` table exists. `STORAGE_PREFIXES` declares
  `library` and `exports` with no constructor and no writer. The Blob gateway
  exposes put, get, head, delete, signed-token, and presign operations only;
  there is no copy or move. `createReadGrant` refuses every pathname that is
  not a `previews/` derivative or a valid `generated/` output path, and grants
  live five minutes.
- The only implemented sweep is quarantine upload-intent expiry. Nothing
  deletes generated bytes, output rows, output-file write intents,
  fingerprints, or exact-copy hashes; `app/lib/db/retention.ts` holds audit
  and outbox retention constants with no consumer. Run pages already hide
  outputs that are deleted or past `expires_at` unless permanent.
- Library ingestion requires a `blob_upload_intents` row whose pathname is
  CHECK-pinned to `quarantine/{assetId}/original.{ext}`, and the `assets`
  purpose CHECK admits only `library_reference` and `workflow_input`. A
  generated output therefore cannot enter the Library through today's
  ingestion path without a new, server-owned entry.
- Library approval is reviewer-or-admin through
  `app/lib/assets/library-permissions.ts`, runs as a locked transaction that
  writes an audit record, and File Search projection is derived from approved,
  permanent, ready images with a current visual representation.
- Outbox event types are string constants with type-filtered claims; adding a
  lane means a constant and payload schema, a consumer, a scheduled workload
  policy, a public cron route, a `vercel.json` entry, the `docs/AGENTS.md`
  mirror row, and an `ALLOWED_PUBLIC_ROUTES` reason. `pnpm build` proves each
  cron path resolves to one function with an explicit `maxDuration`.
- The Workflow Center exposes exactly two server-authorized actions, cancel
  and retry, owner-scoped and creator-only. Output publication on run pages
  requires a completed workflow, an accepted attempt, no deletion, and either
  permanence or an unexpired `expires_at`.
- Every route is registered centrally in `app/routes.ts`, the public set is an
  exact allowlist test, and the Phase 3 pattern of path-disjoint feature
  directories with one serial integration owner is the proven way to run
  parallel MRs here.
- `scripts/check-migration-safety.mjs` fails `pnpm build` for any non-additive
  change to an existing table unless `docs/migration-safety.md` acknowledges
  the file. Every new CHECK or NOT NULL column Phase 4 adds to
  `generation_outputs`, `generation_workflows`, or `generation_fingerprints`
  will meet this gate.
- The evaluation harness runs the production `evaluateNoveltyPolicy` over
  labeled datasets and embeds the exact policy under test; nothing in code
  blocks policy activation on an evaluation result. Selection is an operator
  decision (Phase 3 D-P3-5), and that remains the contract for cooldown
  numbers.

### Load-bearing leads

These change the plan if wrong. Settle each before the MR that depends on it.

- L-1 (MR-01, MR-02) — settled by MR-01 (D-P4-7): iteration intent lives on
  `generation_workflows` as `parent_output_id` plus `iteration_feedback`,
  present together or absent together, with a composite key holding the
  parent's deliverable kind to the workflow's own. The child output's
  `parent_output_id` is held equal to its workflow's declared parent by
  `fk_generation_outputs_workflow_parent`. MR-02's kernel change is to copy
  the workflow's parent onto the output it persists; the brief context stays
  untouched.
- L-2 (MR-01, MR-02) — settled by MR-01 (D-P4-8): no lineage identifier or
  ordinal column. A version's position is derived by walking
  `parent_output_id` (a recursive query at this scale), so nothing Postgres
  cannot hold is asserted on the row.
- L-3 (MR-01, MR-04) — settled by MR-01 (D-P4-9): human outcome and cooldown
  state live in `generation_concept_cooldowns`, one row per decided approval,
  naming the approval, output, attempt, enforcing fingerprint, that
  fingerprint's copied expiry, policy, and `cooldown_until`, with
  `cooldown_until <= fingerprint_expires_at` as a CHECK. Authorized reuse is
  `generation_reuse_authorizations`, one per prior output per target run,
  with its own `permits_exact_copy` decision and single consumption.
- L-4 (MR-05): how promoted bytes become a Library asset. Because ingestion
  requires an upload intent at a quarantine pathname, promotion needs either a
  server-owned intent path that admits generated bytes into the sandbox
  processing boundary (gaining derivatives, checksum, and visual
  representation for free) or a direct `ready` asset creation that reuses the
  generated PNG as its own safe raster. The first reuses invariant 3's
  boundary; the second must prove equivalence. Also confirm whether the new
  asset needs a third `purpose` value or is a `library_reference` with a
  recorded generated origin.
- L-5 (MR-05): text promotion. §6.2 lists approved advertorials and ads as
  Library material, but the Library's processing, derivatives, and File
  Search projection cover images only. Confirm whether Phase 4 promotes text
  outputs as permanent generation records without a File Search projection,
  or whether a text representation and projection kind are in scope. This is
  decision D-P4-3 below and needs the owner.
- L-6 (MR-06): export execution boundary. Packaging is small at this scale,
  but if the package builder exceeds a request budget it must move behind the
  outbox and Workflow boundary with a persisted write intent, like generated
  images. Measure before choosing.
- L-7 (MR-07): whether `pnpm agent:check` mechanically diffs the `vercel.json`
  crons against the `docs/AGENTS.md` mirror table. `docs/AGENTS.md` says it
  does; the planning search found only the build-output check. Confirm, and
  fix whichever side is wrong.
- L-8 (MR-03, MR-08) — settled by MR-01 (D-P4-10): a derived facet. The
  workflow status CHECK is unchanged; `approvals.generation_workflow_id` is
  repeated on the row (held to the output's workflow by a composite key) so
  the Workflow Center joins approvals by the workflow it already reads.

### Dependency graph and merge order

```text
MR-01 foundation
  └─ MR-02 conversational iteration
       └─ MR-03 approval queue and finalization
            ├─ MR-04 historical creative memory   ┐
            ├─ MR-05 promotion to the Library      ├─ parallel, path-disjoint
            └─ MR-06 exports and downloads         ┘
                 └─ MR-07 retention sweep and reconciliation
                      └─ MR-08 integration and Phase 4 acceptance
```

MR-01 through MR-03 are serial because each defines a contract the next
consumes: schemas, then lineage, then approval outcomes. MR-04, MR-05, and
MR-06 all consume approval outcomes and are otherwise independent; they run in
parallel under the ownership contract below. MR-07 needs permanence and export
objects to exist before it can prove what it must never delete. MR-08 is the
sole route-registry and navigation integrator, as MR-07 was in Phase 3.

### Shared-surface ownership contract

- `app/lib/db/schema.ts`, generated migrations, `app/schemas/`, and
  `docs/migration-safety.md` are frozen after MR-01. A later MR that needs a
  schema correction stops, merges the correction serially, and rebases; it
  does not carry it inside a parallel branch.
- `app/routes.ts`, `app/routes/public-route-allowlist.test.ts`,
  `app/routes/protected-route-cache.test.ts`, the navigation items, and the
  Workflow Center filters belong to MR-03 (for `/approvals`) and MR-08 (for
  everything after). MR-04, MR-05, and MR-06 deliver unregistered route
  modules and path-disjoint feature directories, as Phase 3's MR-05 and MR-06
  did.
- Run-page and approvals-page compositions are edited by MR-02, MR-03, and
  MR-08 only. Parallel MRs expose their controls as components the integrator
  composes, and prove them with render tests against a route stub.
- `vercel.json`, the `docs/AGENTS.md` cron table, and cron route modules are
  edited by MR-07 only.
- The active plan `docs/plans/desktop-ui-ux-remediation.md` has one pending
  MR touching the desktop shell and keyboard interactions, and
  `docs/plans/ci-pipeline-performance.md` has two pending MRs touching CI
  configuration. Phase 4 MRs must not edit the shell layout or `.gitlab-ci.yml`
  while those are open; coordinate rather than race.

### Operator prerequisites and decision gates

- Phase 3 production promotion (README § Individual generation) is owned by
  Emi and the growth/brand reviewers and gates MR-08's deployed acceptance,
  not MR-01 through MR-07 development.
- §27.2 retention windows for outputs, exports, fingerprints, and hashes, and
  §27.12 cooldown durations per outcome, disclosure band, and authorized-reuse
  permissions, are selected as versioned policy rows through the evaluation
  gate. MR-01 makes them expressible; MR-04 and MR-07 make them enforceable;
  the numbers themselves are an operator decision.
- §27.4 role matrix: who may request approval, approve, promote, export, and
  authorize reuse. The plan's default is creator requests and exports their
  own work, reviewer or admin approves, promotes, and authorizes reuse; it is
  configurable policy, not code, and MR-03 must confirm the default with the
  owner before shipping the queue.
- §27.7 export formats. MR-06 ships one documented default format set as
  versioned configuration; the final set is the owner's call.

## MR Contracts

### MR-01: Governance domain foundation

```yaml
mr:
  id: MR-01
  status: complete
  depends_on: []
  parallel_with: []
  objective: persist every Phase 4 fact the later MRs read, as frozen shared
    schema and validation contracts, without exposing any product action
  owns:
    [
      app/lib/db/schema.ts,
      app/lib/db/migrations/,
      app/lib/db/retention.ts,
      app/schemas/,
      docs/migration-safety.md,
    ]
  must_not_touch: [app/routes.ts, app/routes/, app/features/, vercel.json]
  next_action: none — delivered on feat/phase-4-governance-foundation; the
    schema and app/schemas/ are frozen from here
```

Requirements:

- Represent approvals as first-class rows targeting one immutable output
  version: who requested, who decided, the decision, the feedback, and
  timestamps, with Postgres holding "one open approval per output" and
  "decided rows name a decider" (§20 `approvals`, §13).
- Represent exports as rows with a server-generated immutable pathname under
  the private store, format version, status lifecycle, checksum, requester,
  and expiry (§20 `exports`, §14, §6.7).
- Persist iteration intent at commit: the parent output and the feedback a
  fresh run refines (L-1), so a child output's lineage is complete before any
  provider call.
- Persist human outcome and cooldown state for creative memory (L-3) so a
  later cycle can find approved and rejected concepts whose cooldown is
  active, in one embedding space, without reading output content.
- Extend the versioned policy document with cooldowns per outcome, a
  disclosure band, and reuse permissions, and reject at validation any policy
  whose cooldown exceeds its fingerprint retention (§13, §27.12). Keep the
  existing strictness so an unknown block still fails.
- Extend `app/lib/db/retention.ts` with the export and cleanup windows the
  sweep will read, each a documented default with a reason (§27.2).
- Grow the audit action vocabulary for iteration, approval, reuse, promotion,
  export, download, expiry, and reconciliation, in the existing dotted
  namespace style, with metadata that stays inside the safe-metadata rules.
- Acknowledge every flagged migration in `docs/migration-safety.md` with a
  reason; do not weaken the check.

Verification:

- [x] `pnpm test:db` — `app/lib/db/governance-schema.db.test.ts` proves each
      of those refusals by constraint name, plus the iteration pair, the
      parent-kind and workflow-parent keys, promotion pairing, reuse
      consumption, export verification facts, and generated-origin assets; 21
      of 22 suites green, and the Phase 3 kernel suite green only with
      `--testTimeout=180000` (DISC-P4-12, pre-existing on `main`)
- [x] `pnpm test` — Zod parity for the new policy block, approval, export,
      iteration, promotion, creative-memory, and retention-sweep schemas,
      including rejection of an unknown block and of a cooldown longer than
      fingerprint retention
- [x] `pnpm build` — migration-safety (two acknowledged files), agent, db
      test entry-point, and cron checks green

Exit when:

- `main` carries the frozen Phase 4 schema and validation contracts, every
  new table and column has database-suite coverage, and no route, page, or
  action exposes them yet. Delivered: `approvals`, `exports`,
  `generation_concept_cooldowns`, `generation_reuse_authorizations`, the
  iteration columns on `generation_workflows`, the promotion columns on
  `generation_outputs`, the generated-origin columns on `assets`, and the
  optional `creativeMemory` and `retention.exportRetentionDays` policy blocks.

### MR-02: Conversational iteration

```yaml
mr:
  id: MR-02
  status: pending
  depends_on: [MR-01]
  parallel_with: []
  objective: a creator refines a completed output with feedback and gets a
    new, fully linked version that never overwrites the prior one
  owns:
    [
      app/lib/generation/,
      workflows/,
      app/features/text-deliverables/,
      app/features/ad-deliverables/,
      app/routes/*-workflow.tsx,
      app/features/workflows/,
    ]
  must_not_touch:
    [app/lib/db/schema.ts, app/schemas/, app/routes.ts, vercel.json]
  next_action: confirm the landed L-1 and L-2 contracts (D-P4-7, D-P4-8) —
    `generation_workflows.parent_output_id` and `iteration_feedback`, the
    child output's parent held by `fk_generation_outputs_workflow_parent`,
    `generationIterationSubmissionSchema` and `ITERATION_AUDIT_ACTIONS` in
    `app/schemas/iteration.ts` — then reuse the retry commit path for the
    iterate action
```

Requirements:

- From a run page showing a visible accepted output, the creator who owns the
  run submits bounded feedback and the action commits a fresh run that names
  the parent output and the feedback in the same transaction as its outbox
  event (invariant 9). The existing retry path, which rebuilds a run from
  persisted truth, is the lead for the mechanism.
- The kernel passes the parent output and feedback to the model as refinement
  context and to novelty as active-cycle avoidance context, while structured
  campaign context from the form is preserved unchanged (§6.4, §12).
- The child output records `parent_output_id`, its lineage position (L-2),
  exact sources with versions, prompt and model-route versions, response and
  workflow identifiers, and usage. The parent is untouched.
- Run pages show the lineage chain: which version this is, what feedback
  produced it, and links to parent and children, each authorized by ownership.
  The Workflow Center marks a run as an iteration of another.
- An iteration of a run that consumed single-use temporary uploads is refused
  with authored feedback, matching the existing retry rule, unless the sources
  are still valid.

Verification:

- [ ] `pnpm test:db` — iterate commit persists parent, feedback, and the
      outbox event atomically; the child output's lineage columns are set and
      the parent row is byte-identical afterward
- [ ] `pnpm test` and `pnpm test:render` — feedback validation, lineage
      rendering, and refusal messages
- [ ] Deployed Preview: iterate an advertorial and a TOF ad; the run page shows
      version two with its feedback and the original remains openable

Exit when:

- Every deliverable kind can be iterated from its run page with a persisted
  parent and feedback, the child is a distinct version, and the original is
  never mutated.

### MR-03: Approval queue and finalization

```yaml
mr:
  id: MR-03
  status: pending
  depends_on: [MR-02]
  parallel_with: []
  objective: creators request approval of a version, reviewers decide it
    with feedback from an in-app queue, and every surface reflects the state
  owns:
    [
      app/features/approvals/,
      app/routes/approvals.tsx,
      app/routes.ts,
      app/routes/public-route-allowlist.test.ts,
      app/routes/protected-route-cache.test.ts,
      app/components/WorkspaceNavigation/,
      app/features/workflows/,
      app/routes/*-workflow.tsx,
    ]
  must_not_touch: [app/lib/db/schema.ts, app/schemas/, vercel.json]
  next_action: confirm the §27.4 default with the owner, then build the
    reviewer queue on the Library review-queue pattern over the landed
    `approvals` contract (`app/schemas/approval.ts`); on a decision, write the
    `generation_concept_cooldowns` row MR-04 reads only when the active policy
    carries `creativeMemory` and the output has a fingerprint in that policy's
    space, shortening `cooldown_until` to the fingerprint's expiry and
    auditing the truncation (D-P4-9, D-P4-11)
```

Requirements:

- A creator requests approval for a visible accepted output they own; the
  request is stored and audited before anything else happens (§17). One open
  request per output.
- Reviewers and admins see a protected `/approvals` queue of open requests,
  each showing the version under review beside the parent version it iterated
  on and the feedback that produced it (§6.6), with safe rasters through
  exact-path short-lived grants only.
- Approve marks the version approved final; reject requires feedback. Both
  are transactional, audited, and idempotent against a stale queue (a decided
  request returns a 409-style authored refusal, as the Library queue does).
- Neither decision changes `retention_class`, `expires_at`, or File Search
  state (invariant 2). Whether approved-final outputs receive a distinct
  retention window is decision D-P4-4, expressed in policy, not code.
- Rejection feedback is available to the creator as the prefilled input for
  MR-02's iterate action, and both outcomes become inputs to MR-04.
- Run pages show approval state and history; the Workflow Center shows
  waiting-for-approval, approved, and rejected (§6.5, §19.1) through the
  representation L-8 settles, with a URL-stable filter.
- Scope policy lives in one permissions module like
  `app/lib/assets/library-permissions.ts`; non-permitted scopes receive 403.

Verification:

- [ ] `pnpm test:db` — request, approve, reject, and duplicate-request paths
      with audit rows; retention columns unchanged after approval
- [ ] `pnpm test:render` — queue, empty state, side-by-side, and decision
      forms against a route stub
- [ ] `pnpm test` — public allowlist and protected cache tests pass with the
      new route
- [ ] Deployed Preview: a creator requests approval, a reviewer approves one
      version and rejects another with feedback, and both run pages and the
      Workflow Center reflect it after refresh

Exit when:

- Approval requests and decisions are durable, audited, scope-enforced, and
  visible in the queue, the run page, and the Workflow Center, and no
  decision changes retention or indexing.

### MR-04: Historical creative memory

```yaml
mr:
  id: MR-04
  status: pending
  depends_on: [MR-03]
  parallel_with: [MR-05, MR-06]
  objective: approved and rejected concepts inform later cycles under
    configurable cooldowns, with disclosure and an audited reuse path
  owns:
    [
      app/lib/novelty/,
      app/lib/evaluations/,
      scripts/evaluations/,
      app/features/creative-memory/,
    ]
  must_not_touch:
    [
      app/lib/db/schema.ts,
      app/schemas/,
      app/routes.ts,
      app/routes/,
      app/features/approvals/,
      app/components/WorkspaceNavigation/,
    ]
  next_action: confirm the landed L-3 contract (D-P4-9) —
    `generation_concept_cooldowns`, `generation_reuse_authorizations`, and the
    optional `creativeMemory` policy block, whose absence means no historical
    cooldown is enforced and no reuse may be authorized (D-P4-11) — then widen
    nearest-match search from the owning workflow to fingerprints with an
    active cooldown in the policy's embedding space
```

Requirements:

- An approval or rejection records the human outcome against the output's
  fingerprints and derives the cooldown end from the active policy's
  per-outcome duration, never exceeding fingerprint expiry (§13).
- Candidate and output novelty compare against the active cycle and against
  historical fingerprints whose cooldown is active, in the same embedding
  space only; compatible spaces are the policy's, incompatible ones are never
  compared (§15.6).
- The policy's decision vocabulary becomes fully reachable: a candidate inside
  the block band is `no_acceptable_candidate` unless reuse is authorized; one
  inside the disclosure band proceeds as `similar_with_disclosure` with the
  nearest historical match recorded; an authorized match is
  `authorized_reuse`. Provider or comparison failure remains `failed_unknown`.
  The quality floor still wins over weak-but-different output.
- Disclosure on run pages names the prior concept safely: identifiers, the
  outcome and date, and the distance, never another run's content or file
  URL, and only to a session authorized for the current run.
- Authorized reuse is an explicit action by a policy-permitted scope, bound
  to one prior concept and one target run before launch, audited, and
  consumed exactly once. It never bypasses exact-copy protection past
  expiry without its own audited decision (§13).
- Evaluation datasets gain human-labeled cooldown and disclosure cases, and
  the deterministic Phase 3 script grows to report cooldown effectiveness so
  the operator can select cooldown numbers from evidence.

Verification:

- [ ] `pnpm test:db` — historical matches found only within cooldown and
      embedding space; reuse consumed once; cooldown end never exceeds
      fingerprint expiry
- [ ] `pnpm test` — policy precedence across all five outcomes; replay of the
      synthetic evaluation is identical run to run
- [ ] `pnpm exec tsx scripts/evaluations/run-phase-3-synthetic.ts` — reports
      the cooldown metrics for every dataset

Exit when:

- A rejected concept is avoided in a later run while its cooldown is active,
  disclosure and authorized reuse are observable on the run page, and the
  evaluation harness measures the behavior.

### MR-05: Promotion to the Library

```yaml
mr:
  id: MR-05
  status: pending
  depends_on: [MR-03]
  parallel_with: [MR-04, MR-06]
  objective: an authorized person explicitly promotes an approved output into
    the governed Library, and nothing else ever makes an output permanent
  owns:
    [
      app/lib/assets/,
      app/lib/storage/,
      app/lib/processing/,
      app/features/promotion/,
    ]
  must_not_touch:
    [
      app/lib/db/schema.ts,
      app/schemas/,
      app/routes.ts,
      app/routes/,
      app/features/approvals/,
      app/lib/novelty/,
    ]
  next_action: settle L-4 and decision D-P4-3 before writing the entry path;
    the schema side is landed — `generation_outputs.promoted_at` and
    `promoted_by_user_id` pair with `retention_class = 'permanent'`, and
    `assets.generated_from_output_id` / `generated_from_output_file_id` record
    the origin of a promoted Library reference (one asset per generated file)
```

Requirements:

- Promotion is available only for an approved-final output, only to a scope
  the policy permits, and only as an explicit action with a recorded reason.
  It sets the output permanent in the same transaction that creates its
  Library entry and writes the `promoted to Library` audit fact (§13).
- Image files of a promoted output become Library assets through a
  server-owned entry path (L-4) that yields the same facts an uploaded
  reference has: checksum, safe derivatives, and eligibility for the visual
  representation and File Search projection under existing reconciliation
  (invariant 4). The generated bytes at their `generated/` pathname are never
  overwritten or exposed through a new URL shape.
- Text promotion follows decision D-P4-3.
- Promoted assets record their generated origin so lineage survives in both
  directions: from the Library entry to the output, and from the output to the
  asset.
- Removal or supersession of a promoted reference uses the existing Library
  governance and de-indexing path; it does not delete the generated output's
  own record.
- Iteration, download, export, and approval have no path to this code
  (invariant 2), and a temporary output can never reach it.

Verification:

- [ ] `pnpm test:db` — promotion is atomic with permanence and audit; a
      temporary or unapproved output is refused; the resulting asset is
      approved and permanent and appears in the projection reconciler's
      desired set
- [ ] `pnpm test:render` — promote control and refusals against a route stub
- [ ] Deployed Preview: promote an approved TOF image; it appears in the
      Library and later in File Search retrieval for a new run

Exit when:

- An approved output can be promoted exactly once by an authorized person,
  the Library and File Search reflect it through existing reconciliation, and
  no other action changes retention class.

### MR-06: Exports and downloads

```yaml
mr:
  id: MR-06
  status: pending
  depends_on: [MR-03]
  parallel_with: [MR-04, MR-05]
  objective: a final package for an approved output can be built, audited,
    and downloaded through short-lived authorized access only
  owns: [app/lib/exports/, app/features/exports/, app/routes/exports.tsx]
  must_not_touch:
    [
      app/lib/db/schema.ts,
      app/schemas/,
      app/routes.ts,
      app/features/approvals/,
      app/lib/novelty/,
      app/lib/assets/,
    ]
  next_action: settle L-6 by measuring package size and build time, then
    choose the execution boundary; the `exports` row is the persisted write
    intent (`app/schemas/export.ts`), and its `expires_at` comes from the
    active policy's `retention.exportRetentionDays`, whose absence refuses the
    export rather than inventing a window (D-P4-12)
```

Requirements:

- An export targets one approved-final output version, is requested by an
  authorized person, and persists its row and write intent before any bytes
  are written (§17). Its pathname is server-generated under `exports/` and
  written once.
- The package contains the output's copy, its image files, and a provenance
  manifest (versions, sources, prompt and model-route versions, response and
  workflow identifiers) in the configured format version (§27.7). Formats are
  versioned configuration with a documented default.
- Downloads are exact-path, short-lived grants like previews, issued only to a
  session authorized for that export, and each download is audited (§6.7).
  `createReadGrant`'s pathname allowlist grows to `exports/` deliberately.
- Export completion and failure are durable and visible in-app (§19.1); an
  export of a still-temporary output records the expiry it inherits from
  policy.
- If L-6 shows packaging needs a durable boundary, it uses the outbox and
  Workflow pattern already used for generated images rather than a second
  queue.

Verification:

- [ ] `pnpm test:db` — export row, write intent, completion, and download
      audit; a refusal for an unapproved output
- [ ] `pnpm test` — manifest content and format-version validation; grant
      refusal for a non-export pathname outside the allowlist
- [ ] Deployed Preview: export an approved advertorial, download it through
      the grant, and confirm the grant expires

Exit when:

- Approved outputs can be exported and downloaded only through authorized,
  short-lived access, every export and download is audited, and the export
  surface shows durable state.

### MR-07: Retention sweep and reconciliation

```yaml
mr:
  id: MR-07
  status: pending
  depends_on: [MR-05, MR-06]
  parallel_with: []
  objective: temporary material expires and is deleted exactly as policy says,
    and Neon, the Blob store, and OpenAI state are reconciled on a schedule
  owns:
    [
      app/lib/retention/,
      app/routes/api.cron.*,
      vercel.json,
      docs/AGENTS.md,
      app/routes.ts,
      app/routes/public-route-allowlist.test.ts,
    ]
  must_not_touch: [app/lib/db/schema.ts, app/schemas/, app/features/]
  next_action: settle L-7, then design one claim-based sweep per cost class;
    note that `generation_concept_cooldowns` rows restrict their fingerprint,
    so the fingerprint sweep deletes a due cooldown (auditing
    `generation.cooldown.ended`) before the fingerprint it names, and that
    `app/lib/db/retention.ts` deliberately holds no window for generated
    material (D-P4-12)
```

Requirements:

- Expired temporary outputs: delete their exact generated pathnames, mark the
  row deleted, keep the minimum audit record, and never touch a permanent
  output or one with an open approval or in-flight export (§13). Due
  output-file write intents with no successful output are reconciled as
  orphan bytes.
- Expired fingerprints are removed; if a cooldown still claimed enforcement
  through that fingerprint, the cooldown ends and the end is audited (§13).
- Expired exact-copy hashes are deleted with a coverage-ended audit record;
  a cohort with no remaining dependents may be retired, audited (§13).
- Expired exports and expired temporary Library uploads follow the same exact
  deletion and audit rules. Audit and outbox history follow
  `app/lib/db/retention.ts`.
- Reconciliation compares the `generated/` and `exports/` inventories with
  database truth, repairs orphans and records missing objects, and confirms
  promoted permanence has no swept file, following the claim-and-receipt shape
  of the retrieval-projection reconciler.
- Each sweep is its own scheduled workload with claim limit, timeout, and
  budget, fails closed without `CRON_SECRET`, is registered publicly with a
  reason, and appears in `vercel.json` and the `docs/AGENTS.md` mirror.
- Reconciliation failures and cleanup outcomes are visible in an authorized
  in-app view (§19.1); at minimum run pages and the Workflow Center show
  expiry and deletion state for a run's outputs.

Verification:

- [ ] `pnpm test:db` — sweeps claim under `SKIP LOCKED`, delete only owned
      pathnames, skip permanent and in-flight rows, and write the audit rows;
      cooldown ends when its fingerprint expires
- [ ] `pnpm test` — cron routes refuse without the secret; the sweep policies
      are exercised; the public allowlist matches
- [ ] `pnpm build` — cron config check proves each new path has one function
      with an explicit `maxDuration`
- [ ] Deployed Preview: an output past a short test window is deleted, its
      run page says so, and a promoted output survives the same sweep

Exit when:

- Every retention class in policy has a sweep that enforces it exactly, the
  Blob store and Neon agree after reconciliation, and the outcomes are visible
  in-app.

### MR-08: Integration and Phase 4 acceptance

```yaml
mr:
  id: MR-08
  status: pending
  depends_on: [MR-04, MR-05, MR-06, MR-07]
  parallel_with: []
  objective: compose the parallel deliverables into the run pages, approvals
    queue, Workflow Center, and navigation; prove Phase 4 end to end
  owns:
    [
      app/routes.ts,
      app/routes/,
      app/features/,
      app/components/WorkspaceNavigation/,
      README.md,
      docs/AGENTS.md,
      docs/plans/phase-4-iteration-and-governance.md,
    ]
  must_not_touch: [app/lib/db/schema.ts, app/schemas/]
  next_action: register the exports route, compose promote, export, and
    disclosure controls, then run the acceptance matrix
```

Requirements:

- Register every unregistered Phase 4 route module, add navigation, and
  compose the promote, export, disclosure, and reuse controls into the run
  pages and approvals queue where the earlier MRs left components.
- The Workflow Center filters cover the new lifecycle facets (waiting for
  approval, approved, rejected, promoted, exported, expired) with the same
  URL-stable, polling-while-active behavior it has today.
- `docs/AGENTS.md` glossary and map, README status and sections, and the
  scheduled-jobs table describe Phase 4 as shipped; the plan file is deleted
  and every mention of its path removed so `pnpm agent:check` stays green.
- Run the complete acceptance matrix on a deployed Preview: iterate, request,
  approve, reject, disclose, authorize reuse, promote, export, download,
  expire, and reconcile, each with its audit record and in-app visibility.
- Re-run the evaluation gate with the cooldown datasets and record the
  operator's policy selection as versioned rows, not code.

Verification:

- [ ] `pnpm build`, `pnpm test`, `pnpm test:render`, `pnpm test:db` — green
- [ ] `pnpm test:e2e` against the Preview — the smoke and Workflow Center specs
      extended to the approval and export paths
- [ ] Deployed acceptance matrix recorded under Verification Evidence

Exit when:

- Phase 4 is complete in code, the brief's §26 lines for iteration history,
  cooldowns, exact-copy decisions, explicit promotion, expiry, and approval
  visibility are demonstrably true on a deployed build, and the plan file no
  longer exists.

## Discoveries

```yaml
discoveries:
  - id: DISC-P4-1
    status: verified
    fact: generation_outputs already carries parent_output_id, per-workflow
      version_number, retention_class, expires_at, and deleted_at, with the
      temporary-equals-has-expiry CHECK; no writer sets permanent.
    impact: iteration lineage and promotion have persistence seams; approval,
      feedback, and export state are new.
  - id: DISC-P4-2
    status: verified
    fact: generation_workflows has no parent, feedback, or approval column, a
      closed six-value status CHECK, and terminal runs never reopen; retry is
      a fresh run linked by audit.
    impact: iteration is a fresh committed run; where it stores parent and
      feedback (L-1) and how approval state reaches the Workflow Center (L-8)
      must be settled in MR-01.
  - id: DISC-P4-3
    status: verified
    fact: the strict generation policy schema has retention windows but no
      cooldown, disclosure, or reuse block, and a test asserts cooldowns is
      rejected.
    impact: MR-01 adds the block as versioned configuration; numbers stay an
      operator decision through the evaluation gate.
  - id: DISC-P4-4
    status: verified
    fact: fingerprint nearest-match search is scoped to the owning workflow,
      fingerprints have no human outcome, and the novelty policy never emits
      similar_with_disclosure or authorized_reuse although the decision CHECK
      admits both; exact-copy comparison is already historical.
    impact: MR-04 widens the search and completes the outcome vocabulary
      without a novelty-decision schema change.
  - id: DISC-P4-5
    status: verified
    fact: no approvals or exports table exists; the exports and library
      storage prefixes have no writer; the Blob gateway has no copy or move;
      read grants are exact-path, five minutes, and allowlisted to previews
      and generated pathnames.
    impact: exports are a new write path with their own intent and grant
      allowlist entry; promotion cannot relocate bytes and must create Library
      facts another way (L-4).
  - id: DISC-P4-6
    status: verified
    fact: only quarantine upload-intent expiry is implemented; nothing deletes
      generated bytes, outputs, write intents, fingerprints, or hashes, and
      the audit and outbox retention constants have no consumer.
    impact: MR-07 builds every other sweep; the write-intent and expiry
      indexes already exist for it.
  - id: DISC-P4-7
    status: verified
    fact: Library ingestion requires a blob_upload_intents row at a quarantine
      pathname and the assets purpose CHECK admits two values; the
      uploadable-purpose schema states generated output is never uploaded by
      a browser.
    impact: promotion needs a server-owned entry into the asset domain (L-4)
      and possibly a schema change that must land in MR-01.
  - id: DISC-P4-8
    status: verified
    fact: the Workflow Center has exactly two server-authorized actions and
      is creator-only; run pages publish only completed, accepted, undeleted,
      unexpired-or-permanent outputs.
    impact: approval, promotion, export, and expiry become new facets on an
      existing read model rather than a new page for creators; reviewers get
      the new /approvals surface.
  - id: DISC-P4-9
    status: verified
    fact: the migration-safety check fails the build for any non-additive
      change to an existing table without an acknowledgment, and the public
      route set is an exact allowlist test.
    impact: MR-01 owns the acknowledgment ledger; MR-03 and MR-07 own the
      allowlist entries for their routes.
  - id: DISC-P4-10
    status: verified
    fact: drizzle-kit emits ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY
      statements before ADD CONSTRAINT ... UNIQUE statements within one
      generated migration, so a composite foreign key that references a
      unique constraint added in the same file fails to apply.
    impact: MR-01 ships two generated migrations — 0014 adds columns, unique
      targets, checks, and independent tables; 0015 adds the cooldown table
      and the three composite lineage keys. Any later schema change with the
      same shape must be split the same way.
  - id: DISC-P4-11
    status: verified
    fact: generation_workflows and generation_outputs now name each other's
      columns inside their Drizzle constraint callbacks; without an explicit
      PgTableExtraConfigValue[] return type on both callbacks TypeScript
      cannot type either declaration and every row type degrades to an index
      signature.
    impact: the annotation is load-bearing; keep it when editing either
      table.
  - id: DISC-P4-12
    status: verified
    fact: sequential round trips to the BWS-injected development database
      measured about 80 ms median from the implementation machine; the Phase
      3 kernel suite's longest test exceeds the 30-second default under that
      latency on unchanged main as well as on the MR-01 branch, and passes
      with --testTimeout=180000.
    impact: the kernel suite's timeout sensitivity is pre-existing and
      unrelated to the Phase 4 schema; a follow-up may lower its round-trip
      count or raise its budget. The migrated development database applied
      0014 and 0015 cleanly.
  - id: DISC-P4-13
    status: verified
    fact: the strict policy schema is parsed at four Phase 3 read paths
      (request commit, context resolution, novelty store, ad quantity), so a
      required Phase 4 block would invalidate every existing active policy
      row on deploy.
    impact: the Phase 4 blocks are optional as blocks and strict inside
      (D-P4-11); an operator adds them by creating and activating a new policy
      row through the existing validated-JSON admin surface.
```

## Decision Log

```yaml
decisions:
  - id: D-P4-1
    status: decided
    decision: Deliver Phase 4 through eight bounded MRs, serial foundations
      through approvals, one parallel group of three consumers, then serial
      retention and integration.
    reason: iteration, approval, memory, promotion, and export all read one
      frozen schema and the approval outcome; retention must know what is
      permanent and what exports exist before it can prove what it never
      deletes.
  - id: D-P4-2
    status: decided
    decision: Iteration is a fresh committed run that persists its parent
      output and feedback at commit, not a reopened workflow.
    reason: the launch state machine is closed and exhaustive, terminal runs
      never reopen, and Phase 3's retry already proves the fresh-run path
      with full reauthorization and idempotency.
  - id: D-P4-3
    status: open
    decision: Whether text outputs promoted to the Library gain a text
      representation and File Search projection kind in Phase 4, or are
      promoted as permanent generation records with projection deferred.
    owner: Emi, before MR-05 starts.
  - id: D-P4-4
    status: open
    decision: Whether approved-final outputs receive a distinct retention
      window from other temporary outputs.
    owner: Emi and the growth/brand reviewers, expressed as policy before
      MR-07 ships the sweep.
  - id: D-P4-5
    status: open
    decision: The §27.4 default matrix for who may request approval, approve,
      promote, export, and authorize reuse.
    owner: Emi, before MR-03 ships the queue; the plan's default is creator
      requests and exports, reviewer or admin decides, promotes, and
      authorizes reuse.
  - id: D-P4-6
    status: decided
    decision: Cooldown, disclosure, reuse-permission, retention, and export
      format numbers are versioned configuration selected by an operator
      through the evaluation gate, never literals in workflow or sweep code.
    reason: brief §27 and Phase 3 D-P3-5.
  - id: D-P4-7
    status: decided
    decision: Iteration intent is two columns on generation_workflows
      (parent_output_id, iteration_feedback), never a field inside the brief
      context; the parent's deliverable kind and the child output's parent
      are both held by composite foreign keys.
    reason: §12 says an iteration preserves the structured campaign context
      unchanged, and the workflow row is the one place that exists at commit
      time, before any provider call (lead L-1).
  - id: D-P4-8
    status: decided
    decision: No lineage identifier or ordinal column on outputs; version
      position is derived by walking parent_output_id.
    reason: Postgres cannot hold a derived ordinal consistent without a
      trigger, and the surfaces Phase 4 shows need only the parent and the
      depth of a short chain (lead L-2).
  - id: D-P4-9
    status: decided
    decision: Human outcome and cooldown state are their own row,
      generation_concept_cooldowns, bound by composite keys to the approval
      that decided it, the output's attempt, and the one fingerprint that
      enforces it, with cooldown_until <= fingerprint_expires_at as a CHECK;
      the sweep deletes the row with its fingerprint. Authorized reuse is its
      own row, generation_reuse_authorizations, per prior output per target
      run, spent once, with a separate permits_exact_copy decision.
    reason: fingerprints are immutable and measured before any human saw the
      output, and an approval is a decision record a sweep must not rewrite;
      §13's "cooldown cannot outlive its fingerprint" becomes a database rule
      only if the cooldown row names the fingerprint and its expiry (lead
      L-3).
  - id: D-P4-10
    status: decided
    decision: Approval state reaches the Workflow Center as a derived facet
      over approvals.generation_workflow_id; the workflow status CHECK is
      unchanged.
    reason: the launch state machine is closed and exhaustive, and the
      approval row already names the workflow (lead L-8).
  - id: D-P4-11
    status: decided
    decision: The Phase 4 policy additions (creativeMemory and
      retention.exportRetentionDays) are optional as blocks and strict inside;
      absence means "not configured", and the feature that needs the block
      refuses rather than assuming a number. creativeMemory.reuse names which
      concept outcomes may be reused, never which scopes may authorize reuse.
    reason: a required block would invalidate every existing active policy
      row and break Phase 3 generation on deploy (DISC-P4-13); a code default
      would be the literal D-P4-6 forbids; and a policy row naming scopes
      would be a database row deciding access (invariant 6).
  - id: D-P4-12
    status: decided
    decision: The export retention window lives in the versioned policy
      document, not in app/lib/db/retention.ts, which holds only system-history
      windows and now says so.
    reason: the MR-01 requirement to extend retention.ts conflicted with the
      initiative invariant and D-P4-6 that §27.2 windows are versioned
      configuration, not literals in code; the invariant wins, and the plan
      entry is corrected here rather than followed.
```

## Verification Evidence

```yaml
verification:
  - mr: MR-01
    command: pnpm typecheck
    result: pass
    note: after the PgTableExtraConfigValue[] annotations (DISC-P4-11); five
      route render-test fixtures gained the new nullable columns.
  - mr: MR-01
    command: pnpm test
    result: pass
    note: 184 files, 1969 tests, including the new schema suites and the
      structural schema surface.
  - mr: MR-01
    command: pnpm test:render
    result: pass
    note: 26 files, 270 tests.
  - mr: MR-01
    command: pnpm lint
    result: pass
  - mr: MR-01
    command: pnpm check:migration-safety
    result: pass
    note: 0014 (14 flagged) and 0015 (3 flagged) acknowledged in
      docs/migration-safety.md.
  - mr: MR-01
    command: pnpm check:db-test-entry-points
    result: pass
    note: 38 sweep targets resolved; 22 db suites checked for sweep coverage.
  - mr: MR-01
    command: pnpm agent:check
    result: pass
  - mr: MR-01
    command: pnpm test:db
    result: pass with one pre-existing caveat
    note: migrations 0014 and 0015 applied to the development branch; 21 of
      22 suites green including governance-schema.db.test.ts; the Phase 3
      kernel suite times out at the 30-second default under ~80 ms round
      trips on main as well, and passes with --testTimeout=180000
      (DISC-P4-12).
  - mr: MR-01
    command: pnpm build
    result: pass
    note: run once before commit for this record; the pre-push hook reruns it
      against the published tip.
```

## Unresolved Risks

```yaml
risks:
  - id: RISK-P4-1
    severity: high
    risk: a sweep deletes bytes it does not own, or deletes a permanent or
      in-flight output through a stale read.
    response: exact server-generated pathnames only, claim under SKIP LOCKED,
      re-read retention and approval state inside the claim transaction, and
      a database matrix that includes promoted and exporting rows.
  - id: RISK-P4-2
    severity: high
    risk: historical cooldown blocks good work, compares incompatible
      embedding spaces, or keeps claiming enforcement after its fingerprint
      is gone.
    response: policy validation rejects cooldown longer than fingerprint
      retention, search is space-scoped, the sweep audits cooldown end, and
      cooldown numbers ship only through human-labeled evaluation.
  - id: RISK-P4-3
    severity: high
    risk: promotion creates Library material that bypasses the processing
      boundary or indexes something not approved and permanent.
    response: settle L-4 before code, prove the promoted asset satisfies the
      same predicate the projection reconciler already uses, and refuse
      promotion of anything not approved final.
  - id: RISK-P4-4
    severity: medium
    risk: parallel MRs leak run-page or route-registry edits into competing
      branches and invalidate the split.
    response: MR-01 freezes schemas, MR-03 and MR-08 own routes and
      compositions, parallel MRs deliver unregistered modules and components
      with render tests, and any shared correction merges serially first.
  - id: RISK-P4-5
    severity: medium
    risk: unresolved §27 numbers become accidental production policy through
      documented defaults.
    response: every default is a labeled non-production value in versioned
      rows, and MR-08's deployed acceptance depends on explicit operator
      selection recorded as new rows.
  - id: RISK-P4-6
    severity: medium
    risk: approval or export grants expose another person's content or a
      long-lived URL.
    response: every grant is exact-path and short-lived, disclosure shows
      identifiers not content, and render and database tests assert that an
      unauthorized session receives 403 or 404 without a pathname.
  - id: RISK-P4-7
    severity: low
    risk: the Phase 3 kernel database suite fails at the 30-second default on
      a machine with ~80 ms round trips to the development database, hiding a
      real regression behind a familiar timeout.
    response: pre-existing on main (DISC-P4-12); run the suite with a longer
      --testTimeout when latency is high, and treat a reduction of the test's
      round-trip count as a separate follow-up.
```

## Final Outcome

```yaml
outcome:
  status: pending
  merge_requests: []
  review_iterations: 0
  human_decisions: []
```
