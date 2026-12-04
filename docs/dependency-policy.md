# Dependency Management Policy

## 7-Day Update Delay

New dependency versions must wait **7 days** after publication before being
adopted in this project. This applies to all production and development
dependencies, and is enforced by `minimumReleaseAge` in `pnpm-workspace.yaml`.

### Rationale

Recent supply-chain attacks have shown that malicious releases are often
detected by the community within the first several days after publication. A
7-day buffer gives the ecosystem more time to identify, report, and remove
compromised versions before this repository adopts them.

### Process

1. **Do not** update dependencies on the day they are published.
2. Wait at least 7 days from the npm publish timestamp.
3. Check the package's GitHub issues, release notes, and npm advisories before
   updating.
4. Confirm `pnpm install --frozen-lockfile` succeeds without introducing an
   alternate lockfile.
5. For critical security patches to _our own_ dependencies, the 7-day delay may
   be shortened with explicit team approval if the patch addresses a
   vulnerability that actively affects this app.

## Release-Age Waivers

The security-patch exception in step 5 above is applied by listing the exact
version under `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`. Every waiver
is temporary by construction: it exists only until that release clears the
7-day window, and it must be removed then. A waiver never removes the matching
`overrides` pin, which is what actually holds the patched version.

Each entry carries two halves of a record, and `pnpm check:dependency-waivers`
enforces both:

1. **A dated removal comment in the YAML.** A comment containing
   `Remove after YYYY-MM-DD` must precede the entry; one comment may cover
   several entries that follow it, and an inline comment on an entry's own line
   covers just that entry. The date is the day the release clears the 7-day
   window, so the removal is due the day after it. An entry with no parseable
   date fails the check — that is what forces new waivers into this format, and
   what catches a comment lost to a tool rewrite.
2. **An entry in the waiver ledger below.** Record the spec exactly as it
   appears in the YAML, the reason, who approved it, and the removal condition.
   The YAML comment is deleted along with the waiver, so the ledger is the only
   durable record that the waiver was ever reviewed. When the waiver comes out,
   move its entry down to "Retired waivers" rather than deleting it. The check
   reads only the active list, which is what stops a retired entry from
   standing in for a fresh approval — re-adding a spec a year from now needs
   its own review, not last year's.

Removing a waiver early is safe to attempt: `pnpm install --frozen-lockfile`
re-verifies every lockfile entry against `minimumReleaseAge` and fails with
`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`, naming the package and its real npm
publish timestamp. Keeping one too long is the silent direction — nothing in
`pnpm` objects — which is why the expiry half of the check runs on the daily
scheduled pipeline instead of on merge requests. The shape half is asserted
against these files by `pnpm agent:check`, so a malformed or unrecorded waiver
fails on the commit that introduces it.

### Waiver ledger

No waivers are currently in effect. This repository started with an empty
ledger on purpose: the reference repository's waivers were its own, reviewed
for its own dependency tree, and none carry over.

### Retired waivers

None yet. An entry moved down from the active list keeps everything it
recorded there, as precedent.

## Audit Exceptions

`pnpm audit --audit-level=high` runs in `.husky/pre-commit` and remains
mandatory. A specific advisory may be ignored in `pnpm-workspace.yaml`
(`auditConfig.ignoreGhsas`) only after an applicability review and explicit
team approval, with the rationale and removal condition recorded here.

No advisories are currently ignored.

### Known non-applicable advisories

`pnpm audit` reports one moderate advisory that is deliberately not waived,
because `--audit-level=high` already lets it through and an `ignoreGhsas` entry
would imply a review it does not need: `esbuild` 0.18.x, reached only through
`drizzle-kit > @esbuild-kit/esm-loader > @esbuild-kit/core-utils` (a deprecated
chain drizzle-kit still ships). The advisory is about esbuild's _development
server_ allowing any website to read its responses; drizzle-kit uses esbuild
only to transpile `drizzle.config.ts` and never starts that server. It
disappears when drizzle-kit drops the deprecated loader. Re-check on every
drizzle-kit upgrade rather than assuming it is still the same finding.

