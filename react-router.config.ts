import { sentryOnBuildEnd } from "@sentry/react-router";
import type { Config } from "@react-router/dev/config";

export default {
  ssr: true,
  buildDirectory: "build",

  future: {
    v8_middleware: true,
    v8_passThroughRequests: true,
    v8_splitRouteModules: true,
    v8_trailingSlashAwareDataRequests: true,
    v8_viteEnvironmentApi: true,
  },

  // Uploads production source maps to Sentry so stack traces resolve to
  // real code. Runs only on Vercel production builds that carry the upload
  // credentials; every other build (local, CI, previews) skips it.
  buildEnd: async ({
    viteConfig: viteConfig,
    reactRouterConfig: reactRouterConfig,
    buildManifest: buildManifest,
  }) => {
    if (
      process.env["VERCEL_ENV"] !== "production" ||
      process.env["SENTRY_AUTH_TOKEN"] === undefined
    ) {
      return;
    }

    await sentryOnBuildEnd({
      viteConfig: viteConfig,
      reactRouterConfig: reactRouterConfig,
      buildManifest: buildManifest,
    });
  },
} satisfies Config;
