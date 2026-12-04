import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { describe, it } from "node:test";
import { fileURLToPath, URL } from "node:url";

const runnerPath = fileURLToPath(
  new URL("./secret-runner.mjs", import.meta.url),
);
const canary = "RUNNER_CANARY_VALUE";

function createFixture(exitCode = 0) {
  const root = mkdtempSync(path.join(tmpdir(), "secret-runner-test-"));
  const home = path.join(root, "home");
  const config = path.join(home, ".config", "bws");
  const bin = path.join(root, "bin");
  const wrapper = path.join(root, "wrapper.sh");
  mkdirSync(config, { recursive: true });
  mkdirSync(bin);
  writeFileSync(
    path.join(config, "project.env"),
    `RUNNER_TEST_MARKER=${canary}\n`,
    { mode: 0o600 },
  );
  const fakeBws = path.join(bin, "bws");
  writeFileSync(
    fakeBws,
    '#!/usr/bin/env bash\nset -eu\n[ "$1" = run ]\n[ "$2" = -- ]\nshift 2\nexec "$@"\n',
    { mode: 0o700 },
  );
  writeFileSync(
    wrapper,
    `#!/usr/bin/env bash\nprintf 'stdout:%s\\n' "$RUNNER_TEST_MARKER"\nprintf 'stderr:%s\\n' "$RUNNER_TEST_MARKER" >&2\nexit ${exitCode}\n`,
    { mode: 0o700 },
  );
  return { root, home, bin, wrapper };
}

function runFixture(fixture) {
  const env = {
    ...process.env,
    HOME: fixture.home,
    PATH: `${fixture.bin}:${process.env.PATH ?? ""}`,
  };
  delete env.RUNNER_TEST_MARKER;
  return spawnSync(process.execPath, [runnerPath, fixture.wrapper], {
    encoding: "utf8",
    env,
  });
}

function logPathFrom(output) {
  const match = output.match(/Log: (.+)\n$/u);
  assert.notEqual(match, null);
  return match[1];
}

describe("secret runner output isolation", () => {
  it("captures child stdout and stderr in a private logfile", () => {
    const fixture = createFixture();
    try {
      const result = runFixture(fixture);
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.doesNotMatch(result.stdout, new RegExp(canary, "u"));
      const logPath = logPathFrom(result.stdout);
      assert.equal(lstatSync(path.dirname(logPath)).mode & 0o777, 0o700);
      assert.equal(lstatSync(logPath).mode & 0o777, 0o600);
      assert.equal(
        readFileSync(logPath, "utf8"),
        `stdout:${canary}\nstderr:${canary}\n`,
      );
      rmSync(path.dirname(logPath), { recursive: true });
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("preserves a child failure without printing captured output", () => {
    const fixture = createFixture(23);
    try {
      const result = runFixture(fixture);
      assert.equal(result.status, 23);
      assert.equal(result.stdout, "");
      assert.doesNotMatch(result.stderr, new RegExp(canary, "u"));
      const logPath = logPathFrom(result.stderr);
      assert.match(readFileSync(logPath, "utf8"), new RegExp(canary, "u"));
      rmSync(path.dirname(logPath), { recursive: true });
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});

describe("secret runner input boundary", () => {
  for (const args of [
    [],
    ["relative-wrapper.sh"],
    ["/tmp/wrapper.sh", "extra"],
    ["/tmp/../wrapper.sh"],
    ["/tmp/wrapper with spaces.sh"],
  ]) {
    it(`refuses ${JSON.stringify(args)}`, () => {
      const result = spawnSync(process.execPath, [runnerPath, ...args], {
        encoding: "utf8",
      });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /Secret runner refused/u);
    });
  }

  it("refuses a symlinked wrapper", () => {
    const fixture = createFixture();
    const link = path.join(fixture.root, "wrapper-link.sh");
    symlinkSync(fixture.wrapper, link);
    try {
      const result = spawnSync(process.execPath, [runnerPath, link], {
        encoding: "utf8",
      });
      assert.equal(result.status, 2);
      assert.match(result.stderr, /not a symlink/u);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("refuses a non-executable wrapper", () => {
    const fixture = createFixture();
    chmodSync(fixture.wrapper, 0o600);
    try {
      const result = spawnSync(
        process.execPath,
        [runnerPath, fixture.wrapper],
        {
          encoding: "utf8",
        },
      );
      assert.equal(result.status, 2);
      assert.match(result.stderr, /executable regular file/u);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
