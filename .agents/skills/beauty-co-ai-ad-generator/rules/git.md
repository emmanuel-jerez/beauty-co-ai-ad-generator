# Git

## Repository Host

This repository is hosted on GitLab.

- Use GitLab terminology: merge request, MR, source branch, target branch.
- Use the `gitlab-mr` skill and `project-devctl gitlab-mr ...` to create, read,
  or update MRs and to read project pipelines and their jobs.
- Use `github-pr` only in GitHub repositories.
- Follow the MR Descriptions section below when drafting or updating an MR or
  PR title and body. It is the repository standard for both forges and takes
  precedence over a generic description template.

## Protected Branches

- Never commit directly on `main`.
- Never push to `origin/main`.
- Before any commit or push, check the current branch with
  `git branch --show-current`.
- Work on a feature/fix/docs/chore/refactor/test branch.

## Hooks

- Never use `git commit --no-verify`, `git commit -n`, or any equivalent that
  bypasses hooks.
- Before committing from a fresh worktree, make dependencies ready with
  `pnpm install --frozen-lockfile` so Husky and package-script executables are
  available.
- Let pre-commit and pre-push hooks run.

## Commit Messages

- Use imperative sentence subjects without conventional-commit prefixes, for
  example `Add the outbox dispatcher skeleton`, not `feat: outbox dispatcher`.

## MR Descriptions

When creating or updating an MR:

- Inspect the branch diff and commits before drafting.
- Use a concise title that covers the full reviewer-relevant scope.
- Write for a non-developer reader. The code already documents itself for
  developers; the description exists so someone who never opens the diff
  understands what changed, why, and what now behaves differently.
- Describe outcomes and behavior in plain language rather than implementation.
  Do not narrate the diff file-by-file, list changed symbols, or restate code.
- Use these headings unless the user explicitly requests another format:
  `## The short version`, `## What prompted it`, `## What's different now`,
  `## Who this affects`, `## Why this approach`, `## How we know it works`,
  `## What to watch`, and `## Where a reviewer should look`. Each heading is a
  question; answer it in plain sentences.
- Always include `## The short version` and `## How we know it works`. Use the
  other headings only when they have something to say, and omit them rather
  than padding. A small change with three sections beats one padded to eight.
- Explain what the code cannot prove by itself: what prompted the work, what is
  observably different, who feels it, why this approach beat the alternative,
  what the verification demonstrates, and where judgment is needed.
- Under `## What's different now`, cover failure behavior and the limits the
  change depends on — who may see it, what data must be present, when it may
  run — in plain terms. State whichever of the repository invariants in
  `docs/AGENTS.md` (server-side authorization, upload lifecycle, storage posture,
  outbox transactionality, migration authority, caching) this change touches.
- Keep code-level specifics to the minimum a reviewer genuinely needs, most
  often a name in `## Who this affects` or a command in
  `## How we know it works`. A description with no specifics at all is as
  unreviewable as one that narrates the diff.
- Use `## How we know it works` task-list checkboxes for commands actually run
  and meaningful manual checks.
- If new commits change scope, behavior, risk, or verification, update the MR
  title/description with `project-devctl gitlab-mr update`.
- Prefer trusted description files such as `/tmp/mr-description.md` or a
  workspace-local generated file.

## Custom Tools

For GitLab:

```sh
project-devctl gitlab-mr create \
  --repo=beauty-co/beauty-co-ai-ad-generator \
  --source-branch=<branch> \
  --target-branch=main \
  --title="<title>" \
  --description-file=<file>
```

For reads:

```sh
project-devctl gitlab-mr read \
  --repo=beauty-co/beauty-co-ai-ad-generator \
  --iid=<iid>

project-devctl gitlab-mr pipelines \
  --repo=beauty-co/beauty-co-ai-ad-generator \
  --ref=<branch-or-tag>

project-devctl gitlab-mr jobs \
  --repo=beauty-co/beauty-co-ai-ad-generator \
  --pipeline-id=<pipeline-id>
```

`pipelines` also accepts `--sha`, `--status`, `--source`, `--page`, and
`--per-page`. `jobs` accepts repeatable `--scope`, `--include-retried`,
`--page`, and `--per-page`. Both commands are read-only and return JSON with
pagination metadata. Prefer them over direct GitLab API calls when inspecting
CI; use a pipeline ID returned by `pipelines` for `jobs`.

For updates:

```sh
project-devctl gitlab-mr update \
  --repo=beauty-co/beauty-co-ai-ad-generator \
  --iid=<iid> \
  --title="<title>" \
  --description-file=<file>
```

Do not call `bws` directly from an agent shell. `project-devctl` loads the
supported environment for its allowlisted operations; for another secret-backed
CLI operation, apply the `bws-env` skill and use the current runtime's bounded
secret-wrapper workflow in `docs/secrets.md`.

## Merge Handoff

Whenever an implementation session creates or updates an MR or PR and hands it
back to the user, include a `Merge handoff` section in the final response.
Always include
both of these labels, even when one or both have no extra work:

- `Before merge:` List only actions a person must take in addition to normal
  review and merge. If there are none, say `No additional action required.`
- `After merge:` List only actions a person must take after the merge. If there
  are none, say `No additional action required.`

Derive the handoff from the complete change and repository workflow. Check for
dependent MRs, required approvals or manual validation, configuration or secret
changes, manual pipeline jobs, migrations, deployment sequencing, monitoring,
and cleanup. Distinguish required actions from optional follow-ups, and do not
present automatic CI, deployment, or migration behavior as user work. For a
conditional action, state the condition and who should perform it. Put any
material merge-time action in the MR description as well so it remains visible
after the implementation session ends.