## 14-Day High-Risk Review Gate

Some direct dependencies carry higher blast radius because they touch auth,
secrets, database access, server runtime, deployment, builds, code generation,
package execution, or lifecycle scripts. Updates to these packages must wait
**14 days** from the npm publish timestamp unless the security-patch exception
above applies.

`pnpm` enforces the repository-wide 7-day default. The 14-day gate is a manual
review requirement until a custom checker is added.

High-risk direct dependencies include (today and as Phase 1 lands them):

- Runtime and security-sensitive packages:
  `@clerk/react-router`, `@neondatabase/serverless`, `@vercel/oidc`,
  `@vercel/sandbox`, `drizzle-orm`, `effect`, `pg`, `zod`
- Framework, server, and deployment packages:
  `@react-router/node`, `@vercel/functions`, `nitro`, `react-router`, `workflow`
- Build and developer-execution packages:
  `@effect/language-service`, `@react-router/dev`, `@tailwindcss/vite`,
  `drizzle-kit`, `husky`, `lint-staged`, `tailwindcss`, `tsx`, `typescript`,
  `vite`, `vitest`

`effect` is on that list because it is the server's configuration parser and
the in-memory holder of every application-owned credential: `Redacted` values
come out of it, and `app/lib/env/config-source.server.ts` reads the process
environment through its `ConfigProvider`. A compromised release would sit
between the platform's environment and every secret the server uses. Import it
from `effect/<Module>` paths rather than the package root — the root re-exports
every module, and loading the whole barrel costs roughly 120 ms of module-load
time per process against roughly 45 ms for the nine modules this repository
actually uses, which a serverless cold start pays for nothing.

`@vercel/functions` is on that list because `waitUntil` controls which work a
Vercel Function keeps alive after its response has returned. The upload
callback uses it to start Sandbox processing without making callback success
depend on a decoder run, so a compromised or incompatible release could either
drop durable work's immediate wake-up or hold request execution unexpectedly.
It is imported only from the upload protocol route, and the outbox plus cron
remain the recovery boundary when the continuation does not finish.

`@vercel/sandbox` reaches the deployed function with one prerelease behind it:
it declares `@workflow/serde` 4.1.0-beta.2 and loads it at module import for its
own serialization. Nothing in this repository imports it, and nothing on this
page forbids a prerelease that arrives transitively — but a beta on the
production cold-start path is worth knowing rather than discovering, so it is
recorded here and re-checked on every SDK upgrade.

`workflow` 4.8.2 and `nitro` 3.0.260610-beta are the exact, release-aged pins
behind the durable runtime. Nitro 3 is still published under a beta version,
but it is the integration the Workflow SDK's current React Router guide and
Vite plugin use to produce Vercel Build Output API functions. The repository's
build guard checks that this one server contains the React Router catch-all,
the queue-triggered workflow/step functions, the tokenized webhook, and the
existing route-duration functions. Revisit the Nitro prerelease when Nitro 3
stabilizes or Workflow ships a direct React Router adapter; do not float either
package independently in the meantime.

Workflow's adapters currently resolve vulnerable `undici` 7.28.0 and `nanoid`
5.1.6 within otherwise compatible ranges. Scoped overrides hold only those
edges at patched, release-aged 7.29.0 and 5.1.16; they must be removed once the
owning `@workflow/*` packages declare those minimums. The same shape holds
`fast-uri` at release-aged 3.1.6 on the one `ajv` edge the `shadcn` CLI's
development-time dependencies reach, for the four high advisories published
against 3.1.5 in early September 2026; remove it once `ajv` declares that
minimum. The SDK also brings two
optional install scripts. `@swc/core`'s script is denied because its platform
binary is already present and its fallback shells out to npm, while
`cbor-extract` is denied because `cbor-x`'s JavaScript fallback is correct. The
build and a direct encode/decode smoke cover both decisions.

