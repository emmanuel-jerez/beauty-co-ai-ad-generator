import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";

const policyRelative =
  ".agents/skills/beauty-co-ai-ad-generator/references/review-loop-policy.json";
const reviewLoopRelative =
  ".agents/skills/beauty-co-ai-ad-generator/workflows/mr-review-loop.md";
const usage = `Usage:
  pnpm review:render-dispatch -- \\
    --mr-json <gitlab-mr-read.json> \\
    --history-json <review-history.json> \\
    --instruction-root <absolute-verified-target-root> \\
    --verification-repo <absolute-git-repository-path> \\
    --evidence-root <absolute-reviewer-visible-root>
`;

function fail(message) {
  process.stderr.write(`reviewer dispatch packet: ${message}\n`);
  process.exit(1);
}

function parseArguments(argv) {
  const arguments_ = argv[0] === "--" ? argv.slice(1) : argv;
  const allowed = new Set([
    "--mr-json",
    "--history-json",
    "--instruction-root",
    "--verification-repo",
    "--evidence-root",
  ]);
  const values = new Map();

  if (arguments_.includes("--help") || arguments_.includes("-h")) {
    process.stdout.write(usage);
    process.exit(0);
  }

  for (let index = 0; index < arguments_.length; index += 2) {
    const flag = arguments_[index];
    const value = arguments_[index + 1];
    if (!allowed.has(flag) || value === undefined || value.startsWith("--")) {
      fail(`invalid arguments.\n${usage}`);
    }
    if (values.has(flag)) {
      fail(`duplicate argument: ${flag}`);
    }
    values.set(flag, value);
  }

  for (const flag of allowed) {
    if (!values.has(flag)) {
      fail(`missing required argument: ${flag}`);
    }
  }

  return {
    mrJson: path.resolve(values.get("--mr-json")),
    historyJson: path.resolve(values.get("--history-json")),
    instructionRoot: values.get("--instruction-root"),
    verificationRepo: values.get("--verification-repo"),
    evidenceRoot: values.get("--evidence-root"),
  };
}

function readJson(filename, label) {
  let content;
  try {
    content = fs.readFileSync(filename, "utf8");
  } catch (error) {
    fail(`cannot read ${label} at ${filename}: ${error.message}`);
  }

  try {
    return JSON.parse(content);
  } catch (error) {
    fail(`${label} is not valid JSON: ${error.message}`);
  }
}

function requireObject(value, label) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    fail(`${label} must be a JSON object`);
  }
  return value;
}

function requireNonEmptyString(value, label, { multiline = false } = {}) {
  if (typeof value !== "string" || value.length === 0) {
    fail(`${label} must be a non-empty string`);
  }
  if (value.includes("\r")) {
    fail(`${label} must use LF line endings`);
  }
  if (!multiline && value.includes("\n")) {
    fail(`${label} must be a single-line string`);
  }
  return value;
}

function requireHistoryValue(value, type, label, assessments) {
  if (type === "positive_integer") {
    if (!Number.isInteger(value) || value < 1) {
      fail(`${label} must be a positive integer`);
    }
    return;
  }
  if (type === "non_negative_integer") {
    if (!Number.isInteger(value) || value < 0) {
      fail(`${label} must be a non-negative integer`);
    }
    return;
  }
  if (type === "commit_sha") {
    requireNonEmptyString(value, label);
    if (!/^[0-9a-f]{40}$/u.test(value)) {
      fail(`${label} must be a lowercase 40-character commit SHA`);
    }
    return;
  }
  if (type === "non_empty_text") {
    requireNonEmptyString(value, label, { multiline: true });
    return;
  }
  if (type === "assessment_label") {
    requireNonEmptyString(value, label);
    if (!assessments.includes(value)) {
      fail(`${label} is not a canonical convergence assessment`);
    }
    return;
  }
  fail(`${label} has unsupported canonical type: ${type}`);
}

function requireScalar(value, label) {
  if (
    typeof value !== "string" &&
    typeof value !== "number" &&
    typeof value !== "boolean"
  ) {
    fail(`${label} must be a string, number, or boolean`);
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    fail(`${label} must be finite`);
  }
  if (typeof value === "string" && value.includes("\r")) {
    fail(`${label} must use LF line endings`);
  }
  return String(value);
}

function requireExactFields(value, requiredFields, label) {
  const supplied = Object.keys(value);
  const missing = requiredFields.filter((field) => !supplied.includes(field));
  const additional = supplied.filter(
    (field) => !requiredFields.includes(field),
  );
  if (missing.length > 0 || additional.length > 0) {
    const details = [];
    if (missing.length > 0) details.push(`missing: ${missing.join(", ")}`);
    if (additional.length > 0) {
      details.push(`additional: ${additional.join(", ")}`);
    }
    fail(
      `${label} fields do not match the canonical schema (${details.join("; ")})`,
    );
  }
}

function resolveCommit(verificationRepo, ref) {
  const result = spawnSync(
    "git",
    ["-C", verificationRepo, "rev-parse", "--verify", `${ref}^{commit}`],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    fail(`missing fetched ref: ${ref}`);
  }
  return result.stdout.trim();
}

