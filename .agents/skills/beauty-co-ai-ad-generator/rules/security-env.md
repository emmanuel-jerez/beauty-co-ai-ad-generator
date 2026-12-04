# Security And Environment

## Secrets

- Never write secrets, credentials, API keys, tokens, database URLs, private
  keys, or `BWS_ACCESS_TOKEN` into repository files.
- Sensitive values live in Bitwarden Secrets Manager or an OS keychain; runtime
  secrets live in Vercel sensitive environment variables. See
  `docs/secrets.md`.
- Do not print secrets in logs, command output, MR descriptions, or chat.

## Env Files

- `.env` and `.env.*` files are allowed to contain non-sensitive configuration.
- Agents may read or edit env files for non-sensitive config only.
- If a command needs BWS-backed secrets, use the `bws-env` skill first, then
  follow the current agent runtime's bounded secret-wrapper workflow in
  `docs/secrets.md`, unless an allowlisted wrapper such as `project-devctl`
  loads the supported environment itself. Never call `bws run` or `bws secret`
  directly from an agent shell.

## Databases

- The BWS-backed `DATABASE_URL` is the **development** Neon branch, reset from
  production state when it was established but isolated behind its own
  endpoint. Local development, database-backed tests, migrations, seeds, and
  debugging run against that disposable branch. Read `docs/secrets.md` before
  any command that migrates or sweeps.
- Production schema changes run only through the gated GitLab migration
  stage. The production URL must not enter BWS or any other local injection
  path, and no local production-write wrapper may be added.
- Never point a local command at a production database URL. There is no local
  exception: `db:migrate`, `test:db`, seeds, and debugging all target the
  BWS-injected development database.

## Local Files

- Do not introduce alternate lockfiles or local credential files.
