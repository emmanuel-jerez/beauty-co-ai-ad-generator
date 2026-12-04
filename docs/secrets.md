# Secrets management

## The rule

Never put secrets in `.env` files or shell config files like `.bashrc` /
`.zshrc`. All secrets live in **Bitwarden Secrets Manager (BWS)** for local
development and in **Vercel sensitive environment variables** for deployed
runtime, and are fetched at runtime.

`.env` files are committed only when they hold **non-sensitive** configuration
(API versions, region codes, public identifiers). Anything that grants access
to a system — passwords, refresh tokens, client secrets, DB connection
strings — lives in BWS or Vercel, never in the repository.

## How it works

Each project has its own set of secrets in BWS and its own machine
access token. The token is what allows your machine to fetch the
secrets. You store the token in your OS keychain and use it to start
each dev session.

To run a command that needs secrets, prefix it with `bws run --`:

```bash
bws run -- pnpm dev
bws run -- pnpm db:migrate
```

BWS fetches the secrets and injects them only into that one process.
When the process exits, the secrets are gone from memory.

This project has its own BWS project and its own machine account, so its secret
set holds nothing belonging to any other project. Each secret is named exactly
as the variable that reads it — `DATABASE_URL`, `CLERK_PUBLISHABLE_KEY`,
`CLERK_SECRET_KEY`, `GITLAB_MR_TOKEN` — which is what makes the prefix above the
whole story: there is no name to bind first and no wrapper script in between.
Keep it that way when adding a secret. A name that does not match its consumer
puts a binding step back in front of every command that needs it.

**Read this before your first database command.** The `DATABASE_URL` in BWS is
the **development** Neon branch. It was reset from the production state when the
branch was established, but it has its own endpoint and is isolated from
production. Local development, database-backed tests, migrations, seeds, and
debugging run against this development branch; its contents are disposable.

`pnpm test:db` takes a database-scoped advisory lock for its complete run,
migrates that development database, and deletes every row in its reserved
`db_test` namespace. A concurrent invocation from another worktree waits for
that lock instead of migrating or sweeping the first run's fixtures.
`pnpm db:migrate` also applies migrations only to the BWS-injected development
URL. The production connection string must never replace the BWS value or
otherwise be supplied to a local command.

The manual `production-migration` job in `.gitlab-ci.yml`, running
`pnpm db:migrate:prod` behind a fail-closed gate, is the only path that may
migrate production (invariant 11). Its production-scoped GitLab variables are
not part of the local BWS secret set. Vercel builds do not migrate any database.

**`PRODUCTION_DATABASE_HOST` is now a Vercel variable too.** It is a hostname
rather than a credential, so set it as a readable config value: its whole job is
to be a second, independent statement of where production lives, and a value
nobody can read back cannot be audited.

Set it in **Preview and Development**, where the runtime needs it. A deployment
whose `VERCEL_ENV` is anything but `production` refuses to open a database
connection when that host matches, and refuses just as firmly when the variable
is absent — a deployment that cannot tell whether its database is production's
is the one most likely to be pointed somewhere it should not be. Local runs,
database tests, and CI containers set no `VERCEL_ENV` and are unaffected.

**Either spelling of production's hostname works in the Vercel variable — but
the GitLab one still has to match `DATABASE_URL` exactly.** Neon gives every
database two names: the direct endpoint, and a pooled one built by appending
`-pooler` to the endpoint id, both always available. The two copies of this
variable are read by different code and want different things:

- **Vercel (Preview and Development)** feeds the runtime guard, which normalizes
  the `-pooler` suffix off both sides before comparing. It does that because
  otherwise pasting production's pooled connection string into Preview would
  reproduce the whole 2026-08-25 incident with the guard in place and silent —
  and the pooled string is the one Neon's console offers by default.

  Production's two spellings were compared in the Neon console on 2026-08-25 and
  differ by that suffix and nothing else, which is what makes the normalization
  sufficient rather than merely plausible — the guard compares everything after
  the endpoint id exactly, so any other difference would have left it blind. If
  Neon ever changes how it names pooled endpoints, that is the assumption to
  re-check, and the console is where: toggle **Connection pooling** on and off on
  the production branch. DNS cannot answer it — every `ep-*` name under the
  region domain resolves, invented ones included, because routing is by SNI.

