/**
 * ESLint rule to enforce React hooks must use React. prefix
 *
 * Requires:
 * - Default React import: import React from 'react';
 * - Hooks must use React. prefix: React.useState(), React.useEffect(), etc.
 * - Prohibits destructured hook imports: import { useState } from 'react';
 */

const REACT_HOOKS = new Set([
  "useState",
  "useEffect",
  "useCallback",
  "useMemo",
  "useRef",
  "useContext",
  "useReducer",
  "useImperativeHandle",
  "useLayoutEffect",
  "useDebugValue",
  "useId",
  "useTransition",
  "useDeferredValue",
  "useSyncExternalStore",
  "useInsertionEffect",
]);

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require React hooks to use React. prefix instead of destructured imports",
      recommended: true,
    },
    fixable: "code",
    schema: [],
    messages: {
      namedImport:
        'React hooks must be imported via default React import, not as named imports. Use: import React from "react";',
      missingPrefix:
        "React hooks must use React. prefix (e.g., React.useState instead of useState)",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    let reactImportNode = null;
    let reactAlias = null;
    const hookImports = new Set();

    return {
      ImportDeclaration(node) {
        // Check if this is an import from 'react'
        if (node.source.value === "react") {
          // Check if it's a type-only import (allowed)
          if (node.importKind === "type") {
            return;
          }

          // Check for default import
          const defaultSpecifier = node.specifiers.find(
            (spec) => spec.type === "ImportDefaultSpecifier",
          );

          if (defaultSpecifier) {
            reactImportNode = node;
            reactAlias = defaultSpecifier.local.name;
          }

          // Check for named hook imports (violations)
          node.specifiers.forEach((spec) => {
            if (
              spec.type === "ImportSpecifier" &&
              REACT_HOOKS.has(spec.imported.name)
            ) {
              hookImports.add(spec.imported.name);
              context.report({
                node: spec,
                messageId: "namedImport",
                fix(fixer) {
                  // Remove the hook from named imports
                  const newSpecifiers = node.specifiers.filter(
                    (s) => s !== spec,
                  );

                  if (newSpecifiers.length === 0) {
                    // If no specifiers left and no default import, remove entire import
                    if (!defaultSpecifier) {
                      return fixer.remove(node);
                    }
                    return null;
                  }

                  // If there's a default import, just remove this specifier
                  if (defaultSpecifier) {
                    const beforeSpec = sourceCode.getTokenBefore(spec);
                    const afterSpec = sourceCode.getTokenAfter(spec);

                    let fix = fixer.remove(spec);

                    // Clean up commas
                    if (beforeSpec && beforeSpec.value === ",") {
                      fix = [fix, fixer.remove(beforeSpec)];
                    } else if (afterSpec && afterSpec.value === ",") {
                      fix = [fix, fixer.remove(afterSpec)];
                    }

                    return fix;
                  }

                  // Update import statement
                  const importText = `import { ${newSpecifiers.map((s) => sourceCode.getText(s)).join(", ")} } from 'react';`;
                  return fixer.replaceText(node, importText);
                },
              });
            }
          });
        }
      },

      CallExpression(node) {
        // Check if this is a hook call
        if (
          node.callee.type === "Identifier" &&
          REACT_HOOKS.has(node.callee.name)
        ) {
          // Identifier callee means it's not prefixed (e.g., useState() not React.useState())
          // Check if React is imported
          if (!reactImportNode) {
            // React not imported - suggest adding import
            context.report({
              node: node.callee,
              messageId: "missingPrefix",
              fix(fixer) {
                // Add React import at the top
                const program = sourceCode.ast;
                const firstNode = program.body[0];
                const importText = "import React from 'react';\n";

                return [
                  fixer.insertTextBefore(firstNode, importText),
                  fixer.replaceText(node.callee, `React.${node.callee.name}`),
                ];
              },
            });
          } else {
            // React is imported, just add prefix
            context.report({
              node: node.callee,
              messageId: "missingPrefix",
              fix(fixer) {
                return fixer.replaceText(
                  node.callee,
                  `${reactAlias}.${node.callee.name}`,
                );
              },
            });
          }
        } else if (node.callee.type === "MemberExpression") {
          // Check if it's React.useState pattern - if so, it's correct, do nothing
          // But if it's something like SomeOther.useState, we might want to flag it
          // For now, we only check Identifier callees (unprefixed hooks)
        }
      },
    };
  },
};
