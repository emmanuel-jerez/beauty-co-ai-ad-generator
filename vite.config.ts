import { sentryReactRouter } from "@sentry/react-router";
/// <reference types="vitest/config" />
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
import { cp } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { workflow } from "workflow/vite";

const DEFAULT_SENTRY_TRACES_SAMPLE_RATE = 0.2;

function reactRouterNitroManifestPlugin(): Plugin {
  return {
    name: "react-router-nitro-manifest",
    applyToEnvironment: (environment) => environment.name === "client",
    async writeBundle(options): Promise<void> {
      if (options.dir === undefined) {
        throw new Error(
          "React Router client build did not provide an output directory.",
        );
      }

      await cp(resolve(options.dir, ".vite"), resolve("build/client/.vite"), {
        recursive: true,
      });
    },
  };
}

function readSentryTracesSampleRate(value: string | undefined): number {
  if (value === undefined || value.trim() === "") {
    return DEFAULT_SENTRY_TRACES_SAMPLE_RATE;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    console.warn(
      `Ignoring invalid VITE_SENTRY_TRACES_SAMPLE_RATE="${value}". Expected a number from 0 to 1.`,
    );
    return DEFAULT_SENTRY_TRACES_SAMPLE_RATE;
  }

  return parsed;
}

function readNonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

