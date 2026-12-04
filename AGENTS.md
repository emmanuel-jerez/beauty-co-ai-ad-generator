# AGENTS.md - shared repository entrypoint

Read this file first when working in this repository.

## Required Context

1. Read `docs/AGENTS.md` before planning or editing application behavior,
   product domain logic, data, routes, or an unfamiliar project area. Its
   numbered invariants are the repository's safety and data contract.
2. Apply the shared project skill at
   `.agents/skills/beauty-co-ai-ad-generator/SKILL.md`.
3. Load the rule files named by that skill for the task you are doing.
4. The product source of truth is `docs/product-brief.md`. When guidance and
   the brief conflict, the brief wins.

## Precedence

When instructions conflict, use this order:

1. Direct user instructions.
2. Repository safety and data invariants in `docs/AGENTS.md`.
3. Shared skill hard requirements.
4. Shared task-specific rule files.
5. Provider-specific discovery, permission, tool, and lifecycle mechanics.
6. Advisory style preferences.

If a lower-priority rule conflicts with a higher-priority requirement, follow
the higher-priority requirement and briefly call out the conflict.

## Project Defaults

- Use `pnpm` only. Never use `npm`, `npx`, `yarn`, or `bun` in this repo.
- This is a GitLab project. Use GitLab terminology and the local `gitlab-mr`
  workflow for merge requests.
- Never use `git commit --no-verify`, `git commit -n`, or any equivalent that
  bypasses hooks.
- Never commit directly on `main` or push to `origin/main`.
- `.env` and `.env.*` files contain non-sensitive configuration only. Secrets,
  credentials, database URLs, tokens, and `BWS_ACCESS_TOKEN` must stay in
  Bitwarden Secrets Manager or an OS keychain — see `docs/secrets.md`.
- Production schema changes happen only through the gated GitLab migration
  stage (the manual `production-migration` job). Nothing that runs on a
  developer machine, an agent machine, or a Vercel build may migrate
  production.

## Project Guidance

- Use `docs/` and `.agents/skills/beauty-co-ai-ad-generator/rules/` for project
  guidance.
