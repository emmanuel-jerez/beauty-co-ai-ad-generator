# CI Pipeline Performance

```yaml
plan:
  id: ci-pipeline-performance
  version: 2
  status: active # proposed | active | blocked | complete
  primary_consumer: codex
  repository: beauty-co-ai-ad-generator
  current_mr: MR-01
  completed_mrs: [MR-01]
  next_mr: MR-02
  merge_order: [MR-01, MR-02, MR-03]
  parallel_groups: []
  branch: chore/cache-ci-dependencies-and-browsers
  worktree: /home/emi/beauty-co-ai-ad-generator-cache-ci-dependencies-and-browsers
  head_ref: refs/heads/chore/cache-ci-dependencies-and-browsers
  head_sha: resolve_from_head_ref
  reviewed_head_sha: null
  updated_at: 2026-08-31T16:13:56Z
  checkpoint_phase: awaiting_mr_01_cache_validation
progress:
  MR-01: complete # pending | active | blocked | complete
  MR-02: pending
  MR-03: pending
next_action: merge MR-01 after its independent review and merge-request trace
  confirmation; validate the protected main cache before starting MR-02
```

## Executor Contract

- Startup: load repository rules and this plan; verify dependencies and current
  external contracts.
- Implementation: one write owner per MR; treat path and mechanism details
  below as leads unless marked verified, and update the plan when a
  load-bearing lead is settled.
- Completion: satisfy exit conditions, record evidence, and run the independent
  review loop.
- Stop: preserve invariants, checkpoint evidence and safe alternatives, then
  request the minimum decision or state change.

## Objective

Cut the wall time of merge-request pipelines and of the `main` delivery chain
by removing repeated per-job overhead — cold dependency installs, repeated
browser downloads, and redundant superseded pipelines — without weakening any
gate, changing the `needs:` graph, or adding a secret or CI/CD variable to
merge-request pipelines.

Done means: a merge-request pipeline's installing jobs demonstrably restore
dependencies from cache instead of the registry, `preview-smoke` no longer
downloads Chromium on every run, a superseded merge-request pipeline is
cancelled instead of queued, and every gate still fails for exactly the
reasons it fails today.

## Scope Exclusions

- No changes to the `needs:` graph, job set, stage layout, or gate contents.
  The delivery chain's sequential edges are documented as deliberate
  diagnosability decisions in `.gitlab-ci.yml` and stay as they are.
- No shallow clone work. Verified: the repository packs to ~445 KiB across 70
  commits, so `GIT_DEPTH: "0"` costs effectively nothing and the full-history
  guarantee stays at zero price.
- No splitting of `verify` into parallel jobs. Verified locally: its four
  script steps total roughly 42 seconds of compute (typecheck ~5 s, Effect
  diagnostics ~19 s, the 1,258-test coverage suite ~5 s, build ~13 s), far
  below the per-job overhead a split would add.
- No self-hosted or tagged runners.
- This plan deliberately re-derives nothing from the reverted commit
  `d353ce2`; that work and its rationale are out of scope as sources.

## Initiative Invariants

Beyond all numbered invariants in `docs/AGENTS.md`, these dominate this plan:

- Merge-request pipelines need no CI/CD variables and no secrets today
  (`.gitlab-ci.yml` header). Nothing in this plan may add one.
- A cache is an accelerator, never an authority: a cache miss must degrade to
  the exact behavior each job has today (full frozen-lockfile install, full
  browser install), and a cache hit must not be able to turn a real failure
  green or a real drift invisible.
- Pipelines on protected `main` must never consume a cache written by an
  unprotected ref. Lead to settle before MR-01 merges: GitLab's separate
  protected-ref cache behavior and this project's setting state (see
  Unresolved Risks).
- No delivery-chain or production job may become interruptible. README §
  Delivery treats cancelling a superseded `main` pipeline as a deliberate
  human action, and nothing may auto-cancel around
  `resource_group: production`.
- `scripts/check-delivery-pipeline-config.mjs` remains the pinning authority
  for `.gitlab-ci.yml`. Verified: it currently pins the `needs:` graph, key
  commands, environments, and resource groups, and says nothing about
  `cache:` or `interruptible:` — so these changes do not require checker
  edits, but new safety-relevant properties introduced by this plan (delivery
  jobs never interruptible) should be pinned there rather than left as prose.

## Source Authority

