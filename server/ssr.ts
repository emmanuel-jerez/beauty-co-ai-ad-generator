import { createRequestHandler, type ServerBuild } from "react-router";

async function loadServerBuild(): Promise<ServerBuild> {
  const build = await import("virtual:react-router/server-build");
  return {
    assets: build.assets,
    assetsBuildDirectory: build.assetsBuildDirectory,
    entry: build.entry,
    future: build.future,
    isSpaMode: build.isSpaMode,
    prerender: build.prerender,
    publicPath: build.publicPath,
    routeDiscovery: build.routeDiscovery,
    routes: build.routes,
    ssr: build.ssr,
    ...(build.basename === undefined ? {} : { basename: build.basename }),
    ...(build.allowedActionOrigins === undefined
      ? {}
      : { allowedActionOrigins: build.allowedActionOrigins }),
    ...(build.unstable_getCriticalCss === undefined
      ? {}
      : { unstable_getCriticalCss: build.unstable_getCriticalCss }),
  };
}

const handleRequest = createRequestHandler(
  loadServerBuild,
  import.meta.env.MODE,
);

export default {
  fetch: handleRequest,
};
