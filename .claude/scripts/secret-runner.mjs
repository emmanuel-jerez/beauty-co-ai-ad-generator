// Runs one executable wrapper with BWS-provided environment variables while
// keeping all child output out of the Claude transcript. The CLI intentionally
// accepts no shell command, redirect, logfile path, or trailing arguments.
import console from "node:console";
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdtempSync,
  openSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const ABSOLUTE_SAFE_PATH = /^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/u;
const BWS_ENV_PATH = "$HOME/.config/bws/project.env";
const BWS_LAUNCH_SCRIPT = `
set -a
. "${BWS_ENV_PATH}"
set +a
exec bws run -- "$1"
`;

function fail(message) {
  console.error(`Secret runner refused: ${message}`);
  process.exit(2);
}

function isSafeAbsolutePath(value) {
  if (!ABSOLUTE_SAFE_PATH.test(value)) return false;
  return value
    .split("/")
    .every((segment) => segment !== "." && segment !== "..");
}

const args = process.argv.slice(2);
if (args.length !== 1) {
  fail("expected exactly one absolute executable-wrapper path.");
}

const wrapperPath = args[0];
if (!isSafeAbsolutePath(wrapperPath)) {
  fail(
    "the wrapper path must be absolute, unquoted, and contain no dot segments or shell syntax.",
  );
}

let wrapperMetadata;
try {
  wrapperMetadata = lstatSync(wrapperPath);
  accessSync(wrapperPath, constants.X_OK);
} catch {
  fail("the wrapper path must name an existing executable regular file.");
}
if (!wrapperMetadata.isFile() || wrapperMetadata.isSymbolicLink()) {
  fail(
    "the wrapper path must name an existing executable regular file, not a symlink.",
  );
}

const logDirectory = mkdtempSync(path.join(tmpdir(), "beauty-co-secret-run-"));
chmodSync(logDirectory, 0o700);
const logPath = path.join(logDirectory, "run.log");
const logDescriptor = openSync(
  logPath,
  constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
  0o600,
);

let result;
try {
  result = spawnSync(
    "/bin/bash",
    ["-c", BWS_LAUNCH_SCRIPT, "secret-runner", wrapperPath],
    {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", logDescriptor, logDescriptor],
    },
  );
} finally {
  closeSync(logDescriptor);
}

if (result.error !== undefined || result.status === null) {
  console.error(`Secret-backed command could not start. Log: ${logPath}`);
  process.exit(1);
}

if (result.status !== 0) {
  console.error(
    `Secret-backed command failed with exit code ${result.status}. Log: ${logPath}`,
  );
  process.exit(result.status);
}

console.log(`Secret-backed command completed. Log: ${logPath}`);