1. `.gitlab-ci.yml` — current pipeline behavior and its documented rationale.
2. `docs/AGENTS.md` numbered invariants.
3. GitLab CI documentation for `cache:`, `interruptible:`, protected-ref cache
   separation, and auto-cancel semantics (confirm against current vendor docs;
   do not trust this plan's memory of them).
4. README § Delivery for operator-visible setup that must stay documented.

## Architecture And Dependencies

Investigation baseline (verified in this repository unless marked otherwise):

- `.gitlab-ci.yml` contains no `cache:` and no `interruptible:` anywhere.
- Nine jobs run `pnpm install --frozen-lockfile` from a cold store;
  `node_modules` materializes at ~763 MB from an ~11k-line lockfile.
- The `main` critical path is six sequential installing jobs:
  `migration-validation → migration-rehearsal → preview-migration →
preview-write-marker → preview-smoke → preview-write-proof`, each paying
  full image pull + cold install to run a script that finishes in seconds.
- `preview-smoke` runs `pnpm exec playwright install --with-deps chromium` on
  every run.
- Every job downloads pnpm via corepack; the deploy jobs download the Vercel
  CLI via `pnpm dlx vercel@$VERCEL_CLI_VERSION` on every run. Settled in MR-01:
  the pull-only delivery cache cannot persist a package added by `pnpm dlx`,
  and the sole writer installs only the workspace lockfile, so this MR does not
  claim a Vercel CLI download saving.
- No job timings from real pipelines were available to this investigation
  (the local `gitlab-mr` CLI reads only merge requests). All CI-side savings
  estimates are leads until baseline durations are captured.

MR dependency structure: all three MRs edit `.gitlab-ci.yml`, so they merge
sequentially to avoid conflicts, in the order below. MR-02 and MR-03 do not
functionally depend on MR-01; if MR-01 stalls, either may be reordered ahead
of it by whoever holds the plan.

## MR Contracts

### MR-01: Cache dependencies and Playwright browsers

```yaml
mr:
  id: MR-01
  status: complete
  depends_on: []
  parallel_with: []
  objective: installing jobs restore the pnpm store from cache; preview-smoke
    restores Chromium from cache; every cache miss degrades to today's exact
    behavior
  owns: [.gitlab-ci.yml, README.md]
  must_not_touch: [scripts/preview-database.ts, app/]
  next_action: merge after independent review and merge-request trace
    confirmation; validate protected main before MR-02 starts
```

Requirements:

- A pnpm store cache keyed on `pnpm-lock.yaml`, shared across the installing
  jobs, with a policy split so delivery-chain jobs restore without re-uploading.
  The store-dir relocation mechanism and the exact policy split are leads —
  settle them against current pnpm and GitLab documentation, not this plan.
- A browser cache for `preview-smoke` keyed on the installed Playwright
  version, so Chromium is downloaded only when Playwright moves. System-dep
  installation (`--with-deps`) may remain per-run; whether it is worth
  separating is a lead to evaluate with real timings.
- `dependency-waiver-expiry` stays install-free and cache-free; its
  documented one-red-means-one-thing property must not acquire a second
  failure mode.
- README § Delivery gains whatever operator-visible facts this introduces
  (e.g., cache behavior on protected refs), per `docs-maintenance`.

Verification:

- [x] `pnpm delivery:check-config` — the pinned pipeline contract still holds.
- [x] `pnpm agent:check` and `pnpm format:check` — docs and YAML formatting.
- [ ] On a real MR pipeline: job logs show cache restored and install time
      reduced against the captured baseline; a deliberate cache-key change
      shows clean fallback to a full install.
- [ ] After merge, a real `main` pipeline reaches the manual production gate
      with the protected cache populated; compare the installing jobs to the
      recorded baseline before starting MR-02.

Exit when:

- A merge-request pipeline and a `main` pipeline both run green with caches
  populated, and measured install phases are faster than the recorded
  baseline.

### MR-02: Cancel superseded merge-request pipelines

```yaml
mr:
  id: MR-02
  status: pending
  depends_on: []
  parallel_with: []
  objective: a new push to an MR cancels the superseded pipeline's gate jobs;
    delivery-chain jobs are pinned non-interruptible
  owns:
    [
      .gitlab-ci.yml,
      scripts/check-delivery-pipeline-config.mjs,
      scripts/check-delivery-pipeline-config.test.mjs,
      README.md,
    ]
  must_not_touch: [app/]
  next_action: confirm the project-level auto-cancel setting state and the
    interaction between interruptible and the default retry policy
```

Requirements:

- `verify` and `migration-validation` become interruptible so a superseded MR
  pipeline stops consuming shared-runner queue; no other job does.
- The checker pins the new invariant: no delivery-chain or production job may
  ever be interruptible. Add the pin and its tests in the same MR that
  introduces the property.
- The project's auto-cancel setting is an operator action outside this
  repository; README § Delivery records what the operator must confirm, the
  same way it records the other dashboard-side expectations.

Verification:

- [ ] `pnpm delivery:check-config` and its test file — new pins hold and fail
      when violated.
- [ ] On a real MR: two pushes in quick succession leave exactly one running
      pipeline.

Exit when:

- A superseded MR pipeline is observed cancelled, and `main` pipelines are
  demonstrably unaffected (a push to `main` during a running `main` pipeline
  cancels nothing).

### MR-03: Trim job images where git is not needed

```yaml
mr:
  id: MR-03
  status: pending
  depends_on: []
  parallel_with: []
  objective: jobs that never shell out to git pull the slim image, cutting
    per-job image transfer on the main critical path
  owns: [.gitlab-ci.yml]
  must_not_touch: [scripts/, app/]
  next_action: settle the load-bearing lead below before writing any YAML
```

Requirements:

- Load-bearing lead, plan changes if wrong: whether the Vercel CLI and the
  Neon/tsx delivery scripts function without a `git` binary in the container.
  Verified so far: no gate or delivery script in `scripts/` shells out to git
  except `migration-validation`'s drift check (`git status --porcelain`), and
  `dependency-waiver-expiry` already runs `-slim` successfully. Not verified:
  the Vercel CLI's behavior without git. If it needs git, drop the two deploy
  jobs from this MR rather than adding an apt-get step.
- `verify` and `migration-validation` keep the full image; the file's comment
  explaining why stays accurate.
- Estimated value is the smallest of the three MRs. If baseline timings from
  MR-01 show image pull is already cheap on shared runners, close this MR as
  not-worth-it and record that in the Decision Log instead of shipping it.

Verification:

- [ ] `pnpm delivery:check-config` — pinned contract holds.
- [ ] On a real `main` pipeline: every slimmed job green end-to-end, including
      a Vercel deploy.

Exit when:

- A full `main` pipeline (through a staged candidate; the manual button need
  not be pressed for this) runs green on the trimmed images, or the MR is
  closed with a recorded not-worth-it decision.

## Discoveries

```yaml
discoveries:
  - id: D-01
    date: 2026-08-31
    fact: repository pack size is ~445 KiB over 70 commits; shallow clones
      are not a meaningful lever here
    status: verified
  - id: D-02
    date: 2026-08-31
    fact: verify's four script steps total ~42 s of local compute (1,258
      vitest tests in ~5 s); CI wall time is dominated by per-job overhead,
      not by the checks
    status: verified locally and against D-03's 241.944-260.747 s GitLab
      baselines
  - id: D-03
    date: 2026-08-31
    fact: pre-cache merge-request pipeline 2805973733 ran verify in 260.747 s
      and migration-validation in 72.760 s; pre-cache main pipeline 2805989209
      ran verify in 241.944 s, migration-validation in 70.749 s,
      migration-rehearsal in 58.392 s, preview-migration in 58.670 s,
      preview-write-marker in 56.486 s, preview-smoke in 97.875 s, and
      preview-write-proof in 59.228 s
    status: verified from GitLab pipeline and job metadata; the main pipeline
      later failed in deploy-production-candidate, after every listed baseline
      job completed successfully
  - id: D-04
    date: 2026-08-31
    fact: current GitLab cache keys support a lockfile-derived hash and cache
      policy split; cache paths must stay below the project directory, and
      protected/unprotected suffixing is a project setting rather than an
      immutable repository guarantee
    status: verified against current GitLab documentation
  - id: D-05
    date: 2026-08-31
    fact: pnpm 11 reads PNPM_CONFIG_STORE_DIR as the store-dir setting, so the
      store can move under CI_PROJECT_DIR without writing project config; the
      exact package install remains frozen-lockfile
    status: verified against pnpm 11 source documentation and the installed
      11.16.0 CLI
  - id: D-06
    date: 2026-08-31
    fact: Playwright supports a project-local PLAYWRIGHT_BROWSERS_PATH and
      recommends a version-hashed key when browser caching is chosen, but its
      own CI guidance warns that restore time can be similar to download time
      and Linux system dependencies cannot be cached
    status: verified against current Playwright documentation; the real main
      pipeline comparison remains the value test
  - id: D-07
    date: 2026-08-31
    fact: a pull-only delivery-job cache cannot persist packages added by that
      job's pnpm dlx invocation, and the sole writer installs only the workspace
      lockfile; MR-01 therefore does not claim to cache the Vercel CLI download
    status: verified from the settled cache policy; the earlier expectation
      that the store would absorb every dlx download was only a lead
  - id: D-08
    date: 2026-08-31
    fact: the first MR-01 pipeline on source 887413d completed green with the
      new cache key; verify ran in 251.558 s and the sole writer
      migration-validation ran in 79.359 s, close to the pre-cache 260.747 s
      and 72.760 s baselines while establishing the cache for the next run
    status: verified from GitLab pipeline 2806198815 and its job metadata;
      GitLab job-log inspection remains an explicit human check because the
      repository CLI exposes job metadata but not traces
  - id: D-09
    date: 2026-08-31
    fact: warm-key MR pipeline 2806265189 completed green; verify ran in
      231.629 s, 29.118 s or 11.2% faster than the 260.747 s baseline, while
      the pull-push migration-validation writer ran in 83.294 s, 10.535 s
      slower than its 72.760 s baseline
    status: verified from GitLab job metadata; the MR gate's longest job
      improved, but the protected main comparison must decide whether read-only
      consumers offset the writer cost on the sequential delivery chain
```

## Decision Log

```yaml
decisions:
  - id: DEC-01
    date: 2026-08-31
    decision: keep GIT_DEPTH "0" everywhere; the cost is negligible and the
      full-history guarantee is free
  - id: DEC-02
    date: 2026-08-31
    decision: do not split verify into parallel jobs; per-job overhead
      exceeds its total compute
  - id: DEC-03
    date: 2026-08-31
    decision: place the pnpm store under CI_PROJECT_DIR and key it by the
      pnpm-lock.yaml hash plus CI_COMMIT_REF_PROTECTED; cache safety therefore
      does not depend on the mutable GitLab protected-cache project setting
  - id: DEC-04
    date: 2026-08-31
    decision: make migration-validation the sole pull-push pnpm cache writer;
      verify and every installing delivery job use pull-only policy so the
      sequential chain can restore after its direct dependency finishes
  - id: DEC-05
    date: 2026-08-31
    decision: cache Chromium separately under PLAYWRIGHT_BROWSERS_PATH with an
      exact Playwright-version key, keep --with-deps on every run, and fail the
      smoke preflight when the cache version and package pin disagree
```

## Verification Evidence

```yaml
verification:
  - id: VERIFY-CI-MR-01-BASELINE
    status: complete
    evidence: GitLab job metadata captured the exact pre-cache durations in
      D-03 from merge-request pipeline 2805973733 and main pipeline 2805989209.
  - id: VERIFY-CI-MR-01-LOCAL
    status: complete
    evidence: pnpm delivery:check-config, pnpm agent:check, and pnpm
      format:check pass; a focused YAML assertion additionally proves one pnpm
      writer, seven read-only installing consumers plus preview-smoke's
      read-only pnpm entry, protection-aware lockfile keys, a cache-free
      dependency-waiver-expiry job, and an exact Playwright package/cache
      version match.
  - id: VERIFY-CI-MR-01-PIPELINES
    status: pending
    evidence: First-key pipeline 2806198815 passed at source 887413d with
      baseline-like durations recorded in D-08 and populated the sole writer's
      cache. Warm-key pipeline 2806265189 passed at source 81317a4 with the
      mixed job-duration result in D-09. A human must confirm the cache
      miss/restore lines and install-phase timings in the two job traces; after
      merge, protected main must populate its independent key and reach the
      manual production gate before the comparison is complete.
```

## Unresolved Risks

```yaml
risks:
  - id: R-01
    risk: no real CI job durations were available at plan time; every savings
      estimate is a lead
    mitigation: resolved for MR-01 by D-03's GitLab pipeline/job metadata;
      compare the same job names after caches populate
  - id: R-02
    risk: protected and unprotected refs sharing one cache would let an MR
      branch poison a cache main consumes
    mitigation: resolved in repository configuration by including
      CI_COMMIT_REF_PROTECTED in every cache key; GitLab's project setting is
      defense in depth rather than the trust boundary
  - id: R-03
    risk: interruptible semantics interacting with the default retry policy
      or with merged-results pipelines in a way that cancels a job GitLab
      then counts as failed
    mitigation: settle against current GitLab docs and observe one real
      supersede before calling MR-02 done
  - id: R-04
    risk: restoring and re-uploading the Chromium archive may cost as much as
      downloading it, as Playwright's own CI guidance warns
    mitigation: compare preview-smoke after the protected main cache is warm;
      if the measured phase is not faster, record that result and remove the
      browser cache in a bounded follow-up instead of assuming value
```

## Final Outcome

```yaml
outcome:
  status: pending
  merge_requests: []
  review_iterations: 0
  human_decisions: []
```
