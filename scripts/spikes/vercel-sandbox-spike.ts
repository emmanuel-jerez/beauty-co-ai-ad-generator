/**
 * Answers the open questions the Vercel Sandbox direction rests on.
 *
 * Run `pnpm spike:sandbox --dry-run` to see what each probe does without
 * touching the network. Run `pnpm spike:sandbox` once `@vercel/sandbox` is
 * installed and a Vercel token is present to get real answers.
 *
 * The gating probe is `sharp-loads`. sharp's prebuilt linux-x64 binaries
 * require a CPU with SSE4.2 and are reported failing on virtualised CPUs;
 * sandboxes are Firecracker microVMs, and Firecracker CPU templates can mask
 * CPUID features from the guest. Everything else in the plan assumes sharp
 * runs there, so this probe is the one that can end the direction.
 *
 * Probe order is load-bearing. The sandbox starts with the network open so
 * `pnpm add sharp` can reach the registry, is tightened to deny-all with
 * `sandbox.updateNetworkPolicy()` before anything probes egress, and is
 * snapshotted only in the final probe — creating a snapshot shuts the
 * sandbox down.
 *
 * The tier this harness probed was decided 2026-08-20 — Vercel Sandbox,
 * in-house — and the decision (D-8) was folded into `docs/product-brief.md`
 * (§8–§10, §14, §17–§19, §23, §25) when the Phase 1 plan retired; the full
 * probe evidence is in that MR's history. The script stays as the tier's
 * reference harness, and the SDK is imported dynamically so it still degrades
 * to a dry run where the SDK is absent.
 */
import { createHash } from "node:crypto";
import process from "node:process";

import {
  exitCodeFor,
  formatProbeReport,
  runProbe,
  type Probe,
  type ProbeOutcome,
  type ProbeReport,
} from "./probe-runner";

/** Managed image: Node 24 with pnpm already present, so no npm in this repo's tooling. */
const SANDBOX_IMAGE = "vercel/sandbox/node:24";
const WORKDIR = "/vercel/sandbox";

interface CommandResult {
  readonly exitCode: number;
  stdout(): Promise<string>;
  stderr(): Promise<string>;
}

interface SandboxHandle {
  runCommand(command: string, args?: readonly string[]): Promise<CommandResult>;
  writeFiles(
    files: readonly { path: string; content: Buffer }[],
  ): Promise<void>;
  updateNetworkPolicy(policy: "allow-all" | "deny-all"): Promise<unknown>;
  snapshot(): Promise<unknown>;
  stop(): Promise<void>;
}

interface SandboxModule {
  Sandbox: {
    create(options: Record<string, unknown>): Promise<unknown>;
    fork(options: Record<string, unknown>): Promise<unknown>;
  };
}

function hasFunctions(value: unknown, keys: readonly string[]): boolean {
  // The Sandbox export is a class, and a class constructor is typeof
  // "function", not "object" — both carry readable properties.
  if (
    (typeof value !== "object" && typeof value !== "function") ||
    value === null
  ) {
    return false;
  }
  return keys.every((key) => typeof Reflect.get(value, key) === "function");
}

function isSandboxModule(value: unknown): value is SandboxModule {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return hasFunctions(Reflect.get(value, "Sandbox"), ["create", "fork"]);
}

function isSandboxHandle(value: unknown): value is SandboxHandle {
  return hasFunctions(value, [
    "runCommand",
    "writeFiles",
    "updateNetworkPolicy",
    "snapshot",
    "stop",
  ]);
}

/**
 * Resolved through a variable so TypeScript never couples the build to the
 * package's presence. A missing package downgrades to a dry run. An installed
 * package whose surface does not match is a loud failure instead: silently
 * degrading to a dry run would read as "nothing to report" on a run that was
 * meant to produce evidence.
 */
async function loadSandboxModule(): Promise<SandboxModule | null> {
  const specifier = "@vercel/sandbox";
  let loaded: unknown;
  try {
    loaded = await import(specifier);
  } catch {
    return null;
  }
  if (!isSandboxModule(loaded)) {
    throw new Error(
      "@vercel/sandbox is installed but does not expose Sandbox.create and Sandbox.fork; the SDK surface this spike was written against has moved. Update the spike before trusting any of its answers.",
    );
  }
  return loaded;
}

async function createSandbox(
  sdk: SandboxModule,
  options: Record<string, unknown>,
): Promise<SandboxHandle> {
  const created: unknown = await sdk.Sandbox.create({
    image: SANDBOX_IMAGE,
    timeout: 300_000,
    persistent: false,
    ...options,
  });
  if (!isSandboxHandle(created)) {
    throw new Error(
      "Sandbox.create returned a value without the methods this spike calls; the SDK surface has moved.",
    );
  }
  return created;
}

async function run(
  sandbox: SandboxHandle,
  command: string,
  args: readonly string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const result = await sandbox.runCommand(command, args);
  return {
    exitCode: result.exitCode,
    stdout: (await result.stdout()).trim(),
    stderr: (await result.stderr()).trim(),
  };
}

