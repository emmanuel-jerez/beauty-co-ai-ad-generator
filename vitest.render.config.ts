/// <reference types="vitest/config" />
import { defineConfig } from "vite";

// Runs as the "render" project of vite.config.ts's test.projects. It is
// referenced there by file path, so it does NOT inherit that config: any
// global defined in one file must be defined in the other.
export default defineConfig({
  // app/lib/observability/sentry.ts reads these at module scope, so any
  // render test that transitively imports it fails to load without them.
  // Sentry stays off under test; vite.config.ts supplies the real values for
  // app builds.
  define: {
    __SENTRY_DSN__: JSON.stringify(null),
    __SENTRY_ENABLED__: JSON.stringify(false),
    __SENTRY_TRACES_SAMPLE_RATE__: JSON.stringify(0),
  },

  resolve: {
    tsconfigPaths: true,
  },

  test: {
    name: "render",
    environment: "jsdom",
    include: ["app/**/*.render.test.{ts,tsx}"],
    globals: true,
  },
});
