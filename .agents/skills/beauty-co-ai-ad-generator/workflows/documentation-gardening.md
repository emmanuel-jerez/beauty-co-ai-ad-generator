# Documentation Gardening

Run this workflow manually about once a week from an isolated worktree based on
current `origin/main`. It produces a bounded report or a small reviewable patch;
it never schedules itself.

## Boundaries

The gardener may read tracked repository files and run:

- `pnpm agent:check`;
- read-only `git log` queries used to age plan files; and
- `node scripts/documentation-gardener.mjs`.

It must not run production commands, secret-backed commands, database or
external-platform writes, schedule activation, merge, or automatic MR
approval. Child commands receive only the explicit non-secret runtime
environment values needed to locate tools and temporary storage; the gardener
must not inspect or forward secret-bearing or task-specific environment
values, prompts, transcripts, tool payloads, raw command logs, or business
data.

## Run

1. Fetch `origin` and create a clean isolated worktree from `origin/main`.
2. Install dependencies with `pnpm install --frozen-lockfile` when needed.
3. Choose a new report path under the worktree or operating-system temporary
   directory.
4. Run
   `pnpm agent:garden -- --output=<new-report-path>`.
5. Review the report for:
   - broken local references;
   - `pnpm agent:check` status;
   - exact duplicated long-form guidance;
   - completed plans still marked active; and
   - active or unclassified plans older than the configured threshold.
6. If no material finding exists, delete the temporary report and stop. Do not
   create a branch or MR.
7. If findings have bounded fixes, edit only documentation or agent-harness
   paths, rerun `pnpm agent:check` and `pnpm format:check`, then use the normal
   GitLab MR workflow. Keep unrelated product work out of the patch.
8. Never merge the MR. Remove the worktree after the MR exists or after a
   no-change run.

Schedule activation is a separate human action after this workflow merges and
proves stable. The repository does not register a weekly automation.
