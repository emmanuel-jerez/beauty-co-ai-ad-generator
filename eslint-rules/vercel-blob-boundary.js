import path from "node:path";

const SERVER_PACKAGE = "@vercel/blob";
const CLIENT_PACKAGE = "@vercel/blob/client";

const SERVER_OWNER = "/app/lib/storage/blob.server";
const PRESIGNED_HANDLER_OWNER = "/app/routes/api.storage.uploads.handle.server";
const PRESIGNED_CLIENT_OWNER = "/app/lib/storage/upload.client";

function normalizedFilename(filename) {
  return filename
    .split(path.sep)
    .join("/")
    .replace(/\.[cm]?[jt]sx?$/u, "");
}

function importedName(specifier) {
  return specifier.imported?.name ?? null;
}

function isTypeOnly(declaration, specifier) {
  return declaration.importKind === "type" || specifier.importKind === "type";
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep Vercel Blob behind the OIDC-only server boundary and presigned browser pair",
      recommended: true,
    },
    schema: [],
    messages: {
      serverBoundary:
        "Import runtime @vercel/blob operations only in app/lib/storage/blob.server.ts, which passes request-scoped OIDC credentials explicitly.",
      legacyClientToken:
        "The client-token Blob helpers require a long-lived read-write token. Use handleUploadPresigned/uploadPresigned through the storage boundary instead.",
      presignedOwner:
        "Import this presigned Blob helper only from its owned storage boundary module.",
      dynamicImport:
        "Do not dynamically import Vercel Blob SDK modules; use the owned storage boundary so token-based fallbacks cannot bypass review.",
    },
  },
  create(context) {
    const filename = normalizedFilename(context.filename);

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (source === SERVER_PACKAGE) {
          if (filename.endsWith(SERVER_OWNER)) return;
          for (const specifier of node.specifiers) {
            if (!isTypeOnly(node, specifier)) {
              context.report({ node: specifier, messageId: "serverBoundary" });
            }
          }
          return;
        }
        if (source !== CLIENT_PACKAGE) return;

        for (const specifier of node.specifiers) {
          if (isTypeOnly(node, specifier)) continue;
          const name = importedName(specifier);
          if (
            name === "handleUploadPresigned" &&
            filename.endsWith(PRESIGNED_HANDLER_OWNER)
          ) {
            continue;
          }
          if (
            name === "uploadPresigned" &&
            filename.endsWith(PRESIGNED_CLIENT_OWNER)
          ) {
            continue;
          }
          context.report({
            node: specifier,
            messageId:
              name === "upload" ||
              name === "handleUpload" ||
              name === "generateClientTokenFromReadWriteToken" ||
              name === "put" ||
              name === "createMultipartUpload" ||
              name === "createMultipartUploader" ||
              name === "uploadPart" ||
              name === "completeMultipartUpload"
                ? "legacyClientToken"
                : "presignedOwner",
          });
        }
      },
      ImportExpression(node) {
        if (
          node.source.value === SERVER_PACKAGE ||
          node.source.value === CLIENT_PACKAGE
        ) {
          context.report({ node, messageId: "dynamicImport" });
        }
      },
      ExportNamedDeclaration(node) {
        if (
          node.exportKind !== "type" &&
          (node.source?.value === SERVER_PACKAGE ||
            node.source?.value === CLIENT_PACKAGE)
        ) {
          context.report({ node, messageId: "dynamicImport" });
        }
      },
      ExportAllDeclaration(node) {
        if (
          node.exportKind !== "type" &&
          (node.source.value === SERVER_PACKAGE ||
            node.source.value === CLIENT_PACKAGE)
        ) {
          context.report({ node, messageId: "dynamicImport" });
        }
      },
    };
  },
};
