import assert from "node:assert/strict";
import path from "node:path";
import { describe, it, mock } from "node:test";

import { ESLint } from "eslint";

import requireStandaloneReturnType from "./require-standalone-return-type.js";
import serverOnlyDbImports from "./server-only-db-imports.js";
import vercelBlobBoundary from "./vercel-blob-boundary.js";

function ruleContext(filename = "/repo/app/lib/example.ts") {
  return {
    filename,
    report: mock.fn(),
  };
}

function visitDbImport({
  filename,
  source,
  exportName = null,
  importKind = "value",
  referenceKind = "import",
}) {
  const context = ruleContext(filename);
  const visitor = serverOnlyDbImports.create(context);
  if (referenceKind === "import") {
    visitor.ImportDeclaration({ importKind, source: { value: source } });
  } else if (referenceKind === "dynamic") {
    visitor.ImportExpression({ source: { value: source } });
  } else if (referenceKind === "exportNamed") {
    visitor.ExportNamedDeclaration({
      declaration: null,
      exportKind: importKind,
      source: { value: source },
      specifiers: [],
    });
  } else {
    visitor.ExportAllDeclaration({
      exportKind: importKind,
      source: { value: source },
    });
  }
  if (exportName !== null) {
    visitor.ExportNamedDeclaration({
      declaration: { type: "FunctionDeclaration", id: { name: exportName } },
      specifiers: [],
    });
  }
  visitor["Program:exit"]();
  return context;
}

describe("require-standalone-return-type", () => {
  it("reports an untyped lowercase function declaration", () => {
    const context = ruleContext();
    const visitor = requireStandaloneReturnType.create(context);

    visitor.FunctionDeclaration({
      id: { name: "helper" },
      returnType: null,
      body: { type: "BlockStatement", body: [] },
    });

    assert.equal(context.report.mock.callCount(), 1);
  });

  it("allows typed functions and inferred PascalCase React components", () => {
    const context = ruleContext();
    const visitor = requireStandaloneReturnType.create(context);

    visitor.FunctionDeclaration({
      id: { name: "helper" },
      returnType: { type: "TSTypeAnnotation" },
      body: { type: "BlockStatement", body: [] },
    });
    visitor.FunctionDeclaration({
      id: { name: "Dashboard" },
      returnType: null,
      body: {
        type: "BlockStatement",
        body: [{ type: "ReturnStatement", argument: { type: "JSXElement" } }],
      },
    });

    assert.equal(context.report.mock.callCount(), 0);
  });

  it("reports PascalCase declarations that do not contain JSX", () => {
    const context = ruleContext();
    const visitor = requireStandaloneReturnType.create(context);

    visitor.FunctionDeclaration({
      id: { name: "ParseReport" },
      returnType: null,
      body: { type: "BlockStatement", body: [] },
    });

    assert.equal(context.report.mock.callCount(), 1);
  });
});