/**
 * Prints sharp's loaded libvips version, or the CPU error we are hunting for.
 * Versions come from sharp's own API: the package's exports map does not
 * expose ./package.json, so requiring it throws even when sharp loads fine.
 * Formats are filtered to input support — sharp.format enumerates every
 * format descriptor it knows, so the bare key list overstates what the
 * loaded libvips can actually read.
 */
const SHARP_PROBE_SOURCE = `
const sharp = require('sharp');
const readable = Object.entries(sharp.format)
  .filter(([, f]) => f.input && (f.input.file || f.input.buffer || f.input.stream))
  .map(([id]) => id)
  .sort();
console.log(JSON.stringify({
  sharp: sharp.versions.sharp ?? null,
  vips: sharp.versions.vips,
  inputFormats: readable.join(','),
}));
`;

const PROBES: readonly Probe[] = [
  {
    id: "sharp-loads",
    question:
      "Does sharp's prebuilt linux-x64 binary load on the sandbox's Firecracker CPU?",
    gating: true,
    onFail:
      "The managed-image path is out. Either a custom image with a source-built libvips, or the processing tier goes back to a vendor. Re-open D-8 before building anything.",
  },
  {
    id: "deny-all-network",
    question:
      "After tightening to networkPolicy 'deny-all', is egress actually blocked while control-plane file I/O still works?",
    gating: true,
    onFail:
      "The isolation argument for decoding untrusted media in-house weakens. Reconsider whether a vendor should hold the decode.",
  },
  {
    id: "derive-and-hash",
    question:
      "Can a sandbox derive a WebP preview and compute the SHA-256 the checksum design needs?",
    gating: false,
    onFail:
      "The derive step needs rethinking, though the direction survives if sharp itself loaded.",
  },
  {
    id: "snapshot-fork-reuse",
    question:
      "Does Sandbox.fork() from a snapshot skip the sharp install, and how much time does it save?",
    gating: false,
    onFail:
      "Each job pays the install cost. Workable but slower and more expensive; consider a custom image after all.",
  },
];

function probeById(id: string): Probe {
  const found = PROBES.find((probe) => probe.id === id);
  if (found === undefined) {
    throw new Error(`Unknown probe id: ${id}`);
  }
  return found;
}

function skipped(reason: string): ProbeOutcome {
  return { status: "skip", detail: reason };
}

/** Runs while the network is still open: the install needs the registry. */
async function probeSharpLoads(sandbox: SandboxHandle): Promise<ProbeOutcome> {
  // Timed separately because the install is the cost a snapshot fork would
  // amortise — the spike's cost section records it beside the fork timing.
  const installStarted = Date.now();
  const install = await run(sandbox, "pnpm", ["add", "sharp"]);
  const installMs = Date.now() - installStarted;
  if (install.exitCode !== 0) {
    return {
      status: "fail",
      detail: `pnpm add sharp failed with the network open, so this is a real install failure rather than an egress artifact: ${install.stderr}`,
    };
  }

  await sandbox.writeFiles([
    { path: `${WORKDIR}/probe.cjs`, content: Buffer.from(SHARP_PROBE_SOURCE) },
  ]);
  const probe = await run(sandbox, "node", [`${WORKDIR}/probe.cjs`]);

  if (probe.exitCode !== 0) {
    const cpuIssue =
      probe.stderr.includes("Unsupported CPU") ||
      probe.stderr.includes("SSE4.2");
    return {
      status: "fail",
      detail: cpuIssue
        ? `The CPU-support failure this probe exists to catch: ${probe.stderr}`
        : probe.stderr,
    };
  }

  return {
    status: "pass",
    detail: `${probe.stdout} (pnpm add sharp: ${installMs}ms)`,
  };
}

async function probeDenyAllNetwork(
  sandbox: SandboxHandle,
): Promise<ProbeOutcome> {
  // The sandbox was created with the network open so the sharp install could
  // reach the registry. The policy is tightened here, on the live session,
  // before anything probes egress.
  await sandbox.updateNetworkPolicy("deny-all");

  await sandbox.writeFiles([
    { path: `${WORKDIR}/canary.txt`, content: Buffer.from("written offline") },
  ]);
  const readBack = await run(sandbox, "cat", [`${WORKDIR}/canary.txt`]);
  if (readBack.stdout !== "written offline") {
    return {
      status: "fail",
      detail: "Control-plane file write did not survive under deny-all.",
    };
  }

  // Expect this to fail. A success means egress was not actually blocked.
  const egress = await run(sandbox, "node", [
    "-e",
    "fetch('https://example.com').then(()=>console.log('REACHED'),e=>console.log('BLOCKED:'+e.message))",
  ]);

  if (egress.stdout.startsWith("BLOCKED")) {
    return {
      status: "pass",
      detail: `Control-plane I/O works, egress refused (${egress.stdout}).`,
    };
  }

  return {
    status: "fail",
    detail: `Egress was NOT blocked under deny-all: ${egress.stdout || egress.stderr}`,
  };
}

/**
 * Runs last of the probes that share the sandbox: creating a snapshot shuts
 * the source sandbox down, and `Sandbox.fork()` takes the source's name, not
 * its handle.
 */
