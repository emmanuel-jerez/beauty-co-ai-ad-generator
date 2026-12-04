/**
 * ESLint rule to enforce React types must use React. prefix
 *
 * Requires:
 * - All React types must use React. prefix (e.g., React.MouseEvent, React.ReactElement)
 * - NO EXCEPTIONS: Applies to all React types everywhere, including function parameters and type-only imports
 *
 * React types that must be prefixed:
 * - MouseEvent, KeyboardEvent, ChangeEvent, SubmitEvent, etc. → React.MouseEvent, etc.
 * - ReactElement, JSX.Element → React.ReactElement
 * - Dispatch, SetStateAction → React.Dispatch, React.SetStateAction
 * - RefObject, MutableRefObject → React.RefObject, React.MutableRefObject
 * - SyntheticEvent → React.SyntheticEvent
 */

const REACT_TYPES = new Set([
  "MouseEvent",
  "KeyboardEvent",
  "ChangeEvent",
  "InputEvent",
  "SubmitEvent",
  "ChangeEventHandler",
  "InputEventHandler",
  "SubmitEventHandler",
  "FocusEvent",
  "ClipboardEvent",
  "CompositionEvent",
  "DragEvent",
  "TouchEvent",
  "WheelEvent",
  "AnimationEvent",
  "TransitionEvent",
  "ReactElement",
  "ReactNode",
  "ReactChild",
  "ReactFragment",
  "ReactPortal",
  "Dispatch",
  "SetStateAction",
  "RefObject",
  "MutableRefObject",
  "SyntheticEvent",
  "Component",
  "ComponentType",
  "FC",
  "FunctionComponent",
  "ComponentClass",
  "PureComponent",
  "MemoExoticComponent",
  "LazyExoticComponent",
  "JSX",
]);

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Require React types to use React. prefix",
      recommended: true,
    },
    fixable: "code",
    schema: [],
    messages: {
      missingPrefix:
        'React type "{{typeName}}" must use React. prefix. Use React.{{typeName}} instead.',
      namedImport:
        'React types must not be imported as named imports. Use React.{{typeName}} directly instead of importing {{typeName}} from "react".',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    let reactImportNode = null;
    let reactAlias = null;

    // Helper function to find all uses of a variable in the AST
    function findVariableUses(node, varName, uses = []) {
      if (!node) return uses;

      // Check if this node references the variable
      if (
        node.type === "Identifier" &&
        node.name === varName &&
        node.parent &&
        (node.parent.type === "CallExpression" ||
          node.parent.type === "MemberExpression" ||
          node.parent.type === "VariableDeclarator")
      ) {
        uses.push(node);
      }

      // Recursively search children
      for (const key in node) {
        if (key === "parent" || key === "range" || key === "loc") continue;
        const child = node[key];
        if (Array.isArray(child)) {
          child.forEach((c) => findVariableUses(c, varName, uses));
        } else if (child && typeof child === "object") {
          findVariableUses(child, varName, uses);
        }
      }

      return uses;
    }

    return {
      ImportDeclaration(node) {
        // Check if this is an import from 'react'
        if (node.source.value === "react") {
          // Check for default import
          const defaultSpecifier = node.specifiers.find(
            (spec) => spec.type === "ImportDefaultSpecifier",
          );

          if (defaultSpecifier) {
            reactImportNode = node;
            reactAlias = defaultSpecifier.local.name;
          }

          // Check for named React type imports (violations)
          node.specifiers.forEach((spec) => {
            if (
              spec.type === "ImportSpecifier" &&
              (spec.importKind === "type" || spec.importKind === null) &&
              REACT_TYPES.has(spec.imported.name)
            ) {
              context.report({
                node: spec,
                messageId: "namedImport",
                data: {
                  typeName: spec.imported.name,
                },
                fix(fixer) {
                  // Remove the type from named imports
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

      TSTypeReference(node) {
        // Check if this is a React type without React. prefix
        if (
          node.typeName.type === "Identifier" &&
          REACT_TYPES.has(node.typeName.name)
        ) {
          // Check if it's already prefixed (e.g., React.MouseEvent)
          const parent = node.parent;
          if (
            parent &&
            parent.type === "TSQualifiedName" &&
            parent.left.type === "Identifier" &&
            (parent.left.name === "React" ||
              (reactAlias && parent.left.name === reactAlias))
          ) {
            // Already prefixed correctly, skip
            return;
          }

          // Check if it's prefixed with globalThis (DOM event type, not React)
          if (
            parent &&
            parent.type === "TSQualifiedName" &&
            parent.left.type === "Identifier" &&
            parent.left.name === "globalThis"
          ) {
            // This is a DOM event type with globalThis prefix, skip
            return;
          }

          // Check if this is a DOM event type (used with addEventListener, etc.)
          // DOM event types like KeyboardEvent, MouseEvent can be used without React prefix
          // when they're used in DOM event listeners
          const isDOMEventType = [
            "KeyboardEvent",
            "MouseEvent",
            "Event",
            "FocusEvent",
            "WheelEvent",
          ].includes(node.typeName.name);

          if (isDOMEventType) {
            // Check if this type is used in a function parameter that's likely a DOM event handler
            // Look for patterns like: function handler(e: KeyboardEvent) used with addEventListener
            let currentNode = node.parent;
            let isDOMEventHandler = false;

            // Walk up the AST to find if this is in a function parameter
            while (currentNode) {
              // Check if we're in a function parameter
              if (
                currentNode.type === "ArrowFunctionExpression" ||
                currentNode.type === "FunctionExpression"
              ) {
                // Check if this function is assigned to a variable that's used with addEventListener
                const functionParent = currentNode.parent;
                if (
                  functionParent &&
                  functionParent.type === "VariableDeclarator"
                ) {
                  const varName = functionParent.id.name;
                  // Search for uses of this variable with addEventListener
                  const program = sourceCode.ast;
                  const functionUses = findVariableUses(program, varName);
                  isDOMEventHandler = functionUses.some((use) => {
                    // Check if the use is in an addEventListener or removeEventListener call
                    let parent = use.parent;
                    while (parent) {
                      if (parent.type === "CallExpression" && parent.callee) {
                        const calleeText = sourceCode.getText(parent.callee);
                        if (
                          calleeText.includes("addEventListener") ||
                          calleeText.includes("removeEventListener")
                        ) {
                          return true;
                        }
                      }
                      parent = parent.parent;
                    }
                    return false;
                  });
                }
                break;
              }
              currentNode = currentNode.parent;
            }

            // If it's a DOM event handler, allow DOM KeyboardEvent without React prefix
            if (isDOMEventHandler) {
              return;
            }
          }

          // Check if React is imported
          if (!reactImportNode) {
            // React not imported - suggest adding import and prefix
            context.report({
              node: node.typeName,
              messageId: "missingPrefix",
              data: {
                typeName: node.typeName.name,
              },
              fix(fixer) {
                // Add React import at the top
                const program = sourceCode.ast;
                const firstNode = program.body[0];
                const importText = "import React from 'react';\n";

                return [
                  fixer.insertTextBefore(firstNode, importText),
                  fixer.replaceText(
                    node.typeName,
                    `React.${node.typeName.name}`,
                  ),
                ];
              },
            });
          } else {
            // React is imported, just add prefix
            context.report({
              node: node.typeName,
              messageId: "missingPrefix",
              data: {
                typeName: node.typeName.name,
              },
              fix(fixer) {
                return fixer.replaceText(
                  node.typeName,
                  `${reactAlias}.${node.typeName.name}`,
                );
              },
            });
          }
        }
      },

      TSQualifiedName(node) {
        // Check for JSX.Element pattern (should be React.ReactElement)
        if (
          node.left.type === "Identifier" &&
          node.left.name === "JSX" &&
          node.right.type === "Identifier" &&
          node.right.name === "Element"
        ) {
          if (!reactImportNode) {
            context.report({
              node: node,
              messageId: "missingPrefix",
              data: {
                typeName: "ReactElement",
              },
              fix(fixer) {
                const program = sourceCode.ast;
                const firstNode = program.body[0];
                const importText = "import React from 'react';\n";

                return [
                  fixer.insertTextBefore(firstNode, importText),
                  fixer.replaceText(
                    node,
                    `${reactAlias || "React"}.ReactElement`,
                  ),
                ];
              },
            });
          } else {
            context.report({
              node: node,
              messageId: "missingPrefix",
              data: {
                typeName: "ReactElement",
              },
              fix(fixer) {
                return fixer.replaceText(node, `${reactAlias}.ReactElement`);
              },
            });
          }
        }
      },
    };
  },
};
