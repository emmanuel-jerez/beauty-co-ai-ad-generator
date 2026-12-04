import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, URL } from "node:url";

const hookPath = fileURLToPath(new URL("./git-guard.mjs", import.meta.url));

// Git hooks (pre-commit, pre-push) export GIT_DIR pointing at the real
// repository; without stripping GIT_* here, the fixture `git init` calls
// reinitialize the real repo (setting core.bare=true) and the guard under
// test reads the real checkout instead of the fixture.
const hermeticEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

let mainRepo = "";
let featureRepo = "";

function runGuard(payload) {
  const result = spawnSync("node", [hookPath], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
    env: hermeticEnv,
  });
  return { status: result.status, stderr: result.stderr };
}

function bashPayload(command, cwd = featureRepo) {
  return { tool_name: "Bash", cwd, tool_input: { command } };
}

before(() => {
  mainRepo = mkdtempSync(path.join(tmpdir(), "git-guard-main-"));
  execSync("git init --quiet -b main", { cwd: mainRepo, env: hermeticEnv });
  featureRepo = mkdtempSync(path.join(tmpdir(), "git-guard-feature-"));
  execSync("git init --quiet -b chore/feature", {
    cwd: featureRepo,
    env: hermeticEnv,
  });
});

after(() => {
  rmSync(mainRepo, { recursive: true, force: true });
  rmSync(featureRepo, { recursive: true, force: true });
});

describe("git-guard push protection", () => {
  for (const command of [
    "git push origin main",
    "git push origin HEAD:main",
    "git push origin HEAD:refs/heads/main",
    "git push origin HEAD:heads/main",
    "git push origin +main",
    "git push origin refs/heads/main",
    "git push --force origin main",
    "echo hi && git push origin main",
    "git -C /somewhere/else push origin main",
    "git -c user.name=x push origin main",
  ]) {
    it(`blocks ${command}`, () => {
      const { status, stderr } = runGuard(bashPayload(command));
      assert.equal(status, 2);
      assert.match(stderr, /never push to origin\/main/u);
    });
  }

  for (const command of [
    "git push -u origin HEAD",
    "git push origin feature/main-page",
    "git push origin main:other-branch",
  ]) {
    it(`allows ${command}`, () => {
      assert.equal(runGuard(bashPayload(command)).status, 0);
    });
  }

  it("blocks git push --no-verify", () => {
    const { status, stderr } = runGuard(bashPayload("git push --no-verify"));
    assert.equal(status, 2);
    assert.match(stderr, /must not bypass hooks/u);
  });

  it("blocks a subshell-wrapped push to main", () => {
    assert.equal(runGuard(bashPayload("(git push origin main)")).status, 2);
  });

  for (const command of [
    "git push",
    "git push origin HEAD",
    "git push -u origin HEAD",
    "git push -o ci.skip origin HEAD",
  ]) {
    it(`blocks implicit current-branch push ${command} from a main checkout`, () => {
      const { status, stderr } = runGuard(bashPayload(command, mainRepo));
      assert.equal(status, 2);
      assert.match(stderr, /never push while on main/u);
    });
  }

  it("blocks checkout main followed by an implicit push", () => {
    const { status } = runGuard(
      bashPayload("git checkout main && git push origin HEAD"),
    );
    assert.equal(status, 2);
  });

  it("allows pushing a named feature branch from a main checkout", () => {
    const { status } = runGuard(
      bashPayload("git push origin chore/other-branch", mainRepo),
    );
    assert.equal(status, 0);
  });

  it("allows a push with value-taking options to a feature branch", () => {
    const { status } = runGuard(
      bashPayload("git push -o ci.skip origin chore/other-branch", mainRepo),
    );
    assert.equal(status, 0);
  });
});

describe("git-guard commit protection", () => {
  for (const command of ["git commit --no-verify -m x", "git commit -n -m x"]) {
    it(`blocks hook bypass ${command}`, () => {
      const { status, stderr } = runGuard(bashPayload(command));
      assert.equal(status, 2);
      assert.match(stderr, /must not bypass hooks/u);
    });
  }

  it("allows commit on a feature branch", () => {
    assert.equal(runGuard(bashPayload("git commit -m x")).status, 0);
  });

  it("blocks commit when the session cwd is on main", () => {
    const { status, stderr } = runGuard(
      bashPayload("git commit -m x", mainRepo),
    );
    assert.equal(status, 2);
    assert.match(stderr, /never commit directly on main/u);
  });

  it("blocks cd into a main checkout followed by commit", () => {
    const { status } = runGuard(
      bashPayload(`cd ${mainRepo} && git commit -m x`),
    );
    assert.equal(status, 2);
  });

  it("blocks git -C into a main checkout", () => {
    const { status } = runGuard(bashPayload(`git -C ${mainRepo} commit -m x`));
    assert.equal(status, 2);
  });

  it("blocks checkout main followed by commit", () => {
    const { status } = runGuard(
      bashPayload("git checkout main && git commit -m x"),
    );
    assert.equal(status, 2);
  });

  it("allows checkout of a feature branch followed by commit", () => {
    const { status } = runGuard(
      bashPayload("git checkout -b chore/next && git commit -m x"),
    );
    assert.equal(status, 0);
  });
});

describe("git-guard pass-through", () => {
  const cases = [
    ["non-git command", bashPayload("pnpm build")],
    ["git read command", bashPayload("git log --oneline origin/main..HEAD")],
    [
      "non-Bash tool",
      { tool_name: "Read", cwd: "/tmp", tool_input: { file_path: "x" } },
    ],
    ["malformed JSON", "not json"],
  ];
  for (const [label, payload] of cases) {
    it(`exits 0 for ${label}`, () => {
      assert.equal(runGuard(payload).status, 0);
    });
  }
});
