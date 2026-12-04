/**
 * Custom ESLint rules for the project
 */

import reactHooksPrefix from "./react-hooks-prefix.js";
import requireClsx from "./require-clsx.js";
import requireReactTypesPrefix from "./require-react-types-prefix.js";
import requireStandaloneReturnType from "./require-standalone-return-type.js";
import serverOnlyDbImports from "./server-only-db-imports.js";
import vercelBlobBoundary from "./vercel-blob-boundary.js";

export default {
  rules: {
    "react-hooks-prefix": reactHooksPrefix,
    "require-clsx": requireClsx,
    "require-react-types-prefix": requireReactTypesPrefix,
    "require-standalone-return-type": requireStandaloneReturnType,
    "server-only-db-imports": serverOnlyDbImports,
    "vercel-blob-boundary": vercelBlobBoundary,
  },
};