`@effect/language-service` is on that list because of what it is allowed to do
to the compiler rather than what it does by default. It is a TypeScript
language-service plugin, so an editor set to the workspace TypeScript loads it
into the same process that reads every file in the project, and the package
ships a `patch` command that rewrites the installed `typescript`. That command
is deliberately unused here: under pnpm the installed compiler is a hard link
into the shared content-addressed store, so patching it would reach every other
project on the machine. The headless `pnpm check:effect-diagnostics` gate runs
the same diagnostics through the package's own CLI and leaves `typescript`
alone, and the pipeline's `verify` job runs it beside `pnpm typecheck` rather
than inside `pnpm build`, whose script graph is pinned as the migration-free set
Vercel may execute. Its published `main` field points at a file the tarball does not contain
(`index.cjs`), so Node resolves it through the legacy `index.js` fallback and
prints a `DEP0128` deprecation warning; that is a packaging defect upstream, not
a sign of a bad install, and it should disappear on an upgrade rather than be
worked around here.

`@vercel/oidc` is on that list because it resolves the credential that
authorizes everything this application does with storage and with compute. It
is what turns "the platform issued a token for this request" into a string, and
it is deliberately the only thing in this repository that knows how — which
header carries the token, and how a handler reaches the request it is serving,
are read through its `getVercelOidcTokenSync` rather than restated in
`app/lib/storage/storage-env.server.ts`. A compromised release would sit between
the platform and every authorized call. It was already in the tree as a
dependency of `@vercel/blob` and `@vercel/sandbox` before it was declared here
(2026-08-24), so declaring it added an importer entry rather than any code.
There are two copies: `@vercel/blob` accepts `^3.6.1` and dedupes onto the
declared 3.8.4, while `@vercel/sandbox` pins 3.2.0 exactly and keeps its own.
Both implement the same lookup today; confirm they still agree when either SDK
is upgraded.

`@vercel/sandbox` is on that list because it starts compute. It resolves its
own credential the same way — the request-scoped OIDC token, from the request
in a deployment and from `VERCEL_OIDC_TOKEN` locally — and the sandboxes it
creates are where this application decodes files nobody vouched for; a
compromised release would sit between the platform's API and every processing
run. It is reached from exactly one module,
`app/lib/processing/sandbox.server.ts`, and `eslint.config.mjs` refuses a value
import of it anywhere but a `.server` module.

### Accepted shortfalls

The 14-day gate is reviewed by a person, so an accepted shortfall has to be
written down or it is indistinguishable from nobody having looked. Record the
package, the version, how far short it was, why it was accepted, and who
accepted it. Unlike a release-age waiver there is nothing to remove later:
this is a note about one adoption, not a suppression that expires. Keep the
entries; a second shortfall for the same package is its own decision, not a
precedent.

- **`@vercel/oidc@3.8.4`**, adopted 2026-08-25 at 13.3 days old — roughly
  sixteen hours short of fourteen. Accepted by Emi Jerez. The adoption
  declared a package the tree already contained at that exact version, pulled
  in by both `@vercel/blob` and `@vercel/sandbox` and already loading in
  production, so the lockfile gained an importer entry and nothing new began
  executing; the exposure the gate exists to delay had already been taken.
  Weighed against holding a fix for a defect that left every deployed storage
  operation — uploads, previews, processing, cleanup — failing closed in
  production.

### Dependencies installed inside a sandbox

`sharp` is not in `package.json`. The processing sandbox installs it at run time,
because it runs there and not here, and that puts it outside every mechanism on
this page — no lockfile entry, no `minimumReleaseAge`, no `pnpm audit`. The
compensation is that its version is pinned in
`app/lib/processing/processing-policy.ts` (`SANDBOX_SHARP_VERSION`, `0.35.3`,
published 2026-07-01) and the sandbox may reach only the npm registry while it
installs. Treat a change to that constant as a dependency update and apply the
gates above to it by hand: it is the code that touches untrusted bytes.