- **GitLab (production-scoped)** feeds the gate in front of the
  `production-migration` job, which is deliberately **not** normalized: it
  requires `DATABASE_URL` and this variable to agree exactly. Whatever spelling
  that `DATABASE_URL` carries is the spelling to record beside it. A mismatch
  there is a loud refusal to migrate rather than a silent leak, so strictness is
  the right answer on that side — and it is why "either spelling" above is about
  the Vercel copy only. That asymmetry is argued in prose and nowhere else: no
  test names the pooled-versus-direct case against the migration gate, so a
  future "make these two consistent" change would loosen it quietly. Worth a
  test before anyone tidies. While writing one, note that
  `app/lib/db/production-migrate.server.test.ts` already uses
  `prod-pooler.example.aws.neon.tech` as an arbitrary hostname, which now reads
  as though pooling were its subject when it is not.

**Two ways the runtime guard can still fail open**, both pre-existing, neither
worth widening the comparison a second time without deciding how:

- **Letter case.** `new URL(...).hostname` lowercases per WHATWG parsing, while
  `PRODUCTION_DATABASE_HOST` is compared as recorded — so a value recorded with
  capitals never matches anything and the guard silently permits what it exists
  to refuse. The better answer is validating this variable's shape where it is
  read, rather than making the comparison forgiving one more time; that is a
  decision, not a patch. Until then: record it lowercase.
- **An absent `VERCEL_ENV`.** The guard reads "no `VERCEL_ENV`" as "not a
  deployment", which is what keeps local runs, database tests, and CI containers
  out of its way — and it means a Vercel project that stopped exposing system
  environment variables would fail open with no signal. Partly self-announcing:
  `app/entry.server.tsx` gates Sentry on the same variable, so losing it also
  visibly kills production error reporting.

Setting it in **Production** as well is fine and recommended for symmetry with
the GitLab variable of the same name — copy the GitLab value, which is the one
pinned to `DATABASE_URL` — but nothing at runtime reads it there: a
production deployment returns before consulting it. That is deliberate. Production
must not be able to fail on a variable it never uses, so a stray newline pasted
into it cannot take production's database connections down.

Until 2026-08-25 they were not distinguishable: one Vercel row carried
`DATABASE_URL` for Production and Preview together, so every preview deployment
read and wrote production. Preview now has its own row pointing at its own Neon
branch, and the refusal above is what keeps that true rather than merely
currently-configured. What that period had already written into production was
read, removed on 2026-08-25, and recorded in
[`docs/production-data.md`](./production-data.md).

**Where a preview deployment's `DATABASE_URL` comes from.** Two sources, and the
distinction matters when one of them changes. A deployment the delivery pipeline
builds is handed the connection string by `deploy-preview`, which resolves the
Neon branch `NEON_PREVIEW_BRANCH_ID` pins and passes it to that one deployment —
so the branch preview runs on is stated in this repository, refused if it looks
like production's, and unaffected by anything anyone does in the Vercel
dashboard. A deployment created any other way — including an automatic GitLab
merge-request preview or `vercel deploy` from a laptop — still reads the
Preview-scoped row, which is why that row stays. Deleting it breaks automatic
and hand-made previews while leaving pipeline previews working, and the failure
is loud either way: an absent `DATABASE_URL` fails before a request is served.
Automatic previews also make repository write access a credential boundary:
branch code is unreviewed when Vercel runs it, so only team members and
automation trusted with Preview-scoped capabilities may push branches. This
does not grant production database access, and `main` remains outside Git
deployments entirely.

