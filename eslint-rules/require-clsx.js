/**
 * ESLint rule to enforce clsx() usage for dynamic className values
 *
 * Requires:
 * - clsx() for conditional classes, template literals, string concatenation
 * - Allows static string literals: className="flex gap-2"
 * - Prohibits template literals: className={`flex ${isActive ? 'active' : ''}`}
 * - Prohibits string concatenation: className={'flex' + (isActive ? ' active' : '')}
 * - Prohibits clsx() with only static strings: className={clsx('class1', 'class2')} should be className="class1 class2"
 */

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require clsx() for dynamic className values, allow static strings",
      recommended: true,
    },
    fixable: "code",
    schema: [],
    messages: {
      templateLiteral:
        "Template literals are not allowed in className. Use clsx() instead.",
      stringConcatenation:
        "String concatenation is not allowed in className. Use clsx() instead.",
      conditionalExpression:
        'Conditional expressions in className should use clsx(). Use clsx("class1", { "class2": condition }) instead.',
      dynamicValue:
        "Dynamic className values should use clsx() for better type safety and consistency.",
      clsxOnlyStrings:
        "clsx() with only static string arguments should be replaced with a single string literal.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    let clsxImported = false;

    return {
      ImportDeclaration(node) {
        if (node.source.value === "clsx") {
          clsxImported = true;
        }
      },

      JSXAttribute(node) {
        if (node.name.name !== "className") {
          return;
        }

        const value = node.value;
        if (!value || value.type !== "JSXExpressionContainer") {
          // Static string literal - allowed
          return;
        }

        const expression = value.expression;

        // Check if it's already using clsx
        if (
          expression.type === "CallExpression" &&
          expression.callee.type === "Identifier" &&
          expression.callee.name === "clsx"
        ) {
          // Check if clsx() is called with only static string arguments
          const args = expression.arguments;
          if (args.length > 0) {
            // Check if all arguments are string literals (no objects, no variables)
            const allStrings = args.every((arg) => {
              if (!arg) {
                return false;
              }
              // Check if it's a string literal (Literal node with string value)
              return arg.type === "Literal" && typeof arg.value === "string";
            });

            if (allStrings && args.length > 1) {
              // clsx() with multiple static strings - should be a single string
              context.report({
                node: expression,
                messageId: "clsxOnlyStrings",
                fix(fixer) {
                  // Extract string values and concatenate them
                  const stringValues = args
                    .map((arg) => {
                      if (!arg || arg.type !== "Literal") {
                        return "";
                      }
                      if (typeof arg.value === "string") {
                        return arg.value;
                      }
                      // Fallback: get text and remove quotes
                      const text = sourceCode.getText(arg);
                      if (
                        (text.startsWith('"') && text.endsWith('"')) ||
                        (text.startsWith("'") && text.endsWith("'"))
                      ) {
                        return text.slice(1, -1);
                      }
                      return "";
                    })
                    .filter((val) => val.length > 0);

                  const concatenated = stringValues.join(" ");
                  return fixer.replaceText(expression, `"${concatenated}"`);
                },
              });
              return;
            }
          }
          // clsx() with conditionals, variables, or single string - allowed
          return;
        }

        // Check for template literal (backticks)
        if (expression.type === "TemplateLiteral") {
          context.report({
            node: expression,
            messageId: "templateLiteral",
            fix(fixer) {
              if (!clsxImported) {
                // Add clsx import
                const program = sourceCode.ast;
                const firstNode = program.body[0];
                const importText = "import clsx from 'clsx';\n";

                return [
                  fixer.insertTextBefore(firstNode, importText),
                  fixer.replaceText(
                    expression,
                    `clsx(\`${sourceCode.getText(expression).slice(1, -1)}\`)`,
                  ),
                ];
              }
              return fixer.replaceText(
                expression,
                `clsx(\`${sourceCode.getText(expression).slice(1, -1)}\`)`,
              );
            },
          });
          return;
        }

        // Check for string concatenation (+ operator)
        if (
          expression.type === "BinaryExpression" &&
          expression.operator === "+"
        ) {
          context.report({
            node: expression,
            messageId: "stringConcatenation",
            fix(fixer) {
              if (!clsxImported) {
                const program = sourceCode.ast;
                const firstNode = program.body[0];
                const importText = "import clsx from 'clsx';\n";

                // Convert concatenation to clsx - this is complex, so we'll just suggest
                return fixer.insertTextBefore(firstNode, importText);
              }
              return null; // Can't auto-fix complex concatenation reliably
            },
          });
          return;
        }

        // Check for conditional expression (? :)
        if (expression.type === "ConditionalExpression") {
          context.report({
            node: expression,
            messageId: "conditionalExpression",
            fix(fixer) {
              if (!clsxImported) {
                const program = sourceCode.ast;
                const firstNode = program.body[0];
                const importText = "import clsx from 'clsx';\n";

                // Convert conditional to clsx object syntax
                const test = sourceCode.getText(expression.test);
                const consequent = sourceCode.getText(expression.consequent);
                const alternate = sourceCode.getText(expression.alternate);

                // Try to convert simple conditionals
                let clsxCall;
                if (consequent.startsWith('"') && alternate.startsWith('"')) {
                  // Both are strings
                  clsxCall = `clsx({ ${consequent}: ${test}, ${alternate}: !(${test}) })`;
                } else {
                  // More complex - use array syntax
                  clsxCall = `clsx(${consequent}, { ${alternate}: !(${test}) })`;
                }

                return [
                  fixer.insertTextBefore(firstNode, importText),
                  fixer.replaceText(expression, clsxCall),
                ];
              }

              // Convert conditional to clsx
              const test = sourceCode.getText(expression.test);
              const consequent = sourceCode.getText(expression.consequent);
              const alternate = sourceCode.getText(expression.alternate);

              let clsxCall;
              if (consequent.startsWith('"') && alternate.startsWith('"')) {
                clsxCall = `clsx({ ${consequent}: ${test}, ${alternate}: !(${test}) })`;
              } else {
                clsxCall = `clsx(${consequent}, { ${alternate}: !(${test}) })`;
              }

              return fixer.replaceText(expression, clsxCall);
            },
          });
          return;
        }

        // Check for variable/property access (dynamic values)
        // Allow simple identifier access (might be a prop or variable)
        // But flag complex expressions
        if (
          expression.type === "MemberExpression" ||
          (expression.type === "Identifier" && expression.name !== "clsx")
        ) {
          // This is a dynamic value - check if it's being used in a way that suggests
          // it should use clsx (e.g., combined with other values)
          // For now, we'll allow simple variable access but could enhance this
          return;
        }

        // Check for array expressions (might need clsx)
        if (
          expression.type === "ArrayExpression" &&
          expression.elements.length > 0
        ) {
          // Arrays should use clsx for better handling
          context.report({
            node: expression,
            messageId: "dynamicValue",
            fix(fixer) {
              if (!clsxImported) {
                const program = sourceCode.ast;
                const firstNode = program.body[0];
                const importText = "import clsx from 'clsx';\n";

                return [
                  fixer.insertTextBefore(firstNode, importText),
                  fixer.replaceText(
                    expression,
                    `clsx(${sourceCode.getText(expression)})`,
                  ),
                ];
              }
              return fixer.replaceText(
                expression,
                `clsx(${sourceCode.getText(expression)})`,
              );
            },
          });
        }
      },
    };
  },
};
