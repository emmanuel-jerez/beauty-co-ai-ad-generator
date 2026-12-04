import { access, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { request as playwrightRequest } from "@playwright/test";
import { describe, expect, it } from "vitest";

import {
  bootstrapVercelBypass,
  prepareVercelBypassStorageState,
  removeVercelBypassStorageState,
  vercelBypassStorageStatePath,
} from "./vercel-bypass";

interface TestServer {
  server: Server;
  origin: string;
}

interface RecordedRequest {
  path: string;
  bypassHeader: string | undefined;
  cookieHeader: string | undefined;
}

type TestRequestListener = (
  request: IncomingMessage,
  response: ServerResponse<IncomingMessage>,
) => void;

function firstHeader(value: IncomingHttpHeaders[string]): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function startServer(listener: TestRequestListener): Promise<TestServer> {
  const server = createServer(listener);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Test server did not bind to a TCP port.");
  }
  return {
    server,
    origin: `http://127.0.0.1:${address.port}`,
  };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });
}

describe("Vercel bypass bootstrap", () => {
  it("never follows the raw secret to a second origin", async () => {
    const escapedRequests: RecordedRequest[] = [];
    const escaped = await startServer((request, response) => {
      escapedRequests.push({
        path: request.url ?? "",
        bypassHeader: firstHeader(
          request.headers["x-vercel-protection-bypass"],
        ),
        cookieHeader: firstHeader(request.headers.cookie),
      });
      response.writeHead(204).end();
    });

    const previewRequests: RecordedRequest[] = [];
    const preview = await startServer((request, response) => {
      previewRequests.push({
        path: request.url ?? "",
        bypassHeader: firstHeader(
          request.headers["x-vercel-protection-bypass"],
        ),
        cookieHeader: firstHeader(request.headers.cookie),
      });

      if (previewRequests.length === 1) {
        response
          .writeHead(302, {
            location: `${escaped.origin}/must-not-be-followed`,
            "set-cookie":
              "derived-preview-credential=allowed; Path=/; HttpOnly; SameSite=Lax",
          })
          .end();
        return;
      }

      response
        .writeHead(200, { "x-frame-options": "DENY" })
        .end("User-agent: *\nDisallow: /\n");
    });

    const request = await playwrightRequest.newContext();
    try {
      await bootstrapVercelBypass({
        request,
        baseURL: `${preview.origin}/ignored/path?ignored=yes`,
        bypassSecret: "fake-raw-bypass-secret",
      });

      expect(previewRequests).toEqual([
        {
          path: "/",
          bypassHeader: "fake-raw-bypass-secret",
          cookieHeader: undefined,
        },
        {
          path: "/robots.txt",
          bypassHeader: undefined,
          cookieHeader: "derived-preview-credential=allowed",
        },
      ]);
      expect(escapedRequests).toEqual([]);
    } finally {
      await request.dispose();
      await Promise.all([
        closeServer(preview.server),
        closeServer(escaped.server),
      ]);
    }
  });

  it("writes private empty state when deployment protection is disabled", async () => {
    const temporaryDirectory = await mkdtemp(
      path.join(tmpdir(), "beauty-co-vercel-bypass-"),
    );
    const statePath = path.join(temporaryDirectory, "private", "state.json");
    const request = await playwrightRequest.newContext();
    let stateReader:
      Awaited<ReturnType<typeof playwrightRequest.newContext>> | undefined;

    try {
      await prepareVercelBypassStorageState({
        request,
        baseURL: "https://unprotected.example.test/path",
        bypassSecret: undefined,
        statePath,
      });

      expect((await stat(path.dirname(statePath))).mode & 0o777).toBe(0o700);
      expect((await stat(statePath)).mode & 0o777).toBe(0o600);

      stateReader = await playwrightRequest.newContext({
        storageState: statePath,
      });
      expect(await stateReader.storageState()).toEqual({
        cookies: [],
        origins: [],
      });

      await removeVercelBypassStorageState(statePath);
      await expect(access(statePath)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await stateReader?.dispose();
      await request.dispose();
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it("uses a deterministic ignored path outside every artifact directory", async () => {
    const first = vercelBypassStorageStatePath(
      "https://preview.example.test/one",
    );
    const sameOrigin = vercelBypassStorageStatePath(
      "https://preview.example.test/two",
    );
    const otherOrigin = vercelBypassStorageStatePath(
      "https://other.example.test/",
    );

    expect(first).toBe(sameOrigin);
    expect(otherOrigin).not.toBe(first);
    expect(first).toContain(`${path.sep}playwright${path.sep}.auth${path.sep}`);
    expect(first).not.toContain(`${path.sep}test-results${path.sep}`);
    expect(first).not.toContain(`${path.sep}playwright-report${path.sep}`);

    const gitignore = await readFile(
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "..",
        ".gitignore",
      ),
      "utf8",
    );
    expect(gitignore.split("\n")).toContain("/playwright/.auth/");
  });
});
