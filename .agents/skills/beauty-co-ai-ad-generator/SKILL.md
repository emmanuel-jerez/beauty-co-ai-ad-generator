---
name: beauty-co-ai-ad-generator
description: "Shared beauty-co-ai-ad-generator guidance for application behavior, creative-workspace domain logic, data, routes, tests, agent workflows, and GitLab merge requests."
---

# Beauty Co. AI Ad Generator

This package is the canonical shared repository guidance. Provider directories
may translate discovery, tool invocation, permissions, and lifecycle-hook
mechanics, but they must not duplicate or weaken the policy here.

## Startup

When this repository is the active workspace:

1. Read `AGENTS.md`.
2. Read `docs/AGENTS.md` when the task touches application behavior, product
   domain logic, data, routes, or an unfamiliar project area.
3. Read only the rule files listed below that match the task.
4. Prefer repo-local patterns over generic defaults.

## Rule Loading

Read when relevant:

- `rules/git.md` for branches, worktrees, commits, pushes, or merge requests.
- `rules/security-env.md` for environment files, credentials, BWS-backed
  commands, databases, or external services.
- `rules/typescript.md` for TypeScript or JavaScript implementation and review.
- `rules/react.md` for `.tsx`, React components, hooks, routes, or UI state.
- `rules/frontend-interactions.md` for clickable controls, buttons, tabs,
  toggles, menus, cards, drag/focus/cancel behavior, or cursor styling.
- `rules/file-structure.md` for creating, moving, or reorganizing files.
- `rules/styling.md` for `className`, Tailwind, or component styling.
- `rules/route-modules.md` for React Router route modules, loaders, actions,
  headers, route composition, protected route caching, or cron route config.
- `rules/api-routes.md` for API routes and request handlers.
- `rules/testing.md` for tests, specs, snapshots, or failing tests.
- `rules/effect.md` for Effect services or layers, tagged errors, `Effect.gen`,
  Effect-to-Promise boundaries, or Effect tests.
- `rules/db.md` for database, schema, migrations, or persisted data.
- `rules/auth.md` for authentication, authorization, protected routes, Clerk
  identity synchronization, roles, or session handling.
- `rules/observability-sentry.md` for Sentry, error reporting, boot
  instrumentation, Server-Timing, or graceful-shutdown behavior.
- `rules/playwright-visual.md` for visually verifying rendered UI changes
  with Playwright.
- `rules/docs-plans.md` for README, docs, setup notes, implementation
  planning, saved plans, or examples.
- `rules/specialist-agents.md` when a user or applicable workflow authorizes
  subagents or specialist analysis.

Use `workflows/git-proceed.md` when the user invokes `git-proceed` or asks for a
complete branch-to-MR flow.

Use `workflows/documentation-gardening.md` when the user requests a manual
documentation-gardening run or report.

Use the Pre-review Stabilization section of `workflows/mr-review-loop.md` before
the first `git-proceed` push, then use the remaining workflow after a GitLab MR
is created or updated. This repository treats stabilization and the post-MR
independent review loop as part of the normal branch-to-MR flow.

Use `workflows/system-mr-review.md` when the user asks for review of a GitLab
MR for this repository, especially when the requested review is architectural,
system-level, or intended as an independent checker after an implementation
session opens an MR.

Use `workflows/agent-guidance-audit.md` when auditing or changing `AGENTS.md`,
`docs/AGENTS.md`, `.agents/skills/`, or agent-facing project guidance.

Use `references/execution-plan-template.md` when saving an implementation plan
under `docs/plans/`.

## Conflict Policy

- GitLab/MR and local `gitlab-mr` tooling beat generic GitHub/PR wording.
- Native interaction semantics beat immediate pointer handling when early firing
  would disrupt focus, drag, cancel, text selection, form behavior, or browser
  defaults.
- Type guards and runtime validation are required for app-owned unknown data.
  Third-party APIs may use safely imported library types when that is efficient
  and trustworthy.
- Repository facts, installed tooling, and compiler feedback beat stale prose.

## Durable Knowledge

Promote durable repository knowledge deliberately through a reviewable change
to code, tests, schemas, deterministic checks, documentation, or this shared
package. Do not automatically turn working-session state, debugging notes,
resolved incidents, or shipped plan checkpoints into repository memory.

Project configuration disables automatic memory generation and injection for
new sessions. That setting does not delete existing user memory and is not an
organization-level enforcement boundary: an intentional higher-precedence
runtime setting may override the repository preference.

## Verification

Before finishing:

1. Confirm changed files comply with the relevant project rules.
2. Run the narrowest useful verification command for the change.
3. For agent-guidance changes, run `pnpm agent:check` plus the relevant
   Markdown/YAML formatting check.
