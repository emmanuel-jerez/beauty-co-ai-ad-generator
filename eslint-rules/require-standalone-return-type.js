/**
 * Require explicit return types on named standalone functions while allowing
 * PascalCase React components to use contextual inference.
 */

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require explicit return types on standalone function declarations",
      recommended: true,
    },
    schema: [],
    messages: {
      missingReturnType:
        'Standalone function "{{functionName}}" requires an explicit return type.',
    },
  },
  create(context) {
    function containsJsx(node) {
      if (!node || typeof node !== "object") return false;
      if (node.type === "JSXElement" || node.type === "JSXFragment") {
        return true;
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === "parent") continue;
        if (Array.isArray(value)) {
          if (value.some((child) => child && containsJsx(child))) return true;
        } else if (value && typeof value === "object" && containsJsx(value)) {
          return true;
        }
      }
      return false;
    }

    return {
      FunctionDeclaration(node) {
        const functionName = node.id?.name;
        if (!functionName || node.returnType) return;
        if (/^[A-Z]/u.test(functionName) && containsJsx(node.body)) return;

        context.report({
          node: node.id,
          messageId: "missingReturnType",
          data: { functionName },
        });
      },
    };
  },
};