function gitOutput(verificationRepo, arguments_, failureMessage) {
  const result = spawnSync("git", ["-C", verificationRepo, ...arguments_], {
    encoding: "utf8",
  });
  if (result.status !== 0) fail(failureMessage);
  return result.stdout.trimEnd();
}

function readTargetTree(verificationRepo, targetRef) {
  const result = spawnSync(
    "git",
    ["-C", verificationRepo, "ls-tree", "-r", "-z", targetRef],
    { encoding: "utf8" },
  );
  if (result.status !== 0) fail(`cannot enumerate target tree: ${targetRef}`);

  const entries = new Map();
  for (const record of result.stdout.split("\0")) {
    if (record.length === 0) continue;
    const separator = record.indexOf("\t");
    const metadata = record.slice(0, separator).split(" ");
    const relativeFile = record.slice(separator + 1);
    const [mode, type] = metadata;
    if (
      separator === -1 ||
      metadata.length !== 3 ||
      type !== "blob" ||
      !["100644", "100755"].includes(mode)
    ) {
      fail(`unsupported target tree entry: ${relativeFile || record}`);
    }
    entries.set(relativeFile, mode);
  }
  return entries;
}

function readInstructionTree(instructionRoot) {
  const entries = new Map();
  const visit = (directory, prefix = "") => {
    let children;
    try {
      children = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      fail(`cannot enumerate instruction root ${directory}: ${error.message}`);
    }
    for (const child of children) {
      const relativeFile = prefix
        ? path.posix.join(prefix, child.name)
        : child.name;
      const filename = path.join(directory, child.name);
      if (child.isDirectory()) {
        visit(filename, relativeFile);
      } else if (child.isFile()) {
        const executable = (fs.statSync(filename).mode & 0o111) !== 0;
        entries.set(relativeFile, executable ? "100755" : "100644");
      } else {
        fail(`unsupported instruction root entry: ${relativeFile}`);
      }
    }
  };
  visit(instructionRoot);
  return entries;
}

function verifyInstructionRoot(verificationRepo, instructionRoot, targetRef) {
  const expectedEntries = readTargetTree(verificationRepo, targetRef);
  const actualEntries = readInstructionTree(instructionRoot);
  const expectedPaths = [...expectedEntries.keys()].sort();
  const actualPaths = [...actualEntries.keys()].sort();
  if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) {
    const missing = expectedPaths.filter((file) => !actualEntries.has(file));
    const additional = actualPaths.filter((file) => !expectedEntries.has(file));
    fail(
      `instruction root tree does not match ${targetRef}` +
        `${missing.length > 0 ? `; missing: ${missing.join(", ")}` : ""}` +
        `${additional.length > 0 ? `; additional: ${additional.join(", ")}` : ""}`,
    );
  }

  for (const relativeFile of expectedPaths) {
    if (actualEntries.get(relativeFile) !== expectedEntries.get(relativeFile)) {
      fail(
        `instruction root mode does not match ${targetRef}: ${relativeFile}`,
      );
    }
    const actual = fs.readFileSync(path.join(instructionRoot, relativeFile));
    const expected = spawnSync(
      "git",
      ["-C", verificationRepo, "show", `${targetRef}:${relativeFile}`],
      { encoding: null },
    );
    if (expected.status !== 0 || !actual.equals(expected.stdout)) {
      fail(
        `instruction root content does not match ${targetRef}: ${relativeFile}`,
      );
    }
  }
}

function readPromptTemplate(workflowFile) {
  const workflow = fs.readFileSync(workflowFile, "utf8");
  const heading = "## Reviewer Thread Prompt";
  const start = workflow.indexOf(heading);
  if (start === -1) fail(`cannot find ${heading} in the review workflow`);
  const sectionEnd = workflow.indexOf("\n## ", start + heading.length);
  const section = workflow.slice(
    start,
    sectionEnd === -1 ? undefined : sectionEnd,
  );
  const match = section.match(/```text\n([\s\S]*?)\n```/u);
  if (match === null) {
    fail(
      "cannot find the canonical text template under Reviewer Thread Prompt",
    );
  }
  return match[1];
}

function renderPacketEntry(field, value) {
  const [firstLine, ...continuation] = requireScalar(value, field).split("\n");
  const rest = continuation.map((line) => `  ${line}`).join("\n");
  return `- ${field}: ${firstLine}${rest.length > 0 ? `\n${rest}` : ""}`;
}