**How we know that is what a preview deployment actually reads.** The string
`deploy-preview` passes is a per-deployment value competing with a project-level
Vercel row of the same name, and no vendor documentation says which of the two a
deployment ends up with. `preview-write-marker` and
`preview-write-proof` bracket the smoke to settle it every pipeline: the marker
stamps the smoke user's row on the resolved branch, and the proof fails if the
sign-in did not replace it. Neither job can name the database a deployment used
instead — only that it was not this one — and neither acquires a credential that
would let it.

**`CRON_SECRET` is a Vercel variable first.** It is the shared secret Vercel
attaches to its own scheduled requests (`Authorization: Bearer $CRON_SECRET`),
and it is the only door on every cron route — an unset value denies every
request, including Vercel's, which is the fail-closed answer while the delivery
pipeline is still being built. Set it as a sensitive environment variable on the
Vercel project, on Production and Preview both. It belongs in BWS as well only
if someone needs to call a cron route locally; a bare `pnpm dev` needs nothing.

**Image enrichment has one credential, one explicit route choice, and a
retention gate.** Before any approved image is sent to OpenAI, an operator must
review and accept the data-retention posture of the OpenAI project that will
receive it, including the separate non-production project used by Preview.
Sending the request with `store: false` is required but is not a substitute for
that project-level review. Only after acceptance should the operator configure
`OPENAI_API_KEY`: keep separate non-production and production values in
BWS/Vercel, scope each key to the project that owns its traffic, and never place
it in `.env`. `OPENAI_IMAGE_ENRICHMENT_MODEL` is non-sensitive configuration
naming the vision-capable model route that passed the real-image evaluation
gate. Record it as a readable Vercel variable for Preview and Production (and
in local `.env` or BWS only when intentionally running the isolated provider
boundary there). A missing value fails the enrichment attempt visibly; the app
does not fall back to an unreviewed model. Local OpenAI configuration does not
make the asset lifecycle local: the upload callback, private Blob operations,
scheduled dispatch, and Sandbox processor still require the deployed Vercel
runtime. Before production promotion, accept the non-production OpenAI
retention posture, set the Preview values, and run the representative-image
evaluation on the shared Preview deployment after the protected `main`
pipeline has applied its schema migration. Keep the manual production
migration and promotion blocked until that evaluation selects the model route
and input raster.

**File Search adds operator-owned, non-secret provider coordinates.** The
projection worker reuses the environment's `OPENAI_API_KEY`; keep the same
production/non-production project separation and retention review described
above. An operator creates one stable vector store in each logical environment
and sets `OPENAI_RETRIEVAL_VECTOR_STORE_ID` to its `vs_...` identifier.
`OPENAI_RETRIEVAL_ENVIRONMENT` is the stable lowercase ownership label embedded
in every Beauty Co. attachment (for example `development`, `preview`, or
`production`). Both values are readable configuration in Vercel and may also
live in BWS or local `.env`; neither authorizes a request.

OpenAI Files used by this projection persist until explicitly deleted. The
five-minute worker therefore uploads deterministic profile Markdown only,
records every provider mutation before the call, detaches obsolete attachments,
deletes its unshared underlying Files, and compares complete paginated provider
inventory with current database truth. Do not reuse a vector store across
logical environments. To replace a store, deploy the new ID while leaving the
old store accessible; persisted rows retain the old coordinates so
reconciliation can remove owned objects before the operator deletes the old
store itself. A missing coordinate fails the projection route visibly rather
than selecting or creating provider infrastructure implicitly.

**Why the publishable key lives here too, when it is not a secret.** Clerk's
publishable key is served to every browser by design, so it could sit in `.env`.
It does not, for two reasons: it identifies one Clerk instance, and keeping it
beside the secret key is what stops a development key from being paired with a
production secret. The repository also deliberately does not use the `VITE_`
spelling Clerk's quickstart suggests — that would inline the value into the
client bundle at build time, so the build would need a Clerk instance to produce
a correct artifact. Instead the root loader passes the key to the browser at
request time, which lets one build run against any instance.