export default defineConfig((config) => {
  const isTest = config.mode === "test";
  // Sentry configuration comes from the environment, never from the
  // repository (docs/secrets.md): the DSN and upload credentials live in
  // Vercel env vars and BWS. Reporting is enabled only on production
  // deployments that actually carry a DSN, and the source-map upload
  // additionally needs the auth token and project coordinates.
  const sentryDsn = readNonEmpty(process.env["SENTRY_DSN"]);
  const sentryAuthToken = readNonEmpty(process.env["SENTRY_AUTH_TOKEN"]);
  const sentryOrg = readNonEmpty(process.env["SENTRY_ORG"]);
  const sentryProject = readNonEmpty(process.env["SENTRY_PROJECT"]);
  const isSentryEnabled =
    process.env["VERCEL_ENV"] === "production" && sentryDsn !== undefined;
  const isSentryBuildUploadEnabled =
    isSentryEnabled &&
    sentryAuthToken !== undefined &&
    sentryOrg !== undefined &&
    sentryProject !== undefined;
  const sentryTracesSampleRate = readSentryTracesSampleRate(
    process.env["VITE_SENTRY_TRACES_SAMPLE_RATE"],
  );

  return {
    // Any global added here must also be defined in vitest.render.config.ts.
    // The render project is referenced below by file path, so it does not
    // inherit this config. app/lib/observability/sentry.ts reads these at
    // module scope, so a missing define breaks render tests at import.
    define: {
      __SENTRY_DSN__: JSON.stringify(sentryDsn ?? null),
      __SENTRY_ENABLED__: JSON.stringify(isSentryEnabled),
      __SENTRY_TRACES_SAMPLE_RATE__: JSON.stringify(sentryTracesSampleRate),
    },

    plugins: [
      tailwindcss(),
      reactRouter(),
      ...(!isTest
        ? [
            nitro({
              serverDir: "./server",
              vercel: {
                functionRules: {
                  "/api/cron/image-enrichment": { maxDuration: 300 },
                  "/api/cron/generation-launch": { maxDuration: 60 },
                  "/api/cron/outbox-dispatch": { maxDuration: 300 },
                  "/api/cron/retrieval-projection": { maxDuration: 300 },
                  "/api/cron/storage-expiry": { maxDuration: 60 },
                  "/api/storage/uploads/handle": { maxDuration: 300 },
                },
              },
            }),
            reactRouterNitroManifestPlugin(),
            workflow({ dirs: ["workflows"] }),
          ]
        : []),
      ...(isSentryBuildUploadEnabled
        ? [
            sentryReactRouter(
              {
                org: sentryOrg,
                project: sentryProject,
                telemetry: false,
                authToken: sentryAuthToken,
              },
              config,
            ),
          ]
        : []),
    ],

    ...(!isTest
      ? {
          environments: {
            ssr: {
              build: {
                rollupOptions: {
                  input: "./server/ssr.ts",
                },
              },
            },
          },
        }
      : {}),

    resolve: {
      tsconfigPaths: true,
    },

    test: {
      globals: true,
      // Unit and render run as Vitest projects under this root config so one
      // `vitest run --coverage` produces a single merged report. Coverage
      // must stay at this root level: Vitest does not support per-project
      // coverage. Db (vitest.db.config.ts) and e2e (Playwright) suites stay
      // separate, and the guard-script/hook tests run under `node --test`
      // inside `pnpm agent:check`.
      projects: [
        {
          // Inherits this file's plugins and `define` globals.
          extends: true,
          test: {
            name: "unit",
            include: [
              "app/**/*.test.{ts,tsx}",
              // TypeScript build-time guards live under scripts/ and their
              // tests run here; a test placed beside one of them would
              // otherwise match nothing and pass silently. The plain `.mjs`
              // guard scripts keep their `node --test` suites inside
              // `pnpm agent:check`.
              "scripts/**/*.test.ts",
            ],
            exclude: [
              "app/**/*.db.test.{ts,tsx}",
              "app/**/*.render.test.{ts,tsx}",
            ],
          },
        },
        // Referenced by path, so it keeps its own environment and `define`
        // globals and does not inherit this config (see the comment there).
        "./vitest.render.config.ts",
      ],
      coverage: {
        provider: "v8",
        reporter: ["text", "json", "html"],
        reportsDirectory: "coverage",
        include: ["app/**/*.{ts,tsx}"],
        exclude: [
          "app/**/*.test.{ts,tsx}",
          "app/**/*.types.ts",
          // Declarative registries, excluded for the same reason: they contain
          // no logic to cover, and what would actually be worth asserting
          // about them is asserted elsewhere. `app/routes.ts` is checked by the
          // route tests; `app/lib/db/schema.ts` is checked by the generated
          // migration and by app/lib/db/schema.db.test.ts, which drives every
          // constraint in it against a real Postgres — a suite that
          // deliberately does not count toward these floors. Leaving the schema
          // in would mean each new table ratchets the floors down for having
          // added table definitions.
          "app/routes.ts",
          "app/lib/db/schema.ts",
          // Excluded for the same reason, one step further on: every branch in
          // the Clerk synchronization module is driven by
          // app/lib/auth/identity-sync.db.test.ts against a real Postgres, and
          // that suite deliberately does not count toward these floors. Its
          // upsert cannot be exercised without a database — a mocked Drizzle
          // would assert that this repository's own fake behaves as written.
          // Leaving the file in would mean the floors ratchet down every time a
          // table joins the synchronization.
          "app/lib/auth/identity-sync.server.ts",
          // The same case, for the same reason: these are database statements
          // and transaction protocols. What is worth asserting about them — that a
          // rolled-back transaction leaves no outbox row, that two dispatchers
          // never claim one event or one expired upload, and that an audit row
          // cannot be rewritten — is asserted in the corresponding `.db.test`
          // suites against a real Postgres, and none of those claims can be
          // made against a fake. The *decisions* around them are not excluded:
          // dispatch and storage policy, expiry orchestration, idempotency, and
          // audit event validation all count toward these floors and are
          // unit-tested without a database. Library review and terminal
          // governance follow that split: their scope/schema/action-result
          // policy counts here, while candidate and replacement guards run
          // under the same locks as the writes and are driven through every
          // result, constraint, race, and rollback by the database suites. Keep
          // it that way — a rule that only a query file enforces, with no CHECK
          // constraint behind it, does not belong on the unmeasured side of
          // this line.
          "app/lib/outbox/outbox.server.ts",
          "app/lib/audit/audit.server.ts",
          "app/lib/storage/upload-intent.server.ts",
          "app/lib/processing/asset-processing.server.ts",
          "app/lib/assets/asset-library.server.ts",
          "app/lib/assets/asset-review.server.ts",
          "app/lib/assets/asset-governance.server.ts",
          "app/lib/openai/image-representation.server.ts",
          "app/lib/openai/retrieval-candidate.server.ts",
          "app/lib/openai/retrieval-projection.server.ts",
          // Novelty follows the same measured split. Exact pgvector search,
          // workflow-scoped advisory locking, atomic concept reservation,
          // cohort fanout, and replay-safe persistence are transaction/query
          // modules driven against Postgres by novelty.db.test.ts. The pure
          // distance, canonicalization, policy, signal, and evaluation-harness
          // decisions remain in this report.
          "app/lib/novelty/exact-copy-store.server.ts",
          "app/lib/novelty/fingerprint-store.server.ts",
          "app/lib/novelty/novelty-store.server.ts",
          "app/lib/novelty/novelty.server.ts",
          // Individual generation keeps the same measured boundary. The
          // configuration transaction/query layer runs against Postgres in
          // generation-configuration.db.test.ts, while request/source/audit/
          // outbox commit, context resolution, kernel replay, provider
          // provenance, lifecycle CAS, and private read models run there in
          // generation-kernel.db.test.ts. Provider parsing, launch
          // orchestration, environment policy, schemas, path safety, and the
          // rendered workspaces remain in this coverage report.
          "app/lib/generation/configuration.server.ts",
          "app/lib/generation/context.server.ts",
          "app/lib/generation/kernel.server.ts",
          "app/lib/generation/lifecycle.server.ts",
          "app/lib/generation/provider-operations.server.ts",
          "app/lib/generation/request.server.ts",
          "app/lib/generation/workspace.server.ts",
          // The Workflow Center keeps that split one level up: its four
          // owner-scoped queries run against Postgres in
          // workflow-center.db.test.ts, while the filter vocabulary, retry
          // dispatch, row assembly, lineage parsing, action orchestration, and
          // the rendered page remain in this report.
          "app/features/workflows/workflow-center.server.ts",
        ],
        thresholds: {
          // Ratchet floors. Every number below is the actual measured on
          // this branch at the commit that set it, truncated to an integer
          // and then dropped 3 points: a uniform slack band, so a floor
          // never trips on rounding or a one-line refactor but any real
          // decay does trip it. Re-derive with the temporary-100%-threshold
          // technique (set a glob to 100 and read the actual back out of
          // vitest's ERROR lines) whenever you raise them. The entry files
          // (entry.client, entry.server, root middleware) run only in a real
          // server or browser, so the global floor reads low by design;
          // per-glob floors keep the tested trees honest.
          //
          // The global floor is measured across every included file,
          // glob-matched ones included; a glob entry adds a second, narrower
          // floor rather than carving its files out of the global number.
          //
          // Re-measured with governed Library review and approval. The measured
          // global actuals are branches 89.51, functions 89.90, lines 93.56,
          // statements 92.97; `app/lib/**` is branches 92.44, functions 94.30,
          // lines 96.64, statements 95.97; `app/components/**` is branches
          // 90.09, functions 94.44, lines 96.92, statements 95.90.
          //
          // The new review and approved-reference cards raise the component
          // branch and function floors. Their previews, empty states, optional
          // metadata, decisions, and server feedback are driven by the render
          // project rather than reasoned about.
          //
          // `app/lib/**` branches stay at 90 rather than following the formula
          // down to 89, which is the same deliberate exception the processing
          // pipeline recorded: that tree is classification-heavy — most of its
          // branches are "which kind of failure is this" — so the slack band
          // narrows instead of the floor dropping. A change that pushes this
          // below 90 should cover the branches it added rather than lower the
          // number.
          //
          // The query-only asset-library DAO and transactional review/governance
          // DAOs join the existing database exclusions, for the reason the
          // upload-intent and asset-processing DAOs did. Only a real Postgres
          // suite can vouch for filters, joins, row locks, and atomic
          // state-plus-audit/outbox writes; their `.db.test.ts` suites do,
          // deliberately outside these floors.
          //
          // Image-representation persistence follows the same boundary: its
          // immutable artifact identity, reconciliation query, transactionally
          // enqueued approval, and retry state are driven by the database suite,
          // while its policy, provider, renderer, and consumer remain measured
          // here. Retrieval projections keep the same split: the provider,
          // consumer, reconciliation, and authorization policy remain measured,
          // while desired-state and candidate queries are exercised against
          // Postgres by retrieval-projection.db.test.ts. What stays uncovered
          // under `app/lib/**` is code this suite cannot run: the fourteen
          // excluded database modules, and the
          // graceful-shutdown handlers that need a real signal.
          //
          // `storage/upload.client.ts` used to be on that list by accident and
          // is now genuinely covered, which took finding out why it could not
          // be. The root config inherits React Router's Vite plugin, whose
          // `dot-client` transform replaces every export of a `.client` module
          // with `undefined` in a server environment — so under the unit
          // project that module was not merely untested, it was untestable,
          // and `coverage.all` reported its unexecuted self as 100% branches.
          // Its suite therefore lives in the render project, which carries no
          // such plugin. The same transform is why a render test that does not
          // drive an upload mocks the module rather than importing it:
          // loading it without calling it is what turns "never measured" into
          // "measured at zero".
          branches: 86,
          functions: 86,
          lines: 90,
          statements: 89,
          "app/lib/**": {
            branches: 90,
            functions: 91,
            lines: 93,
            statements: 92,
          },
          "app/components/**": {
            branches: 87,
            functions: 91,
            lines: 93,
            statements: 92,
          },
        },
      },
    },

    optimizeDeps: {
      exclude: ["@sentry/react-router"],
    },
  };
});