function renderDescription(description) {
  return description
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function main() {
  const {
    mrJson,
    historyJson,
    instructionRoot,
    verificationRepo,
    evidenceRoot,
  } = parseArguments(process.argv.slice(2));
  for (const [flag, value] of [
    ["--instruction-root", instructionRoot],
    ["--verification-repo", verificationRepo],
    ["--evidence-root", evidenceRoot],
  ]) {
    if (!path.isAbsolute(value)) fail(`${flag} must be absolute`);
  }

  const policyFile = path.join(instructionRoot, policyRelative);
  const workflowFile = path.join(instructionRoot, reviewLoopRelative);
  const policy = requireObject(
    readJson(policyFile, "review policy"),
    "review policy",
  );
  const handoffPolicy = requireObject(policy.mr_handoff, "mr_handoff policy");
  const historyPolicy = requireObject(
    policy.history_packet,
    "history_packet policy",
  );
  const comparisonPolicy = requireObject(
    policy.comparison_metadata,
    "comparison_metadata policy",
  );
  const handoffFields = handoffPolicy.required_fields;
  const historyFields = historyPolicy.required_fields;
  const reviewerFields = historyPolicy.reviewer_fields;
  const historyFieldTypes = requireObject(
    historyPolicy.field_types,
    "history_packet field_types",
  );
  const historyAssessments = historyPolicy.convergence_assessments;
  const comparisonFields = comparisonPolicy.required_fields;
  if (
    !Array.isArray(handoffFields) ||
    !Array.isArray(historyFields) ||
    !Array.isArray(reviewerFields) ||
    !Array.isArray(historyAssessments) ||
    !Array.isArray(comparisonFields)
  ) {
    fail("canonical required_fields entries must be arrays");
  }
  if (reviewerFields.some((field) => !historyFields.includes(field))) {
    fail("history_packet.reviewer_fields must be a subset of required_fields");
  }
  requireExactFields(
    historyFieldTypes,
    historyFields,
    "history_packet field_types",
  );

  const mr = requireObject(readJson(mrJson, "MR JSON"), "MR JSON");
  const history = requireObject(
    readJson(historyJson, "history JSON"),
    "history JSON",
  );
  requireExactFields(history, historyFields, "history packet");
  for (const field of historyFields) {
    requireHistoryValue(
      history[field],
      historyFieldTypes[field],
      `history packet ${field}`,
      historyAssessments,
    );
  }

  const sourceBranch = requireNonEmptyString(mr.source_branch, "source_branch");
  const targetBranch = requireNonEmptyString(mr.target_branch, "target_branch");
  const handoff = {
    iid: mr.iid,
    title: requireNonEmptyString(mr.title, "title"),
    description: requireNonEmptyString(mr.description, "description", {
      multiline: true,
    }),
    source_ref: `refs/remotes/origin/${sourceBranch}`,
    target_ref: `refs/remotes/origin/${targetBranch}`,
  };
  requireExactFields(handoff, handoffFields, "MR handoff");
  if (!Number.isInteger(handoff.iid) || handoff.iid < 1) {
    fail("iid must be a positive integer");
  }

  const sourceSha = resolveCommit(verificationRepo, handoff.source_ref);
  resolveCommit(verificationRepo, handoff.target_ref);
  verifyInstructionRoot(verificationRepo, instructionRoot, handoff.target_ref);
  if (history.current_source_sha !== sourceSha) {
    fail(
      `history packet current_source_sha does not match ${handoff.source_ref}: expected ${sourceSha}`,
    );
  }
  const reviewerHistory = reviewerFields
    .map((field) => renderPacketEntry(field, history[field]))
    .join("\n");
  const comparison = {
    diff_stat:
      gitOutput(
        verificationRepo,
        ["diff", "--stat", `${handoff.target_ref}...${handoff.source_ref}`],
        "cannot derive diff stat from the verified refs",
      ) || "None",
    changed_paths:
      gitOutput(
        verificationRepo,
        [
          "diff",
          "--name-only",
          `${handoff.target_ref}...${handoff.source_ref}`,
        ],
        "cannot derive changed paths from the verified refs",
      ) || "None",
    commit_log:
      gitOutput(
        verificationRepo,
        ["log", "--oneline", `${handoff.target_ref}..${handoff.source_ref}`],
        "cannot derive commit log from the verified refs",
      ) || "None",
  };
  requireExactFields(comparison, comparisonFields, "comparison metadata");
  const comparisonMetadata = comparisonFields
    .map((field) => renderPacketEntry(field, comparison[field]))
    .join("\n");
  const values = {
    instruction_root: instructionRoot,
    evidence_root: evidenceRoot,
    ...Object.fromEntries(
      handoffFields.map((field) => [
        field,
        requireScalar(handoff[field], field),
      ]),
    ),
    description: renderDescription(handoff.description),
    reviewer_history: reviewerHistory,
    comparison_metadata: comparisonMetadata,
  };
  const requiredTokens = new Set([
    "instruction_root",
    "evidence_root",
    ...handoffFields,
    "reviewer_history",
    "comparison_metadata",
  ]);
  const seenTokens = new Set();
  const prompt = readPromptTemplate(workflowFile).replace(
    /\{\{([a-z_]+)\}\}/gu,
    (token, name) => {
      if (!requiredTokens.has(name)) {
        fail(`unknown canonical prompt token: ${token}`);
      }
      seenTokens.add(name);
      return values[name];
    },
  );
  const missingTokens = [...requiredTokens].filter(
    (name) => !seenTokens.has(name),
  );
  if (missingTokens.length > 0) {
    fail(
      `canonical prompt template is missing tokens: ${missingTokens.join(", ")}`,
    );
  }

  process.stdout.write(`${prompt}\n`);
}

main();