describe("server-only-db-imports", () => {
  it("reports alias and relative live database imports outside server owners", () => {
    for (const [filename, source] of [
      ["/repo/app/components/Widget.tsx", "~/lib/db"],
      ["/repo/app/components/Widget.tsx", "~/lib/db/index"],
      ["/repo/app/components/Widget.tsx", "~/lib/db/client"],
      ["/repo/app/components/Widget.tsx", "~/lib/db/client.server"],
      ["/repo/app/components/Widget.tsx", "../lib/db/client.server"],
      ["/repo/app/components/Widget.tsx", "../lib/db"],
      ["/repo/app/routes/dashboard.client.tsx", "~/lib/db"],
      ["/repo/app/routes/dashboard.server.client.tsx", "~/lib/db"],
      ["/repo/app/routes/dashboard.helpers.ts", "~/lib/db"],
      ["/repo/app/routes/dashboard/components/Table.tsx", "~/lib/db"],
    ]) {
      const context = visitDbImport({ filename, source });
      assert.equal(context.report.mock.callCount(), 1);
    }
  });

  it("allows live database imports from server files, route handlers, and db tests", () => {
    for (const [filename, exportName] of [
      ["/repo/app/lib/report.server.ts", null],
      ["/repo/app/lib/db/client.server.ts", null],
      ["/repo/app/lib/db/schema.db.test.ts", null],
      ["/repo/app/routes/dashboard/components/data.server.ts", null],
      ["/repo/app/routes/dashboard.tsx", "loader"],
    ]) {
      const context = visitDbImport({
        filename,
        source: "~/lib/db/client.server",
        exportName,
      });
      assert.equal(context.report.mock.callCount(), 0);
    }
  });

  it("still guards a plain unit test, which has no database to talk to", () => {
    const context = visitDbImport({
      filename: "/repo/app/lib/report.test.ts",
      source: "~/lib/db/client.server",
    });
    assert.equal(context.report.mock.callCount(), 1);
  });

  it("ignores database type and schema submodules", () => {
    const context = visitDbImport({
      filename: "/repo/app/components/Widget.types.ts",
      source: "~/lib/db/db.types",
    });
    assert.equal(context.report.mock.callCount(), 0);
  });

  it("allows type-only imports from the database index", () => {
    const context = visitDbImport({
      filename: "/repo/app/components/Widget.types.ts",
      source: "~/lib/db/index",
      importKind: "type",
    });
    assert.equal(context.report.mock.callCount(), 0);
  });

  it("reports re-exports and dynamic imports of the live client", () => {
    for (const [referenceKind, source] of [
      ["exportNamed", "~/lib/db"],
      ["exportAll", "~/lib/db/index"],
      ["dynamic", "~/lib/db/client"],
      ["dynamic", "../lib/db"],
    ]) {
      const context = visitDbImport({
        filename: "/repo/app/components/Widget.tsx",
        source,
        referenceKind,
      });
      assert.equal(context.report.mock.callCount(), 1);
    }
  });
});

describe("vercel-blob-boundary", () => {
  function visitBlobImport(filename, source, names) {
    const context = ruleContext(filename);
    const visitor = vercelBlobBoundary.create(context);
    visitor.ImportDeclaration({
      importKind: "value",
      source: { value: source },
      specifiers: names.map((name) => ({
        type: "ImportSpecifier",
        importKind: "value",
        imported: { name },
      })),
    });
    return context;
  }

  it("rejects the long-lived client-token helper pair", () => {
    const context = visitBlobImport(
      "/repo/app/lib/storage/example.client.ts",
      "@vercel/blob/client",
      ["upload", "handleUpload", "generateClientTokenFromReadWriteToken"],
    );

    assert.equal(context.report.mock.callCount(), 3);
    for (const call of context.report.mock.calls) {
      assert.equal(call.arguments[0].messageId, "legacyClientToken");
    }
  });

  it("allows only the two owned presigned modules", () => {
    const handler = visitBlobImport(
      "/repo/app/routes/api.storage.uploads.handle.server.ts",
      "@vercel/blob/client",
      ["handleUploadPresigned"],
    );
    const client = visitBlobImport(
      "/repo/app/lib/storage/upload.client.ts",
      "@vercel/blob/client",
      ["uploadPresigned"],
    );

    assert.equal(handler.report.mock.callCount(), 0);
    assert.equal(client.report.mock.callCount(), 0);
  });

  it("keeps server operations inside the explicit OIDC gateway", () => {
    const outside = visitBlobImport(
      "/repo/app/routes/example.ts",
      "@vercel/blob",
      ["put"],
    );
    const owner = visitBlobImport(
      "/repo/app/lib/storage/blob.server.ts",
      "@vercel/blob",
      ["put"],
    );

    assert.equal(outside.report.mock.callCount(), 1);
    assert.equal(owner.report.mock.callCount(), 0);
  });
});