async function probeSnapshotFork(
  sdk: SandboxModule,
  sandbox: SandboxHandle,
  sandboxName: string,
): Promise<ProbeOutcome> {
  await sandbox.snapshot();
  const forked: unknown = await sdk.Sandbox.fork({
    sourceSandbox: sandboxName,
  });
  if (!isSandboxHandle(forked)) {
    return {
      status: "fail",
      detail: "Sandbox.fork did not return a usable handle.",
    };
  }

  const started = Date.now();
  const check = await run(forked, "node", [`${WORKDIR}/probe.cjs`]);
  const elapsed = Date.now() - started;
  await forked.stop();

  if (check.exitCode !== 0) {
    return {
      status: "fail",
      detail: `Fork could not run sharp without reinstalling: ${check.stderr}`,
    };
  }
  return {
    status: "pass",
    detail: `Fork ran sharp with no reinstall in ${elapsed}ms.`,
  };
}

async function probeDeriveAndHash(
  sandbox: SandboxHandle,
): Promise<ProbeOutcome> {
  // A 1x1 PNG is enough: this probe is about the pipeline, not image quality.
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await sandbox.writeFiles([
    { path: `${WORKDIR}/in.png`, content: Buffer.from(pngBase64, "base64") },
  ]);

  const derive = await run(sandbox, "node", [
    "-e",
    `const sharp=require('sharp'),c=require('crypto'),f=require('fs');` +
      `sharp('${WORKDIR}/in.png').resize(1).webp().toBuffer().then(b=>{` +
      `f.writeFileSync('${WORKDIR}/out.webp',b);` +
      `console.log(JSON.stringify({bytes:b.length,sha256:c.createHash('sha256').update(b).digest('hex')}));});`,
  ]);

  if (derive.exitCode !== 0) {
    return { status: "fail", detail: derive.stderr };
  }

  const localHash = createHash("sha256")
    .update(Buffer.from(pngBase64, "base64"))
    .digest("hex");

  return {
    status: "pass",
    detail: `${derive.stdout} (source sha256 ${localHash.slice(0, 12)}…)`,
  };
}

function describeDryRun(): string {
  const lines = [
    "DRY RUN — nothing was contacted.",
    "",
    `Image: ${SANDBOX_IMAGE}   Region: iad1 (the only region Sandbox runs in)`,
    "",
  ];
  for (const probe of PROBES) {
    lines.push(`${probe.gating ? "[gating] " : "         "}${probe.id}`);
    lines.push(`      Q: ${probe.question}`);
    lines.push(`      If it fails: ${probe.onFail}`);
    lines.push("");
  }
  lines.push(
    "To run for real: `vercel link` and `vercel env pull` so",
    "VERCEL_OIDC_TOKEN is present, then re-run without --dry-run.",
    "The D-8 decision this ran for is recorded in docs/product-brief.md.",
  );
  return lines.join("\n");
}

async function main(): Promise<void> {
  const dryRunRequested = process.argv.includes("--dry-run");
  const sdk = dryRunRequested ? null : await loadSandboxModule();

  if (sdk === null) {
    if (!dryRunRequested) {
      console.log("@vercel/sandbox is not installed, so this is a dry run.\n");
    }
    console.log(describeDryRun());
    return;
  }

  const reports: ProbeReport[] = [];
  // Named so the fork probe can reference it. Created with the network open
  // (the SDK default) because the sharp install needs the registry; the
  // deny-all probe tightens the policy before anything touches egress.
  const sandboxName = `spike-processing-${Date.now().toString(36)}`;
  const createStarted = Date.now();
  const sandbox = await createSandbox(sdk, { name: sandboxName });
  // The cost section of the spike plan records this beside the probe timings.
  console.log(`Sandbox created in ${Date.now() - createStarted}ms.\n`);

  try {
    const sharpReport = await runProbe(probeById("sharp-loads"), () =>
      probeSharpLoads(sandbox),
    );
    reports.push(sharpReport);

    reports.push(
      await runProbe(probeById("deny-all-network"), () =>
        probeDenyAllNetwork(sandbox),
      ),
    );

    // The remaining probes need sharp; running them after it failed would only
    // produce noise that looks like additional problems. The snapshot probe
    // stays last: snapshotting shuts the shared sandbox down.
    if (sharpReport.status === "pass") {
      reports.push(
        await runProbe(probeById("derive-and-hash"), () =>
          probeDeriveAndHash(sandbox),
        ),
      );
      reports.push(
        await runProbe(probeById("snapshot-fork-reuse"), () =>
          probeSnapshotFork(sdk, sandbox, sandboxName),
        ),
      );
    } else {
      for (const id of ["derive-and-hash", "snapshot-fork-reuse"]) {
        reports.push(
          await runProbe(probeById(id), () =>
            Promise.resolve(skipped("Skipped because sharp did not load.")),
          ),
        );
      }
    }
  } finally {
    // The snapshot probe shuts the sandbox down when it runs, so a failing
    // stop() here is the expected aftermath of a successful run, not a signal.
    await sandbox.stop().catch(() => undefined);
  }

  console.log(formatProbeReport(reports));
  process.exitCode = exitCodeFor(reports);
}

await main();