**The one `DATABASE_URL` written into a repository file.** `.gitlab-ci.yml`
sets `DATABASE_URL` for the `migration-validation` job. It is not an exception to
the rule above: the value contains no credential (the job's Postgres service
container is configured to trust local connections, so no password exists), it
addresses a container that lives and dies inside that one job, and nothing
outside the job's network can reach it. The development connection string
belongs in local BWS and the non-production runtimes that need it. The
production connection string belongs only in production runtime and the
production-scoped GitLab migration variables — never in local BWS. Neither
credential belongs in a repository file.

**Claude Code agents:** the `bws run -- <command>` examples above are for
interactive human shells. Inside Claude Code, direct `bws run` and `bws secret`
calls are refused even when their output appears redirected. Bash redirect,
heredoc, alias, function, and command-resolution semantics are too broad for a
transcript guard to classify safely.

Write the secret-backed operation as a wrapper with Claude's Write tool, not a
Bash heredoc. Make it executable in its own Bash call:

```bash
chmod 700 /absolute/path/to/wrapper-script
```

Then run the wrapper through the repository's bounded runner in a second,
standalone Bash call:

```bash
node "$CLAUDE_PROJECT_DIR/.claude/scripts/secret-runner.mjs" /absolute/path/to/executable-wrapper
```

The runner accepts exactly one unquoted absolute path with no shell syntax or
dot segments. It loads the machine's BWS environment, creates a private
mode-`0600` logfile in a private temporary directory, and sends the wrapped
process's complete stdout and stderr there without passing either stream
through the transcript. The command prints only a generic status and the
logfile path. Inspect that logfile in a separate Bash call with a
secret-filtering `grep`, then remove the private temporary directory when it is
no longer needed. Chaining a reader, pipe, redirect, substitution, or another
command onto the runner invocation is refused.

Allowlisted `project-devctl` commands load BWS internally and remain unaffected.
The guard intentionally treats Bash text that contains a guarded BWS invocation,
including wrapper text inside a heredoc, as executable; use the Write tool for
that text instead of asking the hook to reproduce Bash parsing.

**Codex agents:** the `bws run -- <command>` examples above are for interactive
human shells. Direct `bws run` and `bws secret` calls are refused inside Codex,
even when redirected. Shell redirects are not a safe ownership boundary:
terminal-backed targets such as `/dev/stdout` look like files while sending the
secret straight back into the captured transcript.

Write the secret-backed operation as a wrapper with a file-writing tool, not a
Bash heredoc. Make it executable in a separate Bash call:

```bash
chmod 700 /absolute/path/to/executable-wrapper
```

Then invoke the repository-owned runner as the entire next command:

```bash
node "/absolute/path/to/repository/.codex/scripts/secret-runner.mjs" /absolute/path/to/executable-wrapper
```

The runner accepts exactly one unquoted absolute wrapper path with no shell
syntax or dot segments. It loads the machine's BWS environment, creates a
mode-`0600` logfile in a private temporary directory, and sends the wrapped
process's complete stdout and stderr there before BWS starts. It prints only a
generic status and the logfile path. Inspect that logfile later with a
secret-filtering `grep`, then remove the private temporary directory. Chaining
a reader, pipe, redirect, substitution, extra argument, or alternate runner
location onto the invocation is refused. Allowlisted `project-devctl` commands
load BWS internally and remain unaffected.

## Getting started

1. Ask the team lead to create a machine account in Bitwarden Secrets
   Manager for your machine, scoped to this project. They will give you
   an access token.
2. Store the access token in your OS keychain — **never** in a file.
   - **macOS:** Keychain Access app, or the `security` CLI.
   - **Windows:** Windows Credential Manager.
   - **Linux:** your distro's keyring tool (e.g. `secret-tool`).
3. At the start of each work session, retrieve the token from the
   keychain into the current shell as `BWS_ACCESS_TOKEN`.
4. From that point on, prefix every command that needs secrets with
   `bws run --`.

## If you use OrbStack

Each project should run in its own isolated Linux VM. Your Mac
keychain stores the token, and a launch script injects it into the VM
session automatically when you start work. Ask the team lead for the
launch script for this project.