`pg` is the explicit production-migration transport: the gated CLI statically
imports it with Drizzle's node-postgres migrator, so production never relies on
drizzle-kit's installed-package driver discovery or a post-start output check.
It is also load-bearing for the `migration-validation` job and local
`pnpm db:migrate`: drizzle-kit prefers installed `pg` and otherwise falls back
to `@neondatabase/serverless`, which cannot reach the validation job's plain
Postgres container. One more caller constructs a `pg` client directly:
`scripts/preview-write-proof-cli.ts`, which both `preview-write-marker` and
`preview-write-proof` run against a Neon connection string. The application's
own runtime client is unaffected: it always imports `@neondatabase/serverless`
explicitly. Before moving this package's major version, read the `pg` entry
under [Upgrade Tripwires](#upgrade-tripwires): what that upgrade changes is not
visible in any diff.

If a high-risk update must land before 14 days for an approved security patch,
record the approval and reason in the merge request.

## Pinned Dependencies

Direct `dependencies` and `devDependencies` use exact versions with no `^` or
`~` range. Runtime packages with direct access to secrets or database
credentials must stay exact-pinned. Update pinned packages only after
verifying the changelog and waiting the applicable 7-day or 14-day gate.

## Upgrade Tripwires

Some upgrades change behavior without changing a line in this repository, so the
merge request that adopts one has nothing in its diff to review. Each entry below
names a specific thing to settle before that version moves. The list grows when
one is found, not when one bites.

- **`pg` past 8.x silently weakens every database connection's TLS.** `pg` 8.22
  treats the `sslmode` values `prefer`, `require`, and `verify-ca` as aliases for
  `verify-full`, so a Neon connection string — which carries `sslmode=require` —
  gets full certificate and hostname verification today. `pg` 9 and
  `pg-connection-string` 3 adopt standard libpq semantics, where `require`
  encrypts but verifies nothing: no certificate, no hostname. Nothing here would
  fail. It reaches every Neon connection `pg` opens, which is more places than
  the obvious one — the gated production migration, the migration rehearsal, the
  preview migration, `scripts/preview-write-proof-cli.ts` behind both preview
  write-proof jobs, and, through drizzle-kit's preference for an installed `pg`,
  the local `pnpm db:migrate`, `pnpm db:studio`, and `pnpm test:db` against the
  development branch (see the `pg` paragraph under
  [Dependencies installed inside a sandbox](#dependencies-installed-inside-a-sandbox)).
  `migration-validation` is the exception, and not because it is local — it
  reaches a service container over TCP — but because its connection string
  carries no `sslmode` at all, so there is nothing for the new semantics to
  reinterpret. The one that matters most is the first: `production-migration`
  runs
  [`app/lib/db/node-postgres-migrate.server.ts`](../app/lib/db/node-postgres-migrate.server.ts),
  which is `pg` against a production connection string. Before adopting `pg` 9,
  state the intent in the connection string (`sslmode=verify-full`, or
  `uselibpqcompat=true` to accept libpq's meaning deliberately) rather than
  inheriting whatever the provider wrote. The application's runtime client is
  unaffected: it imports `@neondatabase/serverless`. Observed 2026-08-25 as a
  startup warning in the `preview-write-proof` job.

## Emergency Known-Good Rollback

If a newly adopted dependency version is later flagged as compromised or
regressed, roll back to the most recent known-good version in a reviewed merge
request. Keep `pnpm-lock.yaml` committed and verify with
`pnpm install --frozen-lockfile`.

## Install-Time Script Policy

- Lifecycle scripts are controlled by pnpm build approvals, not by a global
  `ignore-scripts=true` setting.
- `pnpm config list` must show `strictDepBuilds: true`; packages that are not
  explicitly approved or denied in `pnpm-workspace.yaml` under `allowBuilds`
  fail install instead of running silently.
- Packages marked `true` under `allowBuilds` are approved to run build scripts.
  Packages marked `false` are intentionally denied. Adding or changing an entry
  requires a code review justification.
- Do not add `ignore-scripts=true` unless the team deliberately changes this
  enforcement model and verifies that approved build dependencies such as
  `husky` still work.
