# Testing

## Test Integrity

- Do not modify tests solely to make them pass.
- Do not loosen matchers, skip tests, delete assertions, swallow failures,
  increase retries/timeouts, or update snapshots blindly to hide a regression.
- When a failing test appears faulty or misconfigured, report the file, test
  name, failure, reasoning, and proposed fix before changing the test.

## Allowed Test Changes

Test edits are allowed when:

- The user explicitly asks for the test change.
- You are adding tests.
- You are refactoring tests without changing assertion meaning.
- You are updating references after an intentional API/type/import rename.
- You are strengthening assertions.

## Snapshots

- Do not run snapshot updates blindly.
- If a snapshot diff is intended, report it and update only with approval.

## Verification Matrix

Choose the narrowest project-native check that covers the change:

- Agent guidance, docs, plans, hooks, or enforcement scripts:
  `pnpm agent:check`.
- Lint-visible changes: `pnpm lint`.
- Effect programs, services, or layers: `pnpm check:effect-diagnostics` — the
  `@effect/language-service` checks, run headless over the whole project. It
  runs `react-router typegen` first for the same reason `pnpm typecheck` does:
  without the generated route types the route modules do not resolve, and this
  CLI counts only its own diagnostics, so it would quietly check fewer files
  and still exit zero. The pipeline's `verify` job gates on it beside
  `pnpm typecheck`; no Git hook does, so run it locally when a change touches
  Effect code.
- Type-level changes: `pnpm typecheck` (runs `react-router typegen` first,
  so it works in fresh worktrees with no generated route types).
- Unit-testable logic under `app/` or a TypeScript guard under `scripts/`:
  `pnpm test`.
- Rendered component behavior: `pnpm test:render`.
- Schema constraints, transactions, or anything needing a real database:
  `pnpm test:db`, run through the current agent runtime's bounded
  secret-wrapper workflow in `docs/secrets.md` so Bitwarden supplies
  `DATABASE_URL` without exposing the process streams to the transcript. Put
  that exact command in the executable wrapper; never call `bws` directly or
  point vitest at the db config directly.
- Database test entry points and sweep coverage:
  `pnpm check:db-test-entry-points`.
- Anything that can move coverage: `pnpm test:coverage` — the merged
  unit+render report that enforces the ratchet floors in `vite.config.ts`.
- Dependency waiver shape or expiry: `pnpm check:dependency-waivers`.
- Anything broader: `pnpm build` — the aggregate gate.

## Verification Ownership

Development verification and publication hooks answer different questions.
Run the focused checks that establish the change's success and failure behavior
while implementing it, plus relevant checks no upcoming hook owns (for example
Effect diagnostics or the database suite). Do not manually repeat a full gate
immediately before the Git operation whose mandatory hook will run that exact
gate solely to record a second copy of the same result.

### Commit-Hook Evidence

Pre-commit necessarily starts with a non-empty index. In this repository it
formats and lints staged files, runs `pnpm typecheck` when TypeScript is staged,
and runs `pnpm audit`. Count the successful hook as commit evidence only after
the commit succeeds, its diff contains the intended post-hook staged snapshot,
and the index and worktree are clean. If the hook leaves changes behind or the
commit omits an intended rewrite, fix the state and create the corrected commit
through the hook before recording its result.

### Push-Hook Evidence

Every pre-push runs `pnpm test:coverage` followed by `pnpm build` against the
current worktree. Count those results as evidence for the exact published tip
only when the index and worktree are clean before the push and remain clean
afterward, and the published source ref resolves to the verified local tip. If
the hook checks additional uncommitted content, its result is not evidence for
the pushed commit.

If no required Git operation will occur or its hook cannot run, execute the
affected command manually before claiming it as verification. If a hook rewrites
content relevant to an earlier focused result, repeat that focused check against
the committed content.

Hooks remain mandatory publication gates, not substitutes for change-specific
testing. Never bypass them, and never omit a relevant focused, Effect,
development-database, or end-to-end check merely because the broad hook is
green.

The db suite is real and runs against the development Neon branch named by the
BWS-injected `DATABASE_URL` (`docs/secrets.md`); see `db.md` for the
reserved-namespace and sweep rules it depends on. The e2e suite under
`tests/e2e/` is the deployed-surface smoke: `pnpm test:e2e` self-starts a dev
server (it needs the Clerk keys, `DATABASE_URL`, and `E2E_CLERK_USER_EMAIL`
injected — `scripts/e2e-port-preflight.mjs` names whatever is missing), and
with `E2E_BASE_URL` set it targets a deployed build instead, which is how the
pipeline's `preview-smoke` job runs it. Do not invent substitute entry points
for either suite.

## Test Placement

- Unit tests are colocated `*.test.ts` / `*.test.tsx` files under `app/`.
  TypeScript guard scripts keep their tests beside them under `scripts/`, and
  those run in the same "unit" project.
- Render tests are `*.render.test.tsx` and run in jsdom as the "render"
  project (`vitest.render.config.ts`). Any build-time define global added in
  `vite.config.ts` must be mirrored there, or render tests fail at import.
- Db tests are `*.db.test.ts` and never run under the root vitest config or its
  coverage.
- Guard-script and hook tests run under `node --test` inside
  `pnpm agent:check`, not under vitest.

## Coverage Floors

`vite.config.ts` carries a global floor plus per-glob floors, enforced on
every push. Each floor is the measured actual truncated to an integer minus 3. Never infer a tree's real coverage from its floor — measure it (set the
threshold to 100 temporarily and read the actuals back from vitest's ERROR
lines), and say in the MR which floors moved and why. Resolve a legitimate
floor failure by lowering the floor in the same MR, never by bypassing the
hook.
