/**
 * Reading `app/routes.ts` as data.
 *
 * That file is the security boundary: everything registered inside the
 * `layout("routes/protected.tsx", …)` block is behind the auth wall, and
 * everything outside it is served to anyone. Two guardrail tests depend on
 * knowing which is which — one proves the protected set refuses shared caching,
 * the other proves the public set is only what someone deliberately put there —
 * and they must not each carry their own copy of this parser, because a parser
 * that silently stops matching turns its guardrail into a no-op that still
 * passes.
 *
 * It reads the source text rather than importing the module because the
 * registry's *shape* is the fact being asserted. `import routes from
 * "../routes"` would flatten the layout nesting into an object where "outside
 * the block" is no longer visible, which is the exact distinction both tests
 * exist to make.
 */

export const PROTECTED_LAYOUT = "routes/protected.tsx";

export interface RegisteredRoute {
  /** The URL path, or `null` for an `index(...)` registration. */
  readonly path: string | null;
  /** The route module, as `app/routes.ts` spells it. */
  readonly file: string;
}

export interface RouteRegistry {
  /** Routes served to anyone: no Clerk session, no access scope. */
  readonly publicRoutes: readonly RegisteredRoute[];
  /** Routes behind the auth wall the protected layout establishes. */
  readonly protectedRoutes: readonly RegisteredRoute[];
}

/**
 * Comments are removed before the registry is scanned. `app/routes.ts` explains
 * the protected block in prose that necessarily quotes it, and a scan that
 * cannot tell code from commentary finds the explanation first — which silently
 * turns the whole route list into "the protected set" and fails on the public
 * routes.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:])\/\/.*$/gmu, "$1");
}

const ROUTE_PATTERN: RegExp =
  /(index|route)\s*\(\s*(?:"([^"]*)"\s*,\s*)?"(routes\/[^"]+)"/gu;

function parseRoutes(source: string): RegisteredRoute[] {
  const routes: RegisteredRoute[] = [];
  for (const match of source.matchAll(ROUTE_PATTERN)) {
    const file: string | undefined = match[3];
    if (file === undefined || file === PROTECTED_LAYOUT) continue;
    routes.push({ path: match[2] ?? null, file });
  }
  return routes;
}

/**
 * Split the registry into what is public and what is behind the wall.
 *
 * Throws rather than returning an empty result when the protected block cannot
 * be found: a guardrail that quietly finds nothing to check is worse than no
 * guardrail, because it reports success.
 */
export function readRouteRegistry(routesSource: string): RouteRegistry {
  const source: string = stripComments(routesSource);
  const layoutMarker: string = `layout("${PROTECTED_LAYOUT}"`;
  const layoutStart: number = source.indexOf(layoutMarker);
  if (layoutStart === -1) {
    throw new Error(
      `Could not find ${layoutMarker} in app/routes.ts. Update the guardrail tests if the protected layout was renamed — do not delete them.`,
    );
  }

  const openBracket: number = source.indexOf("[", layoutStart);
  if (openBracket === -1) {
    throw new Error("Malformed protected layout block — missing '['.");
  }

  let depth = 0;
  let closeBracket = -1;
  for (let index: number = openBracket; index < source.length; index += 1) {
    const character: string | undefined = source[index];
    if (character === "[") {
      depth += 1;
    } else if (character === "]") {
      depth -= 1;
      if (depth === 0) {
        closeBracket = index;
        break;
      }
    }
  }
  if (closeBracket === -1) {
    throw new Error("Malformed protected layout block — unbalanced brackets.");
  }

  return {
    protectedRoutes: parseRoutes(source.slice(openBracket + 1, closeBracket)),
    publicRoutes: parseRoutes(
      source.slice(0, layoutStart) + source.slice(closeBracket + 1),
    ),
  };
}
