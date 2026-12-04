import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readlinkSync } from "node:fs";
import net from "node:net";
import process from "node:process";

// Runs as the first half of playwright.config.ts's webServer.command, so it
// executes only after Playwright has already decided to start its own dev
// server. Outside CI Playwright reuses a healthy existing server (its
// readiness probe is GET /robots.txt), which means any process still holding
// the port here is a squatter the runner could not reuse — typically a dev
// server leaked from a removed worktree. Without this check that situation
// surfaces as an opaque "Port is already in use" / webServer timeout; with it
// the run fails immediately and names the holding process.
//
// It also checks the environment the suite is about to depend on. With the
// Clerk keys absent the SDK refuses every request — the /robots.txt readiness
// probe included — so a keyless run otherwise dies on a 120-second webServer
// timeout that never mentions Clerk; and the authenticated smoke needs
// DATABASE_URL, because reaching a protected page writes a `users` row on
// first arrival. Naming the missing variable here turns both into an
// immediate, actionable failure. This preflight belongs to the self-hosted
// mode only: with E2E_BASE_URL set, playwright.config.ts starts no webServer
// and the deployment carries its own environment.

const REQUIRED_ENV = [
  ["CLERK_PUBLISHABLE_KEY", "the dev server serves nothing without it"],
  [
    "CLERK_SECRET_KEY",
    "session verification, and the Clerk testing token the smoke signs in with",
  ],
  ["DATABASE_URL", "the authenticated smoke writes a users row on first visit"],
];

function findMissingEnv(env) {
  return REQUIRED_ENV.filter(([name]) => {
    const value = env[name];
    return value === undefined || value.trim() === "";
  });
}

function parsePort(argument) {
  const port = Number.parseInt(argument ?? "", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("usage: node scripts/e2e-port-preflight.mjs <port>");
  }
  return port;
}

function probePort(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", (error) => {
      const code =
        error instanceof Error && "code" in error ? error.code : undefined;
      resolve(code === "EADDRINUSE" ? "in-use" : "unknown");
    });
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
      server.close(() => resolve("free"));
    });
  });
}

function describeHolder(port) {
  let output;
  try {
    output = execFileSync("ss", ["-H", "-ltnp", `sport = :${port}`], {
      encoding: "utf8",
    });
  } catch {
    return undefined;
  }
  const pidMatch = /pid=(\d+)/.exec(output);
  if (pidMatch === null) {
    const raw = output.trim();
    return raw === "" ? undefined : { raw };
  }
  const pid = Number.parseInt(pidMatch[1], 10);
  let command;
  try {
    command = readFileSync(`/proc/${pid}/cmdline`, "utf8")
      .split("\0")
      .filter((part) => part !== "")
      .join(" ");
  } catch {
    command = undefined;
  }
  let cwd;
  try {
    cwd = readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    cwd = undefined;
  }
  return { pid, command, cwd };
}

function formatHolder(holder, port) {
  if (holder === undefined) {
    return [
      "Holding process: could not be identified (`ss` unavailable or the",
      `socket belongs to another user). Inspect it with: ss -ltnp | grep :${port}`,
    ].join("\n");
  }
  if (holder.pid === undefined) {
    return `Holding socket (no pid visible):\n  ${holder.raw}`;
  }
  const lines = [
    "Holding process:",
    `  pid:     ${holder.pid}`,
    `  command: ${holder.command ?? "(unreadable)"}`,
  ];
  if (holder.cwd !== undefined) {
    const gone = !existsSync(holder.cwd);
    lines.push(
      `  cwd:     ${holder.cwd}${gone ? " (directory no longer exists — likely a dev server leaked from a removed worktree)" : ""}`,
    );
  }
  lines.push(
    "",
    `Fix: confirm the process is stale, then \`kill ${holder.pid}\` and rerun —`,
    "or run the suite on another port with PLAYWRIGHT_PORT=<port>.",
  );
  return lines.join("\n");
}

async function main() {
  const port = parsePort(process.argv[2]);

  const missing = findMissingEnv(process.env);
  if (missing.length > 0) {
    process.stderr.write(
      [
        "The e2e suite cannot run against a self-started dev server without:",
        ...missing.map(([name, why]) => `  ${name} — ${why}`),
        "",
        "Locally these are injected per-process from Bitwarden:",
        "  bws run -- pnpm test:e2e",
        "See docs/secrets.md. (Agents: use the bounded secret-runner workflow",
        "documented there instead of calling bws directly.)",
        "",
      ].join("\n"),
    );
    return 1;
  }

  const state = await probePort(port);
  if (state === "free") {
    return 0;
  }
  if (state === "unknown") {
    process.stderr.write(
      `e2e-port-preflight: could not determine whether port ${port} is free; letting the dev server try to bind it.\n`,
    );
    return 0;
  }
  process.stderr.write(
    [
      `Port ${port} is already in use, and Playwright's readiness probe (GET`,
      "/robots.txt) got no healthy answer from whatever holds it — otherwise the",
      "runner would have reused that server instead of starting its own.",
      "",
      formatHolder(describeHolder(port), port),
      "",
    ].join("\n"),
  );
  return 1;
}

process.exitCode = await main();