describe("flat ESLint configuration", () => {
  it("registers the project rules for parsed TypeScript application files", async () => {
    const eslint = new ESLint({
      overrideConfigFile: path.resolve("eslint.config.mjs"),
    });
    const [result] = await eslint.lintText(
      'import { db } from "~/lib/db/index";\nfunction helper() { return db; }\n',
      { filePath: path.resolve("app/components/Fixture.ts") },
    );
    const ruleIds = result.messages.map((message) => message.ruleId);

    assert.ok(ruleIds.includes("local/require-standalone-return-type"));
    assert.ok(ruleIds.includes("local/server-only-db-imports"));
    assert.ok(
      !ruleIds.includes("local/vercel-blob-boundary"),
      "unrelated source must not trigger the Blob boundary",
    );
  });

  it("enforces the Vercel Blob boundary through flat config", async () => {
    const eslint = new ESLint({
      overrideConfigFile: path.resolve("eslint.config.mjs"),
    });
    const [result] = await eslint.lintText(
      'import { upload } from "@vercel/blob/client";\nvoid upload;\n',
      { filePath: path.resolve("app/components/Fixture.ts") },
    );

    assert.ok(
      result.messages.some(
        (message) => message.ruleId === "local/vercel-blob-boundary",
      ),
    );
  });

  it("rejects live-client re-exports and dynamic imports through flat config", async () => {
    const eslint = new ESLint({
      overrideConfigFile: path.resolve("eslint.config.mjs"),
    });
    for (const source of [
      'export { db } from "~/lib/db";\n',
      'export * from "~/lib/db/index";\n',
      'import { db } from "~/lib/db/../db";\nvoid db;\n',
      'import { db } from "~/lib/db/";\nvoid db;\n',
      'const dbPromise = import("~/lib/db/client");\nvoid dbPromise;\n',
      "const dbPromise = import(`~/lib/db`);\nvoid dbPromise;\n",
      'const dbPromise = import(`~/lib/${"db"}`);\nvoid dbPromise;\n',
      'const dbPromise = import("../lib/db");\nvoid dbPromise;\n',
    ]) {
      const [result] = await eslint.lintText(source, {
        filePath: path.resolve("app/components/Fixture.ts"),
      });
      assert.ok(
        result.messages.some(
          (message) => message.ruleId === "local/server-only-db-imports",
        ),
      );
    }
  });

  it("allows specifier-level type imports and variable route handlers", async () => {
    const eslint = new ESLint({
      overrideConfigFile: path.resolve("eslint.config.mjs"),
    });
    const [typeOnlyResult] = await eslint.lintText(
      'import { type Database } from "~/lib/db";\nlet value: Database | null = null;\nvoid value;\n',
      { filePath: path.resolve("app/components/Fixture.ts") },
    );
    assert.ok(
      typeOnlyResult.messages.every(
        (message) => message.ruleId !== "local/server-only-db-imports",
      ),
    );

    const [routeResult] = await eslint.lintText(
      'import { db } from "~/lib/db";\nexport const loader = () => db;\n',
      { filePath: path.resolve("app/routes/fixture.ts") },
    );
    assert.ok(
      routeResult.messages.every(
        (message) => message.ruleId !== "local/server-only-db-imports",
      ),
    );
  });

  it("rejects mixed type and value imports from the live client", async () => {
    const eslint = new ESLint({
      overrideConfigFile: path.resolve("eslint.config.mjs"),
    });
    const [result] = await eslint.lintText(
      'import { db, type Database } from "~/lib/db";\nconst value: Database = db;\nvoid value;\n',
      { filePath: path.resolve("app/components/Fixture.ts") },
    );
    assert.ok(
      result.messages.some(
        (message) => message.ruleId === "local/server-only-db-imports",
      ),
    );
  });

  it("does not treat type-only loader exports as route handlers", async () => {
    const eslint = new ESLint({
      overrideConfigFile: path.resolve("eslint.config.mjs"),
    });
    for (const source of [
      'import { db } from "~/lib/db";\nexport type loader = typeof db;\n',
      'import { db } from "~/lib/db";\ntype Handler = typeof db;\nexport type { Handler as loader };\n',
    ]) {
      const [result] = await eslint.lintText(source, {
        filePath: path.resolve("app/routes/fixture.ts"),
      });
      assert.ok(
        result.messages.some(
          (message) => message.ruleId === "local/server-only-db-imports",
        ),
      );
    }
  });

  it("does not let .server override an explicit .client filename", async () => {
    const eslint = new ESLint({
      overrideConfigFile: path.resolve("eslint.config.mjs"),
    });
    const [result] = await eslint.lintText(
      'import { db } from "~/lib/db";\nvoid db;\n',
      { filePath: path.resolve("app/components/fixture.server.client.ts") },
    );
    assert.ok(
      result.messages.some(
        (message) => message.ruleId === "local/server-only-db-imports",
      ),
    );
  });
});