## What never to do

- Never put a secret or `BWS_ACCESS_TOKEN` in `.env` or any other `.env*`
  file.
- Never `export BWS_ACCESS_TOKEN=...` in `.bashrc`, `.zshrc`, or any
  other shell config file. Always retrieve from the keychain
  per-session.
- Never run a command that needs secrets without prefixing it with
  `bws run --`.

## Rotating a token

If you think your machine or token has been compromised, tell the team
lead immediately. They will revoke the token in Bitwarden and issue a
new one. Update your keychain with the new token and you are good to go.

## What goes where

| Value                              | Lives in                     | Consumer                                                                                                                                                                                                                 |
| ---------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BWS_ACCESS_TOKEN`                 | OS keychain                  | `bws run --` session bootstrap                                                                                                                                                                                           |
| `DATABASE_URL`                     | BWS / Vercel / GitLab CI     | Development locally, runtime per Vercel environment (preview deployments the pipeline builds are handed theirs per deployment instead), and the production-scoped GitLab migration job                                   |
| `GITLAB_MR_TOKEN`                  | BWS                          | `project-devctl gitlab-mr`                                                                                                                                                                                               |
| `CLERK_PUBLISHABLE_KEY`            | BWS / Vercel                 | Clerk's browser SDK, handed to it by the root loader at request time                                                                                                                                                     |
| `CLERK_SECRET_KEY`                 | BWS / Vercel                 | Session verification, and Clerk API reads during identity sync                                                                                                                                                           |
| `CRON_SECRET`                      | Vercel                       | Bearer authorization for all scheduled routes; optionally BWS for intentional local calls                                                                                                                                |
| `OPENAI_API_KEY`                   | BWS / Vercel                 | Project-scoped credential for server-side Responses generation, image enrichment, embeddings, and File Search projection/retrieval; keep production and non-production projects separate                                 |
| `GENERATION_EXACT_COPY_KEYS`       | BWS / Vercel                 | Secret JSON key-version registry for one-way exact-copy protection; retain every version still named by a current or protected superseded cohort                                                                         |
| `OPENAI_IMAGE_ENRICHMENT_MODEL`    | Vercel / BWS or local `.env` | Non-secret evaluated vision model route recorded on every derived image representation; local configuration exercises only the isolated provider boundary, not the deployed asset lifecycle                              |
| `OPENAI_RETRIEVAL_ENVIRONMENT`     | Vercel / BWS or local `.env` | Non-secret stable lowercase ownership label written to Beauty Co. File Search attachments; use a distinct value for each logical environment                                                                                 |
| `OPENAI_RETRIEVAL_VECTOR_STORE_ID` | Vercel / BWS or local `.env` | Non-secret operator-created stable vector-store ID for one logical environment; keep a replaced store accessible until reconciliation removes owned objects                                                              |
| `SENTRY_DSN`                       | Vercel                       | `instrument.server.mjs` (server) and the client build's define globals                                                                                                                                                   |
| `SENTRY_AUTH_TOKEN`                | Vercel                       | Source-map upload during production builds                                                                                                                                                                               |
| `VERCEL_OIDC_TOKEN`                | Vercel                       | Short-lived, request-scoped authorization for private Blob and for the Vercel Sandbox control plane                                                                                                                      |
| `BLOB_STORE_ID`                    | Vercel                       | Non-secret store selector passed explicitly to every Blob operation                                                                                                                                                      |
| `BLOB_WEBHOOK_PUBLIC_KEY`          | Vercel                       | Non-secret key that verifies upload-completed callbacks                                                                                                                                                                  |
| `VERCEL_TOKEN`                     | GitLab CI/CD                 | The pipeline's deploy token: `deploy-preview`, the production candidate, and `promote`                                                                                                                                   |
| `PRODUCTION_DATABASE_HOST`         | GitLab CI/CD / Vercel        | Non-secret hostname naming where production lives: the migration gate requires `DATABASE_URL` to match it, and every deployment refuses to serve production's database unless it is production                           |
| `NEON_API_KEY`                     | GitLab CI/CD                 | The project-scoped Neon key the rehearsal, `deploy-preview`, `preview-migration`, and the two preview write-proof jobs share: creates and deletes the ephemeral branch, and reads the preview branch's connection string |
| `NEON_PROJECT_ID`                  | GitLab CI/CD                 | Non-secret Neon project id those jobs address                                                                                                                                                                            |
| `NEON_PRODUCTION_BRANCH_ID`        | GitLab CI/CD                 | Non-secret branch id pinning which parent the rehearsal may copy, and which branch preview may never be handed                                                                                                           |
| `NEON_PREVIEW_BRANCH_ID`           | GitLab CI/CD                 | Non-secret branch id naming the long-lived non-production branch pipeline-built preview deployments run on                                                                                                               |

The delivery pipeline adds a fourth home: GitLab CI/CD variables (Settings →
CI/CD → Variables), used only by the `main`-pipeline delivery jobs and never
by merge-request pipelines. README § Delivery is the complete list — it also
includes `DATABASE_URL` scoped to the `production` environment, the
development-instance Clerk pair, `E2E_CLERK_USER_EMAIL`, and
`VERCEL_AUTOMATION_BYPASS_SECRET` — with the masking, protection, and
environment-scoping each one needs. `NEON_API_KEY` follows the
one-credential-per-consumer rule deliberately: it is a **project-scoped**
Neon key that can create and delete branches in this one project and nothing
else, it never enters BWS or a local shell, and it is deliberately _not_
scoped to the `production` environment because none of the rehearsal,
`deploy-preview`, `preview-migration`, `preview-write-marker`, or
`preview-write-proof` may declare that environment. Four delivery jobs put a
runtime connection string on a runner, and all four take it from the same
resolver, which refuses production's: `deploy-preview` writes it to an
owner-only file it deletes the moment the Vercel CLI has read it, and the other
three hold it in-process only for as long as their one piece of work takes —
applying the committed migrations, stamping the smoke user's row with the write
marker, and reading back whether the smoke replaced it. The production scope exposes the database
pair only to the two jobs that declare `environment: production`: the manual
migration uses it, while promote unsets both values before starting any tool
and removes them again at the Vercel CLI process boundary. The shared
environment preserves GitLab's outdated-deployment protection across the
serialized pair. Separately, `migration-validation` refuses any `DATABASE_URL`
that is not its own throwaway container.

`SENTRY_ORG` and `SENTRY_PROJECT` are non-sensitive coordinates set as plain
Vercel env vars beside the auth token; the source-map upload stays off until
all three are present. Sentry reporting itself is enabled only on production
deployments that carry the DSN.

The table grows as integrations land (OpenAI credentials arrive with the
generation phases; asset processing runs in-house on Vercel Sandbox as of
2026-08-20, so no processing-vendor credential will ever join it). Every
addition records its consumer here in the same MR that introduces it,
following the one-credential-per-consumer rule: each consumer gets its own
token so any one can be rotated or revoked without touching the others.

Storage is the exception that proves the rule: it adds nothing to BWS.
Storage access rides three values — `VERCEL_OIDC_TOKEN`, a bearer credential
that is short-lived and rotates on its own; `BLOB_STORE_ID`, an identifier;
and `BLOB_WEBHOOK_PUBLIC_KEY`, a public key the presigned upload path needs
in order to verify Vercel's upload-completed callback, and without which that
path refuses to run. None of them belongs in BWS, though for different
reasons: two are not credentials at all, and the third is one but expires
long before you would read it back. Treat the OIDC token like any other
bearer token while it is live — the rule against writing tokens into
repository files covers it.

That token's reach grew with Phase 2 processing, which is worth knowing before
treating it as a storage-only credential: the Vercel Sandbox SDK authorizes
against the same OIDC token and derives the team and project from its own
claims, so a live token also authorizes starting compute. That is the one place
this repository lets an SDK find a credential for itself rather than being
handed one — the SDK's supported injection seam wants a token, a team id and a
project id, and only the token exists in the runtime environment. The
consequences are the ones the rest of this file already asks for: it is read
per invocation and never cached, and no sandbox it creates receives a
credential of any kind.

The OIDC token is delivered two different ways, and only one of them is an
environment variable. In a deployed Vercel Function it arrives **on the
request**, as the `x-vercel-oidc-token` header, and `VERCEL_OIDC_TOKEN` is
never set in that process; locally the reverse holds, because `vercel env pull`
writes the variable and no header exists. Anything that reads the credential
must consult both. `app/lib/storage/storage-env.server.ts` does not do that
itself: it calls `getVercelOidcTokenSync` from `@vercel/oidc`, which is the
function `@vercel/blob` and `@vercel/sandbox` reach through when they resolve a
token for themselves, so which header carries it and how a handler reaches its
request stay the platform's contract rather than something this repository
restates. A reader that consults only the variable works on every developer
machine and fails in every deployment, which is exactly how it failed once
(2026-08-24, first live preview upload).

Locally, `vercel env pull` delivers **only** the OIDC token — measured
2026-08-20, the other two do not arrive with the pull. The store id is
printed by `vercel blob list-stores` and is supplied to the SDK explicitly;
the upload handler reads the callback public key explicitly and fails closed
without it, so configure both non-secret values for each Vercel environment.
Whether Vercel supplies the public key automatically still needs a live
Preview check — it remains on the storage live-acceptance list carried in the
delivery-pipeline MR's description, alongside the private-upload,
expired-read, and audited-deletion checks.
The development token lasts about twelve hours, so a stale-credential
failure means refreshing the Vercel-issued credential rather than hunting a
leak. Do not retain an env-pull file containing that bearer token in this
repository; live storage work belongs in a Vercel runtime until a file-free
local injection path is documented.

That limitation applies to corpus creation as well as storage debugging. A
local app may create database metadata, but it cannot carry a new asset through
upload completion, scheduled dispatch, and Sandbox processing. Use the
protected-`main` shared Preview deployment for live ingestion and enrichment
acceptance, after `preview-migration` has brought its Neon branch to the
deployment's schema.

Creating a store also adds a fourth variable that is a real secret —
`BLOB_READ_WRITE_TOKEN`, a long-lived static read-write credential. The
dashboard flow preselects it for Production and Preview; the CLI
(`vercel blob create-store`) injects it into whatever environment it
connects, Development included (measured 2026-08-20). Deselect it at creation
where the flow allows, and delete it afterwards regardless — noting that
`vercel env pull` keeps a locally present variable it no longer finds
remotely, so purging it from `.env.local` means deleting the file and
re-pulling. This is the one storage step that is not
self-correcting: the presigned upload path never needs the token, so nothing
breaks to tell you it is still there, while its presence quietly converts a
broken OIDC setup from a loud failure into a silent fallback onto a permanent
credential (brief §18.2). Do not move it into BWS instead. The point is that it
should not exist.

The application reinforces that operator step: every storage entry point
refuses to initialize if `BLOB_READ_WRITE_TOKEN` is present. This cannot prove
that the variable was removed from an environment nobody has invoked, so the
dashboard or CLI check remains mandatory after every store connection. On
2026-08-20 it confirmed the variable absent from Development, Preview, and
Production after the three final stores were connected.

Production deployment env vars are managed in the Vercel dashboard (source
of truth for prod). BWS is the source of truth for local development.

### Generation exact-copy keys

`GENERATION_EXACT_COPY_KEYS` is a secret JSON object mapping each configured
exact-copy cohort key version to a base64-encoded key of at least 32 bytes, for
example `{"v1":"<base64>"}`. Keep every key version needed by the current
cohort or by a superseded cohort with unexpired protected hashes. Rotate by
adding the new secret value before the admin surface creates the cohort; remove
an old value only after its cohort is retired. The application fails closed
when a required version cannot be resolved and never stores the key in Neon,
audit metadata, logs, or `.env` files.
