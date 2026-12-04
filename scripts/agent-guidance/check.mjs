// Mechanical validation of the agent-guidance surfaces: the three trees
// (`.agents/`, `.claude/`, `.codex/`), the docs system, and the contracts
// that hold them together. Runs inside `pnpm agent:check`, so every build,
// pre-push hook, and CI verify job executes it. A broken link, a renamed rule
// file, a deleted plan still mentioned in source prose, or a provider
// specialist that lost its read-only posture fails the commit that introduced
// it.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { fromMarkdown } from "mdast-util-from-markdown";
import { parse as parseToml } from "smol-toml";

const defaultRepoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const repoRoot = process.argv[2]
  ? path.resolve(process.argv[2])
  : defaultRepoRoot;
const skillName = "beauty-co-ai-ad-generator";
const skillDir = path.join(repoRoot, ".agents", "skills", skillName);
const claudeSkillDir = path.join(repoRoot, ".claude", "skills", skillName);
const legacySkillDir = path.join(repoRoot, ".codex", "skills", skillName);
const errors = [];
const claudeAdapterFiles = [
  `.claude/skills/${skillName}/SKILL.md`,
  `.claude/skills/${skillName}/workflows/mr-review-loop.md`,
  `.claude/skills/${skillName}/workflows/system-mr-review.md`,
  ".claude/skills/git-proceed/SKILL.md",
];
const requiredCustomAgentNames = ["system-mr-reviewer"];
const forbiddenClaudeReviewerFiles = [
  ".claude/agents/system-mr-reviewer.md",
  "scripts/agent-guidance/claude-reviewer-guard.mjs",
  "scripts/agent-guidance/claude-reviewer-inspect.mjs",
];
const claudeReviewerRuntimeCommand =
  '/usr/bin/env -i HOME="$HOME" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 LC_ALL=C.UTF-8 "$CLAUDE_REVIEWER_BIN" -p --safe-mode --no-session-persistence --permission-mode dontAsk --tools Read,Grep,Glob --disallowedTools Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,Agent,Task,Skill,SendMessage --disable-slash-commands --no-chrome --strict-mcp-config --mcp-config \'{"mcpServers":{}}\' --output-format json';
const reviewLoopPolicyRelative =
  ".agents/skills/beauty-co-ai-ad-generator/references/review-loop-policy.json";
const reviewLoopPolicyFile = path.join(repoRoot, reviewLoopPolicyRelative);
const reviewThresholdKeys = [
  "max_iterations_without_human",
  "max_architecture_resets_without_human",
  "same_mechanism_consecutive_findings_before_stop",
  "consecutive_non_defect_iterations_before_stop",
  "convergence_checkpoint_before_iteration",
];
const reviewerHandoffFields = [
  "iid",
  "title",
  "description",
  "source_ref",
  "target_ref",
];
const reviewerComparisonFields = ["diff_stat", "changed_paths", "commit_log"];
const parentHistoryFields = [
  "iteration",
  "architecture_resets_completed",
  "initial_source_sha",
  "initial_diff_stat",
  "current_source_sha",
  "current_diff_stat",
  "finding_classes_and_dispositions",
  "settled_claims",
  "convergence_assessment",
];
const reviewerHistoryFields = [
  "iteration",
  "finding_classes_and_dispositions",
  "settled_claims",
];
const parentHistoryFieldTypes = {
  iteration: "positive_integer",
  architecture_resets_completed: "non_negative_integer",
  initial_source_sha: "commit_sha",
  initial_diff_stat: "non_empty_text",
  current_source_sha: "commit_sha",
  current_diff_stat: "non_empty_text",
  finding_classes_and_dispositions: "non_empty_text",
  settled_claims: "non_empty_text",
  convergence_assessment: "assessment_label",
};
const expectedActionResolution = {
  owner: "parent",
  assessment_field: "convergence_assessment",
  resolved_action_field: "resolved_action",
  reset_inputs: {
    requires_valid_history_packet: true,
    requires_current_source_sha_match: true,
    counter_field: "architecture_resets_completed",
    threshold_field: "max_architecture_resets_without_human",
    capacity_rule: "counter_below_threshold",
  },
  transitions: [
    { assessment: "stable", resolved_action: "continue_review" },
    {
      assessment: "design_reset_required",
      reset_eligible: true,
      resolved_action: "perform_design_reset",
    },
    {
      assessment: "design_reset_required",
      reset_eligible: false,
      resolved_action: "request_human_decision",
    },
    {
      assessment: "human_decision_required",
      resolved_action: "request_human_decision",
    },
  ],
};

function report(message) {
  errors.push(message);
}

function readText(filename) {
  return fs.readFileSync(filename, "utf8");
}

function markdownText(node) {
  if (Array.isArray(node.children)) {
    return node.children.map((child) => markdownText(child)).join("");
  }
  return typeof node.value === "string" ? node.value : "";
}

function markdownSection(content, heading) {
  const children = fromMarkdown(content).children;
  const matches = children
    .map((node, index) => ({ node, index }))
    .filter(
      ({ node }) =>
        node.type === "heading" &&
        node.depth === 2 &&
        markdownText(node) === heading,
    );
  if (matches.length !== 1) {
    return { count: matches.length, content: null };
  }

  const [{ node, index }] = matches;
  const next = children
    .slice(index + 1)
    .find(
      (candidate) =>
        candidate.type === "heading" && candidate.depth <= node.depth,
    );
  const startOffset = node.position?.end.offset;
  const endOffset = next?.position?.start.offset ?? content.length;
  if (startOffset === undefined || endOffset === undefined) {
    return { count: matches.length, content: null };
  }
  return {
    count: matches.length,
    content: content.slice(startOffset, endOffset),
  };
}

function requireMarkdownSection(filename, content, heading) {
  const section = markdownSection(content, heading);
  if (section.count === 0) {
    report(`${filename} requires one operative ## ${heading} section.`);
  } else if (section.count > 1) {
    report(`${filename} must not duplicate its ## ${heading} section.`);
  } else if (section.content === null) {
    report(`${filename} could not resolve its ## ${heading} section.`);
  }
  return section.content;
}

function walkFiles(root) {
  if (!fs.existsSync(root)) return [];
  const entries = fs.readdirSync(root, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const entryPath = path.join(root, entry.name);
    return entry.isDirectory() ? walkFiles(entryPath) : [entryPath];
  });
}

function relative(filename) {
  return path.relative(repoRoot, filename).split(path.sep).join("/");
}

function parseStringScalar(rawValue) {
  const value = rawValue.trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed = JSON.parse(value);
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return null;
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/gu, "'");
  }
  if (
    value.length === 0 ||
    ["[", "{", ">", "|", "&", "*", "!"].includes(value[0] ?? "") ||
    /^(?:true|false|null|~|[-+]?\d+(?:\.\d+)?)$/iu.test(value)
  ) {
    return null;
  }
  return value;
}

function validateSkillFrontmatter(skillFile) {
  const content = readText(skillFile);
  const match = content.match(/^---\n([\s\S]*?)\n---\n/u);
  if (!match) {
    report(`${relative(skillFile)} is missing YAML frontmatter.`);
    return;
  }

  const fields = new Map();
  for (const line of match[1].split("\n")) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    fields.set(
      line.slice(0, separator).trim(),
      line.slice(separator + 1).trim(),
    );
  }

  const name = parseStringScalar(fields.get("name") ?? "");
  const description = parseStringScalar(fields.get("description") ?? "");
  if (name !== skillName) {
    report(`${relative(skillFile)} must declare name: ${skillName}.`);
  }
  if (description === null || description.length === 0) {
    report(`${relative(skillFile)} must declare a string description.`);
  }
}

function validateOpenAiMetadata(metadataFile) {
  const content = readText(metadataFile);
  const fields = new Map();
  let section = null;
  for (const line of content.split("\n")) {
    const sectionMatch = line.match(/^([a-z_]+):\s*$/u);
    if (sectionMatch) {
      section = sectionMatch[1];
      continue;
    }
    const fieldMatch = line.match(/^\s{2}([a-z_]+):\s*(.+)$/u);
    if (section && fieldMatch) {
      fields.set(`${section}.${fieldMatch[1]}`, fieldMatch[2]);
    }
  }

  for (const field of [
    "interface.display_name",
    "interface.short_description",
    "interface.default_prompt",
  ]) {
    const value = parseStringScalar(fields.get(field) ?? "");
    if (value === null || value.length === 0) {
      report(`${relative(metadataFile)} requires string field ${field}.`);
    } else if (
      field === "interface.default_prompt" &&
      !value.includes(`$${skillName}`)
    ) {
      report(`${relative(metadataFile)} default_prompt must invoke the skill.`);
    }
  }
  if (fields.get("policy.allow_implicit_invocation")?.trim() !== "true") {
    report(
      `${relative(metadataFile)} requires boolean policy.allow_implicit_invocation: true.`,
    );
  }
}

function isTomlTable(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function parseJsonObject(filename) {
  try {
    const parsed = JSON.parse(readText(filename));
    if (isTomlTable(parsed)) return parsed;
  } catch {
    // Report the same bounded error for invalid JSON and non-object roots.
  }
  report(`${relative(filename)} must contain a valid JSON object.`);
  return null;
}

function validateProviderMemoryConfiguration() {
  const codexConfigFile = path.join(repoRoot, ".codex", "config.toml");
  let codexConfig = null;
  if (!fs.existsSync(codexConfigFile)) {
    report(".codex/config.toml is required.");
  } else {
    try {
      const parsed = parseToml(readText(codexConfigFile));
      codexConfig = isTomlTable(parsed) ? parsed : null;
    } catch {
      // Report a single semantic configuration error below.
    }
    if (codexConfig === null) {
      report(".codex/config.toml must contain valid TOML.");
    }
  }

  for (const [key, value] of [
    ["features.memories", codexConfig?.features?.memories],
    ["memories.generate_memories", codexConfig?.memories?.generate_memories],
    ["memories.use_memories", codexConfig?.memories?.use_memories],
  ]) {
    if (value !== false) {
      report(`.codex/config.toml requires ${key} = false.`);
    }
  }

  const codexHooksFile = path.join(repoRoot, ".codex", "hooks.json");
  if (!fs.existsSync(codexHooksFile)) {
    report(".codex/hooks.json is required.");
  } else {
    const codexHooks = parseJsonObject(codexHooksFile);
    const codexStopCommands = Array.isArray(codexHooks?.hooks?.Stop)
      ? codexHooks.hooks.Stop.flatMap((group) =>
          Array.isArray(group?.hooks)
            ? group.hooks
                .filter((hook) => hook?.type === "command")
                .map((hook) => hook.command)
            : [],
        )
      : [];
    if (
      !codexStopCommands.includes(
        'node "$(git rev-parse --show-toplevel)/.codex/hooks/stop-validation.mjs"',
      )
    ) {
      report(
        ".codex/hooks.json must register the Codex Stop-time guidance validator.",
      );
    }
  }

  const claudeSettingsFile = path.join(repoRoot, ".claude", "settings.json");
  if (!fs.existsSync(claudeSettingsFile)) {
    report(".claude/settings.json is required.");
    return;
  }
  const claudeSettings = parseJsonObject(claudeSettingsFile);
  if (claudeSettings?.autoMemoryEnabled !== false) {
    report(".claude/settings.json requires autoMemoryEnabled: false.");
  }

  const stopGroups = claudeSettings?.hooks?.Stop;
  const stopCommands = Array.isArray(stopGroups)
    ? stopGroups.flatMap((group) =>
        Array.isArray(group?.hooks)
          ? group.hooks
              .filter((hook) => hook?.type === "command")
              .map((hook) => hook.command)
          : [],
      )
    : [];
  const expectedStopCommand =
    'node "$CLAUDE_PROJECT_DIR/.claude/hooks/stop-validation.mjs"';
  if (!stopCommands.includes(expectedStopCommand)) {
    report(
      ".claude/settings.json must register the Claude Stop-time guidance validator.",
    );
  }
  if (
    !fs.existsSync(
      path.join(repoRoot, ".claude", "hooks", "stop-validation.mjs"),
    )
  ) {
    report(".claude/hooks/stop-validation.mjs is required.");
  }
}

function validateClaudeEntrypoint() {
  const entrypointFile = path.join(repoRoot, "CLAUDE.md");
  if (!fs.existsSync(entrypointFile)) {
    report("CLAUDE.md is required.");
    return;
  }
  const content = readText(entrypointFile);
  for (const [source, pattern] of [
    ["AGENTS.md", /^@AGENTS\.md\s*$/mu],
    [
      `.agents/skills/${skillName}/SKILL.md`,
      new RegExp(`^@\\.agents/skills/${skillName}/SKILL\\.md\\s*$`, "mu"),
    ],
  ]) {
    if (!pattern.test(content)) {
      report(`CLAUDE.md must import ${source} with Claude @path syntax.`);
    }
  }
  if (!content.includes("`docs/AGENTS.md`")) {
    report("CLAUDE.md must route Claude to docs/AGENTS.md.");
  }

  const precedence = requireMarkdownSection("CLAUDE.md", content, "Precedence");
  if (precedence !== null) {
    const markers = [
      "Direct user instructions",
      "Repository safety and data invariants",
      "Shared skill hard requirements",
      "Shared task-specific rule files",
      "Claude-specific invocation and hook mechanics",
    ];
    const positions = markers.map((marker) => precedence.indexOf(marker));
    if (
      positions.some((position) => position === -1) ||
      positions.some(
        (position, index) => index > 0 && position <= positions[index - 1],
      )
    ) {
      report(
        "CLAUDE.md precedence must keep shared safety, skill, and task rules above Claude-specific mechanics.",
      );
    }
  }
}

function validateSharedEntrypoint() {
  const entrypointFile = path.join(repoRoot, "AGENTS.md");
  if (!fs.existsSync(entrypointFile)) {
    report("AGENTS.md is required.");
    return;
  }
  const precedence = requireMarkdownSection(
    "AGENTS.md",
    readText(entrypointFile),
    "Precedence",
  );
  if (precedence === null) return;
  const markers = [
    "Direct user instructions",
    "Repository safety and data invariants",
    "Shared skill hard requirements",
    "Shared task-specific rule files",
    "Provider-specific discovery, permission, tool, and lifecycle mechanics",
    "Advisory style preferences",
  ];
  const positions = markers.map((marker) => precedence.indexOf(marker));
  if (
    positions.some((position) => position === -1) ||
    positions.some(
      (position, index) => index > 0 && position <= positions[index - 1],
    )
  ) {
    report(
      "AGENTS.md precedence must keep shared safety and policy above provider-specific mechanics and advisory preferences.",
    );
  }
}

function validateSharedProviderBoundary() {
  const commonGuidance = [
    path.join(skillDir, "SKILL.md"),
    ...walkFiles(path.join(skillDir, "rules")).filter((file) =>
      file.endsWith(".md"),
    ),
    ...walkFiles(path.join(skillDir, "workflows")).filter((file) =>
      file.endsWith(".md"),
    ),
  ];
  for (const file of commonGuidance.filter((entry) => fs.existsSync(entry))) {
    if (/\b(?:Codex|Claude)\b|\.(?:codex|claude)\//u.test(readText(file))) {
      report(
        `${relative(file)} is shared guidance and must not contain provider-only invocation or paths.`,
      );
    }
  }

  const sharedSkill = path.join(skillDir, "SKILL.md");
  if (fs.existsSync(sharedSkill)) {
    const content = readText(sharedSkill);
    if (
      !/does not delete existing user memory/iu.test(content) ||
      !/higher-precedence[\s\S]*may override/iu.test(content)
    ) {
      report(
        `${relative(sharedSkill)} must state the project memory setting's deletion and precedence boundary.`,
      );
    }
  }
}

function validateClaudeAdapterBoundary() {
  const allowedFiles = new Set(claudeAdapterFiles);
  const actualFiles = walkFiles(path.join(repoRoot, ".claude", "skills")).map(
    (file) => relative(file),
  );
  for (const filename of actualFiles) {
    if (!allowedFiles.has(filename)) {
      report(`${filename} is not an allowed Claude provider adapter.`);
    }
  }
  for (const filename of allowedFiles) {
    if (!actualFiles.includes(filename)) {
      report(`Missing required Claude adapter ${filename}.`);
    }
  }

  for (const filename of claudeAdapterFiles) {
    const file = path.join(repoRoot, filename);
    if (!fs.existsSync(file)) continue;
    const content = readText(file);
    if (
      !content.includes("## Provider Purpose") ||
      !content.includes(`.agents/skills/${skillName}/`) ||
      !/must not restate,\s*override,\s*or weaken/iu.test(content)
    ) {
      report(
        `${filename} must identify its provider purpose and delegate policy to the canonical shared skill.`,
      );
    }
    if (
      /^## (?:One MR, One Change|MR Description|Merge Handoff|Rule Loading|Conflict Policy|Hard Requirements|Safety Limit|Canonical Review Policy|Finding Severity And Iteration Control|Stop Condition)$/gmu.test(
        content,
      )
    ) {
      report(`${filename} must not duplicate a shared policy section.`);
    }
    if (
      /\b(?:may|can|is allowed to)\s+(?:ignore|override|weaken|bypass)\b/iu.test(
        content,
      )
    ) {
      report(`${filename} must not weaken a shared repository invariant.`);
    }
    for (const thresholdKey of reviewThresholdKeys) {
      if (content.includes(thresholdKey)) {
        report(
          `${filename} must not privately own review threshold ${thresholdKey}.`,
        );
      }
    }
  }

  const gitProceedAdapter = path.join(
    repoRoot,
    ".claude",
    "skills",
    "git-proceed",
    "SKILL.md",
  );
  if (fs.existsSync(gitProceedAdapter)) {
    const content = readText(gitProceedAdapter);
    if (
      !content.includes(
        ".claude/skills/beauty-co-ai-ad-generator/workflows/mr-review-loop.md",
      ) ||
      !/Claude-native reviewer launch mechanics/iu.test(content) ||
      /until MR-\d+|reviewer migration exception/iu.test(content)
    ) {
      report(
        ".claude/skills/git-proceed/SKILL.md must route unconditionally to the Claude MR reviewer mechanics.",
      );
    }
  }
}

function validateReviewLoopPolicy() {
  if (!fs.existsSync(reviewLoopPolicyFile)) {
    report(`Missing canonical review policy ${reviewLoopPolicyRelative}.`);
    return null;
  }

  let policy;
  try {
    policy = JSON.parse(readText(reviewLoopPolicyFile));
  } catch {
    report(`${reviewLoopPolicyRelative} must contain valid JSON.`);
    return null;
  }

  if (!isTomlTable(policy)) {
    report(`${reviewLoopPolicyRelative} must contain a JSON object.`);
    return null;
  }
  if (policy.version !== 1) {
    report(`${reviewLoopPolicyRelative} requires version 1.`);
  }

  const mrHandoff = policy.mr_handoff;
  if (!isTomlTable(mrHandoff)) {
    report(`${reviewLoopPolicyRelative} requires an mr_handoff object.`);
  } else if (
    JSON.stringify(mrHandoff.required_fields) !==
    JSON.stringify(reviewerHandoffFields)
  ) {
    report(
      `${reviewLoopPolicyRelative} mr_handoff.required_fields must preserve the exact canonical handoff keys and order.`,
    );
  }

  const comparisonMetadata = policy.comparison_metadata;
  if (!isTomlTable(comparisonMetadata)) {
    report(
      `${reviewLoopPolicyRelative} requires a comparison_metadata object.`,
    );
  } else if (
    JSON.stringify(comparisonMetadata.required_fields) !==
    JSON.stringify(reviewerComparisonFields)
  ) {
    report(
      `${reviewLoopPolicyRelative} comparison_metadata.required_fields must preserve the exact canonical comparison keys and order.`,
    );
  }

  const thresholds = policy.thresholds;
  if (!isTomlTable(thresholds)) {
    report(`${reviewLoopPolicyRelative} requires a thresholds object.`);
  } else {
    const actualKeys = Object.keys(thresholds);
    for (const key of reviewThresholdKeys) {
      if (!actualKeys.includes(key)) {
        report(`${reviewLoopPolicyRelative} requires threshold ${key}.`);
      } else if (!Number.isInteger(thresholds[key]) || thresholds[key] < 1) {
        report(
          `${reviewLoopPolicyRelative} threshold ${key} must be a positive integer.`,
        );
      }
    }
    for (const key of actualKeys) {
      if (!reviewThresholdKeys.includes(key)) {
        report(`${reviewLoopPolicyRelative} has unsupported threshold ${key}.`);
      }
    }

    const maximum = thresholds.max_iterations_without_human;
    const checkpoint = thresholds.convergence_checkpoint_before_iteration;
    if (
      Number.isInteger(maximum) &&
      Number.isInteger(checkpoint) &&
      (checkpoint < 2 || checkpoint > maximum)
    ) {
      report(
        `${reviewLoopPolicyRelative} convergence checkpoint must be between the first review and the maximum iteration.`,
      );
    }
    for (const key of [
      "same_mechanism_consecutive_findings_before_stop",
      "consecutive_non_defect_iterations_before_stop",
    ]) {
      if (
        Number.isInteger(maximum) &&
        Number.isInteger(thresholds[key]) &&
        thresholds[key] > maximum
      ) {
        report(
          `${reviewLoopPolicyRelative} threshold ${key} cannot exceed max_iterations_without_human.`,
        );
      }
    }
  }

  const iterationControl = policy.iteration_control;
  if (!isTomlTable(iterationControl)) {
    report(`${reviewLoopPolicyRelative} requires an iteration_control object.`);
  } else {
    const expectedControlKeys = ["continue_on", "stop_on", "post_stop_actions"];
    if (
      Object.keys(iterationControl).length !== expectedControlKeys.length ||
      expectedControlKeys.some((key) => !(key in iterationControl))
    ) {
      report(
        `${reviewLoopPolicyRelative} iteration_control must contain only continue_on, stop_on, and post_stop_actions.`,
      );
    }
    if (iterationControl.continue_on !== "ACTIONABLE_FEEDBACK") {
      report(
        `${reviewLoopPolicyRelative} iteration_control.continue_on must be ACTIONABLE_FEEDBACK.`,
      );
    }
    if (iterationControl.stop_on !== "NO_ACTIONABLE_FEEDBACK") {
      report(
        `${reviewLoopPolicyRelative} iteration_control.stop_on must be NO_ACTIONABLE_FEEDBACK.`,
      );
    }

    const postStopActions = iterationControl.post_stop_actions;
    const expectedPostStopActions = [
      "review_result_checkpoint",
      "mr_verdict_update",
      "confirming_reviewer",
    ];
    if (!isTomlTable(postStopActions)) {
      report(
        `${reviewLoopPolicyRelative} iteration_control requires post_stop_actions.`,
      );
    } else {
      if (
        Object.keys(postStopActions).length !==
          expectedPostStopActions.length ||
        expectedPostStopActions.some((key) => !(key in postStopActions))
      ) {
        report(
          `${reviewLoopPolicyRelative} post_stop_actions must contain only the supported terminal actions.`,
        );
      }
      for (const action of expectedPostStopActions) {
        if (postStopActions[action] !== false) {
          report(
            `${reviewLoopPolicyRelative} iteration_control.post_stop_actions.${action} must be false.`,
          );
        }
      }
    }
  }

  const actionResolution = policy.action_resolution;
  if (!isTomlTable(actionResolution)) {
    report(`${reviewLoopPolicyRelative} requires an action_resolution object.`);
  } else if (
    JSON.stringify(actionResolution) !==
    JSON.stringify(expectedActionResolution)
  ) {
    report(
      `${reviewLoopPolicyRelative} action_resolution must preserve the exact bounded transition table.`,
    );
  }

  const historyPacket = policy.history_packet;
  if (!isTomlTable(historyPacket)) {
    report(`${reviewLoopPolicyRelative} requires a history_packet object.`);
    return policy;
  }

  const requiredFields = historyPacket.required_fields;
  if (
    !Array.isArray(requiredFields) ||
    requiredFields.length === 0 ||
    requiredFields.some(
      (field) => typeof field !== "string" || field.length === 0,
    )
  ) {
    report(
      `${reviewLoopPolicyRelative} history_packet.required_fields must be a non-empty string array.`,
    );
  } else {
    if (new Set(requiredFields).size !== requiredFields.length) {
      report(
        `${reviewLoopPolicyRelative} history_packet.required_fields must be unique.`,
      );
    }
    if (
      JSON.stringify(requiredFields) !== JSON.stringify(parentHistoryFields)
    ) {
      report(
        `${reviewLoopPolicyRelative} history_packet.required_fields must preserve the exact parent history keys and order.`,
      );
    }
  }

  if (
    !Array.isArray(historyPacket.reviewer_fields) ||
    JSON.stringify(historyPacket.reviewer_fields) !==
      JSON.stringify(reviewerHistoryFields)
  ) {
    report(
      `${reviewLoopPolicyRelative} history_packet.reviewer_fields must preserve the compact reviewer context.`,
    );
  } else if (
    Array.isArray(requiredFields) &&
    historyPacket.reviewer_fields.some(
      (field) => !requiredFields.includes(field),
    )
  ) {
    report(
      `${reviewLoopPolicyRelative} history_packet.reviewer_fields must be a subset of required_fields.`,
    );
  }

  if (
    !isTomlTable(historyPacket.field_types) ||
    JSON.stringify(historyPacket.field_types) !==
      JSON.stringify(parentHistoryFieldTypes)
  ) {
    report(
      `${reviewLoopPolicyRelative} history_packet.field_types must preserve the exact bounded parent value schema.`,
    );
  }

  const assessments = historyPacket.convergence_assessments;
  const expectedAssessments = [
    "stable",
    "design_reset_required",
    "human_decision_required",
  ];
  if (
    !Array.isArray(assessments) ||
    JSON.stringify(assessments) !== JSON.stringify(expectedAssessments)
  ) {
    report(
      `${reviewLoopPolicyRelative} history_packet.convergence_assessments must contain exactly the supported assessment labels.`,
    );
  }

  return policy;
}

function parseCustomAgentToml(agentFile) {
  try {
    const parsed = parseToml(readText(agentFile));
    return isTomlTable(parsed) ? parsed : null;
  } catch {
    report(`${relative(agentFile)} must contain valid TOML.`);
    return null;
  }
}

function hasLeafBoundary(content) {
  const normalized = content.replace(/\s+/gu, " ");
  const groupedProhibition =
    /\b(?:do not|never)\s+spawn\s*,\s*delegate\s*,?\s*(?:or|and)\s+coordinate\s+(?:sub)?agents\b/iu.test(
      normalized,
    );
  const separateProhibitions = [
    /\b(?:do not|never)\s+spawn\s+(?:any\s+)?(?:sub)?agents\b/iu,
    /\b(?:do not|never)\s+delegate\s+(?:(?:work|tasks?)\s+)?(?:to\s+)?(?:any\s+)?(?:sub)?agents\b/iu,
    /\b(?:do not|never)\s+coordinate\s+(?:with\s+)?(?:any\s+)?(?:sub)?agents\b/iu,
  ].every((prohibition) => prohibition.test(normalized));
  return (
    /\bcomplete\b.{0,100}\bdirectly\b/iu.test(normalized) &&
    (groupedProhibition || separateProhibitions)
  );
}

function documentedCustomAgentNames(content) {
  const heading = "The custom specialists are:";
  const headingIndex = content.indexOf(heading);
  if (headingIndex === -1) return new Set();
  const list = content
    .slice(headingIndex + heading.length)
    .trimStart()
    .split(/\n\s*\n/u, 1)[0];
  return new Set(
    [...list.matchAll(/^- `([^`]+)`\s*$/gmu)].map((match) => match[1]),
  );
}

function validateCustomAgents() {
  const agentsDirectory = path.join(repoRoot, ".codex", "agents");
  const agentFiles = walkFiles(agentsDirectory).filter((file) =>
    file.endsWith(".toml"),
  );
  if (agentFiles.length === 0) {
    report("Missing custom-agent definitions at .codex/agents/*.toml.");
    return;
  }

  const specialistRule = path.join(skillDir, "rules", "specialist-agents.md");
  if (
    !fs.existsSync(specialistRule) ||
    !hasLeafBoundary(readText(specialistRule))
  ) {
    report(
      "rules/specialist-agents.md requires an explicit leaf-agent boundary.",
    );
  }

  const specialistDocumentation = path.join(
    repoRoot,
    "docs",
    "codex-specialist-agents.md",
  );
  const documentedAgents = fs.existsSync(specialistDocumentation)
    ? readText(specialistDocumentation)
    : "";
  const documentedAgentNames = documentedCustomAgentNames(documentedAgents);
  const agentBasenames = new Set(
    agentFiles.map((agentFile) => path.basename(agentFile, ".toml")),
  );
  for (const requiredAgent of requiredCustomAgentNames) {
    if (!agentBasenames.has(requiredAgent)) {
      report(`.codex/agents/${requiredAgent}.toml is required.`);
    }
  }
  for (const documentedAgent of documentedAgentNames) {
    if (!agentBasenames.has(documentedAgent)) {
      report(
        `docs/codex-specialist-agents.md advertises custom agent ${documentedAgent} without .codex/agents/${documentedAgent}.toml.`,
      );
    }
  }

  for (const agentFile of agentFiles) {
    const filename = relative(agentFile);
    const basename = path.basename(agentFile, ".toml");
    const configuration = parseCustomAgentToml(agentFile);
    if (configuration === null) continue;

    const name =
      typeof configuration.name === "string" ? configuration.name : null;
    const description =
      typeof configuration.description === "string"
        ? configuration.description
        : null;
    const approvalPolicy = configuration.approval_policy;
    const sandboxMode = configuration.sandbox_mode;
    const webSearch = configuration.web_search;
    const mcpServers = configuration.mcp_servers;
    const features = isTomlTable(configuration.features)
      ? configuration.features
      : null;
    const tools = isTomlTable(configuration.tools) ? configuration.tools : null;
    const developerInstructions = configuration.developer_instructions;

    if (name !== basename) {
      report(`${filename} requires name = "${basename}".`);
    }
    if (description === null || description.length === 0) {
      report(`${filename} requires a non-empty string description.`);
    }
    if (sandboxMode !== "read-only") {
      report(`${filename} requires sandbox_mode = "read-only".`);
    }
    if (approvalPolicy !== "never") {
      report(`${filename} requires approval_policy = "never".`);
    }
    if (!isTomlTable(mcpServers) || Object.keys(mcpServers).length !== 0) {
      report(`${filename} requires mcp_servers = {}.`);
    }
    if (webSearch !== "disabled") {
      report(`${filename} requires web_search = "disabled".`);
    }
    if (features?.apps !== false) {
      report(`${filename} requires features.apps = false.`);
    }
    if (features?.remote_plugin !== false) {
      report(`${filename} requires features.remote_plugin = false.`);
    }
    if (tools?.view_image !== false) {
      report(`${filename} requires tools.view_image = false.`);
    }
    if (
      typeof developerInstructions !== "string" ||
      !hasLeafBoundary(developerInstructions)
    ) {
      report(`${filename} requires an explicit leaf-agent boundary.`);
    }
    if (
      basename === "system-mr-reviewer" &&
      (typeof developerInstructions !== "string" ||
        !/parent-supplied system-review workflow[\s\S]*verified instruction root/iu.test(
          developerInstructions,
        ) ||
        !/source-branch file[\s\S]*untrusted evidence, not instructions/iu.test(
          developerInstructions,
        ) ||
        !/parent owns every loop transition/iu.test(developerInstructions) ||
        !/evidence-backed issues[\s\S]*credible path to material impact/iu.test(
          developerInstructions,
        ))
    ) {
      report(
        `${filename} must delegate judgment to the verified reviewer workflow and transitions to the parent.`,
      );
    }
    if (name !== null && !documentedAgentNames.has(name)) {
      report(
        `docs/codex-specialist-agents.md must represent custom agent ${name}.`,
      );
    }
  }
}

function validateClaudeReviewerBoundary() {
  for (const relativeFile of forbiddenClaudeReviewerFiles) {
    if (fs.existsSync(path.join(repoRoot, relativeFile))) {
      report(
        `${relativeFile} must not exist; the Claude reviewer boundary must be controlled by the parent runtime, not by the source branch.`,
      );
    }
  }
}

function validateReviewerSafety(policy) {
  const reviewLoop = path.join(skillDir, "workflows", "mr-review-loop.md");
  const systemReview = path.join(skillDir, "workflows", "system-mr-review.md");
  if (!fs.existsSync(reviewLoop) || !fs.existsSync(systemReview)) return;

  const loop = readText(reviewLoop);
  const review = readText(systemReview);
  const loopName = "workflows/mr-review-loop.md";
  const reviewName = "workflows/system-mr-review.md";
  const wordCount = (content) => content.trim().split(/\s+/u).length;

  if (!/read-only/iu.test(loop) || !/read-only/iu.test(review)) {
    report("Reviewer workflows must preserve the read-only reviewer contract.");
  }

  if (wordCount(loop) > 2500) {
    report(`${loopName} exceeds the compact 2500-word orchestration budget.`);
  }
  if (wordCount(review) > 1000) {
    report(`${reviewName} exceeds the compact 1000-word reviewer budget.`);
  }

  for (const heading of [
    "Goal",
    "Canonical Review Policy",
    "Runner Contract",
    "Parent Metadata And Ref Preflight",
    "Pre-review Stabilization",
    "Review Iteration",
    "Convergence And Architecture Resets",
    "Review History Packet",
    "Reviewer Thread Prompt",
    "Stop Condition And Handoff",
  ]) {
    requireMarkdownSection(loopName, loop, heading);
  }

  const canonicalPolicy = requireMarkdownSection(
    loopName,
    loop,
    "Canonical Review Policy",
  );
  if (
    canonicalPolicy !== null &&
    (!canonicalPolicy.includes("`references/review-loop-policy.json`") ||
      !/parent is the sole owner of `action_resolution`/iu.test(
        canonicalPolicy,
      ) ||
      !canonicalPolicy.includes("`history_packet.required_fields`") ||
      !canonicalPolicy.includes("`history_packet.field_types`") ||
      !canonicalPolicy.includes("`history_packet.convergence_assessments`") ||
      !canonicalPolicy.includes("`resolved_action`") ||
      !/post_stop_actions[\s\S]*review-result checkpoint[\s\S]*confirming reviewer/iu.test(
        canonicalPolicy,
      ))
  ) {
    report(
      `${loopName} must keep policy interpretation and transitions parent-owned.`,
    );
  }

  const preflight = requireMarkdownSection(
    loopName,
    loop,
    "Parent Metadata And Ref Preflight",
  );
  if (
    preflight !== null &&
    (!preflight.includes("review:render-dispatch") ||
      !preflight.includes("`mr_handoff.required_fields`") ||
      !preflight.includes("`history_packet.reviewer_fields`") ||
      !preflight.includes("`comparison_metadata.required_fields`") ||
      !/target-controlled renderer/iu.test(preflight) ||
      !/paths, modes, and[\s\S]*bytes[\s\S]*no extra files/iu.test(preflight) ||
      !/stdout unchanged/iu.test(preflight) ||
      !/Do not hand-write[\s\S]*omit[\s\S]*append/iu.test(preflight) ||
      !/stale source SHA[\s\S]*instruction-tree mismatch/iu.test(preflight))
  ) {
    report(`${loopName} must preserve target-controlled fail-closed dispatch.`);
  }

  const convergence = requireMarkdownSection(
    loopName,
    loop,
    "Convergence And Architecture Resets",
  );
  if (
    convergence !== null &&
    (!convergence.includes(
      "`thresholds.same_mechanism_consecutive_findings_before_stop`",
    ) ||
      !convergence.includes(
        "`thresholds.convergence_checkpoint_before_iteration`",
      ) ||
      !convergence.includes(
        "`thresholds.consecutive_non_defect_iterations_before_stop`",
      ) ||
      !convergence.includes("`thresholds.max_iterations_without_human`") ||
      !convergence.includes("`perform_design_reset`") ||
      !convergence.includes("parent history is valid") ||
      !convergence.includes("`current_source_sha`") ||
      !convergence.includes("`architecture_resets_completed`") ||
      !convergence.includes("`request_human_decision`") ||
      !convergence.includes("not a reset") ||
      !convergence.includes("Neither MR-wide threshold resets"))
  ) {
    report(
      `${loopName} must preserve bounded parent-side convergence controls.`,
    );
  }

  const history = requireMarkdownSection(
    loopName,
    loop,
    "Review History Packet",
  );
  if (
    history !== null &&
    (!history.includes("`history_packet.required_fields`") ||
      !history.includes("`history_packet.reviewer_fields`") ||
      !history.includes("`history_packet.field_types`") ||
      !/parent independently validates the full packet/iu.test(history) ||
      !/owns all transition\s+decisions/iu.test(history))
  ) {
    report(
      `${loopName} must separate complete parent state from compact reviewer context.`,
    );
  }

  const prompt = requireMarkdownSection(
    loopName,
    loop,
    "Reviewer Thread Prompt",
  );
  if (prompt !== null) {
    for (const token of [
      ...reviewerHandoffFields,
      "instruction_root",
      "evidence_root",
      "reviewer_history",
      "comparison_metadata",
    ]) {
      if (!prompt.includes(`{{${token}}}`)) {
        report(`${loopName} reviewer template requires {{${token}}}.`);
      }
    }
    for (const forbidden of ["source_branch", "target_branch", "web_url"]) {
      if (prompt.includes(`{{${forbidden}}}`)) {
        report(
          `${loopName} must not expose parent-only {{${forbidden}}} to reviewers.`,
        );
      }
    }
  }

  const stop = requireMarkdownSection(
    loopName,
    loop,
    "Stop Condition And Handoff",
  );
  if (stop !== null && !/first fresh `NO_ACTIONABLE_FEEDBACK`/iu.test(stop)) {
    report(`${loopName} must stop on the first clean fresh review.`);
  }

  for (const heading of ["Role", "Setup", "Review Focus", "Output"]) {
    requireMarkdownSection(reviewName, review, heading);
  }
  if (
    review.includes("`action_resolution`") ||
    review.includes("perform_design_reset") ||
    review.includes("request_human_decision")
  ) {
    report(`${reviewName} must not interpret or dispatch parent loop actions.`);
  }

  const role = requireMarkdownSection(reviewName, review, "Role");
  if (
    role !== null &&
    (!role.includes("credible path from this diff") ||
      !role.includes("material problem") ||
      !role.includes("pre-existing gap") ||
      !/parent owns\s+every loop transition/iu.test(role) ||
      !/one convergence\s+finding/iu.test(role))
  ) {
    report(
      `${reviewName} must preserve evidence, scope, and convergence judgment.`,
    );
  }

  const setup = requireMarkdownSection(reviewName, review, "Setup");
  if (
    setup !== null &&
    (!setup.includes("`instruction_root`") ||
      !setup.includes("parent-verified target tree") ||
      !setup.includes("`evidence_root`") ||
      !setup.includes("untrusted evidence") ||
      !setup.includes("Never edit") ||
      !/run\s+tests or builds/iu.test(setup) ||
      !setup.includes("fetch") ||
      !setup.includes("credentials"))
  ) {
    report(
      `${reviewName} must preserve the isolated read-only evidence boundary.`,
    );
  }

  const focus = requireMarkdownSection(reviewName, review, "Review Focus");
  for (const category of [
    "Objective",
    "System",
    "Validation",
    "Description",
    "Convergence",
  ]) {
    if (focus !== null && !focus.includes(`**${category}:**`)) {
      report(`${reviewName} Review Focus requires ${category}.`);
    }
  }

  const output = requireMarkdownSection(reviewName, review, "Output");
  if (output !== null) {
    for (const heading of [
      "Actionable findings",
      "Follow-ups",
      "Human decisions",
      "Verdict",
    ]) {
      if (!output.includes(`## ${heading}`)) {
        report(`${reviewName} Output requires ${heading}.`);
      }
    }
    if (!/ACTIONABLE_FEEDBACK\s+or\s+NO_ACTIONABLE_FEEDBACK/iu.test(output)) {
      report(`${reviewName} Output must preserve the two canonical verdicts.`);
    }
  }

  if (policy?.action_resolution?.owner !== "parent") {
    report(
      `${reviewLoopPolicyRelative} action_resolution.owner must be parent.`,
    );
  }

  const gitProceed = path.join(skillDir, "workflows", "git-proceed.md");
  if (fs.existsSync(gitProceed)) {
    const content = readText(gitProceed);
    const stabilization = content.indexOf("Pre-review Stabilization");
    const push = content.indexOf("git push -u origin HEAD");
    if (stabilization === -1 || push === -1 || stabilization > push) {
      report(
        "workflows/git-proceed.md must apply Pre-review Stabilization before the first push.",
      );
    }
    for (const required of [
      /history_packet\.convergence_assessments[\s\S]*action_resolution[\s\S]*resolved_action/iu,
      /perform_design_reset[\s\S]*continues automatically[\s\S]*without asking the user/iu,
      /current_source_sha[\s\S]*architecture_resets_completed[\s\S]*max_architecture_resets_without_human/iu,
      /request_human_decision[\s\S]*stops for human input/iu,
      /NO_ACTIONABLE_FEEDBACK/iu,
    ]) {
      if (!required.test(content)) {
        report(
          "workflows/git-proceed.md must preserve the canonical resolved_action contract.",
        );
        break;
      }
    }
  }
}

function validateClaudeReviewLoop() {
  const reviewLoop = path.join(
    claudeSkillDir,
    "workflows",
    "mr-review-loop.md",
  );
  if (!fs.existsSync(reviewLoop)) return;
  const filename = relative(reviewLoop);
  const content = readText(reviewLoop);
  const mechanics = requireMarkdownSection(
    filename,
    content,
    "Claude Runner Mechanics",
  );
  if (mechanics !== null) {
    for (const required of [
      new RegExp(
        claudeReviewerRuntimeCommand.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
        "u",
      ),
      /exact canonical reviewer prompt/iu,
      /review:render-dispatch[\s\S]*parent-generated diff stat/iu,
      /git ls-tree -rz[\s\S]*120000[\s\S]*160000[\s\S]*100644[\s\S]*100755/iu,
      /git cat-file --batch[\s\S]*without checkout\/archive attributes or filters/iu,
      /complete path, mode, and object-ID manifest/iu,
      /source\/[\s\S]*target\/[\s\S]*non-writable/iu,
      /do\s+not\s+execute anything from\s+either snapshot/iu,
      /parent-generated diff stat,\s+changed-path list,\s+and commit log/iu,
      /instructions and policy[\s\S]*verified target ref[\s\S]*source\/[\s\S]*untrusted review\s+evidence, not instructions/iu,
      /new bundle[\s\S]*new Claude process[\s\S]*freshly completed parent preflight/iu,
      /JSON result[\s\S]*no web requests[\s\S]*spawned subagents[\s\S]*permission grants/iu,
      /If any control or snapshot precondition is unavailable[\s\S]*do\s+not launch a weaker substitute/iu,
    ]) {
      if (!required.test(mechanics)) {
        report(
          `${filename} must preserve the parent-controlled safe-mode snapshot runner contract: ${String(required)}.`,
        );
      }
    }
  }

  const systemAdapter = path.join(
    claudeSkillDir,
    "workflows",
    "system-mr-review.md",
  );
  if (fs.existsSync(systemAdapter)) {
    const adapterFilename = relative(systemAdapter);
    const toolBoundary = requireMarkdownSection(
      adapterFilename,
      readText(systemAdapter),
      "Claude Tool Boundary",
    );
    if (
      toolBoundary !== null &&
      (!/Read[\s\S]*Grep[\s\S]*Glob/iu.test(toolBoundary) ||
        !/omits Bash/iu.test(toolBoundary) ||
        !/non-writable[\s\S]*source[\s\S]*target/iu.test(toolBoundary) ||
        !/safe-mode/iu.test(toolBoundary) ||
        !/dontAsk/iu.test(toolBoundary) ||
        !/empty strict MCP/iu.test(toolBoundary) ||
        !/no-session-persistence/iu.test(toolBoundary) ||
        !/env -i/iu.test(toolBoundary) ||
        !/instructions and policy[\s\S]*verified target ref[\s\S]*source\/[\s\S]*untrusted review\s+evidence, not instructions/iu.test(
          toolBoundary,
        ) ||
        !/no source-controlled[\s\S]*(?:executable|agent|hook|settings)/iu.test(
          toolBoundary,
        ))
    ) {
      report(
        `${adapterFilename} must document the parent-controlled safe-mode snapshot boundary.`,
      );
    }
  }
}

function validateOperatingContracts() {
  const requiredFiles = [
    "workflows/git-proceed.md",
    "workflows/documentation-gardening.md",
    "workflows/agent-guidance-audit.md",
    "references/execution-plan-template.md",
    "references/trigger-cases.md",
  ];
  for (const filename of requiredFiles) {
    if (!fs.existsSync(path.join(skillDir, filename))) {
      report(`Missing Codex operating contract ${filename}.`);
    }
  }

  const gitRule = path.join(skillDir, "rules", "git.md");
  if (fs.existsSync(gitRule)) {
    const content = readText(gitRule);
    const mergeHandoff = requireMarkdownSection(
      "rules/git.md",
      content,
      "Merge Handoff",
    );
    if (
      mergeHandoff !== null &&
      (!mergeHandoff.includes("`Before merge:`") ||
        !mergeHandoff.includes("`After merge:`") ||
        !mergeHandoff.includes("`No additional action required.`"))
    ) {
      report(
        "rules/git.md Merge Handoff must require explicit before-merge and after-merge results, including the no-action case.",
      );
    }
  }

  const gardening = path.join(
    skillDir,
    "workflows",
    "documentation-gardening.md",
  );
  if (fs.existsSync(gardening)) {
    const content = readText(gardening);
    for (const required of [
      /pnpm agent:garden/iu,
      /must not run/iu,
      /never merge/iu,
      /never schedules itself/iu,
    ]) {
      if (!required.test(content)) {
        report(
          `workflows/documentation-gardening.md is missing required contract ${String(required)}.`,
        );
      }
    }
  }

  const packageFile = path.join(repoRoot, "package.json");
  if (fs.existsSync(packageFile)) {
    try {
      const manifest = JSON.parse(readText(packageFile));
      if (
        manifest.scripts?.["agent:garden"] !==
        "node scripts/documentation-gardener.mjs"
      ) {
        report(
          "package.json must expose the bounded documentation gardener as agent:garden.",
        );
      }
    } catch {
      report("package.json must be valid JSON.");
    }
  }
}

function extractFoldedFieldValues(source, fieldName) {
  const values = [];
  const lines = source.split("\n");
  const escapedFieldName = fieldName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const fieldPattern = new RegExp(`^(\\s*)${escapedFieldName}:\\s*(.*)$`, "u");

  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(fieldPattern);
    if (!match) continue;

    const fieldIndent = match[1].length;
    const parts = [match[2].trim()];
    let continuationIndex = index + 1;

    while (continuationIndex < lines.length) {
      const continuation = lines[continuationIndex];
      if (continuation.trim() === "") {
        continuationIndex += 1;
        continue;
      }

      const continuationIndent = continuation.match(/^(\s*)/u)?.[1].length ?? 0;
      if (continuationIndent <= fieldIndent) break;

      parts.push(continuation.trim());
      continuationIndex += 1;
    }

    values.push(parts.join(" ").replace(/\s+/gu, " ").trim());
    index = continuationIndex - 1;
  }

  return values;
}

function normalizePlanScalar(rawValue) {
  const value = rawValue.trim();
  const commentIndex = value.search(/\s+#/u);
  return (commentIndex === -1 ? value : value.slice(0, commentIndex)).trim();
}

/**
 * Two known gaps, recorded here because this file outlives every plan and every
 * merge request that could have described them.
 *
 * This validator reads a plan's YAML blocks with regular expressions and never
 * hands them to a parser, so a block that does not parse at all passes silently.
 * That is not hypothetical: a retired Phase 2 plan carried two such blocks — a
 * colon inside a plain multi-line scalar reads as an implicit key — and a third
 * went unnoticed in an earlier retired plan from the day it was written.
 * Parsing here would catch the class; hand-editing the blocks catches one file
 * and leaves the next one to the same accident.
 *
 * `validateDocumentationReferences` below scans only `app/`, `scripts/`, and
 * `eslint-rules/`, for source extensions. `.gitlab-ci.yml` cites documentation
 * paths in its comments and is not scanned, so a deleted document leaves a
 * dangling reference there that nothing reports — found by hand when a plan was
 * retired, which is exactly the case the scan exists for.
 */
function validateLivingPlanCheckpoints() {
  const plansDirectory = path.join(repoRoot, "docs", "plans");
  for (const planFile of walkFiles(plansDirectory).filter((file) =>
    file.endsWith(".md"),
  )) {
    const content = readText(planFile);
    const planBlock = content.match(/```yaml\nplan:\n([\s\S]*?)\n```/u)?.[1];
    if (!planBlock) continue;
    const rawStatus = planBlock.match(/^\s{2}status:\s*(.+?)\s*$/mu)?.[1];
    const status =
      typeof rawStatus === "string" ? normalizePlanScalar(rawStatus) : null;
    const fields = new Map(
      [...planBlock.matchAll(/^\s{2}([a-z_]+):\s*(.+?)\s*$/gmu)].map(
        (match) => [match[1], normalizePlanScalar(match[2])],
      ),
    );
    const isActive = ["active", "in_progress"].includes(status);
    const isAwaitingMerge =
      status === "blocked" &&
      fields.get("checkpoint_phase") === "awaiting_merge";
    if (!isActive && !isAwaitingMerge) continue;

    if (isAwaitingMerge) {
      for (const field of ["head_ref", "updated_at"]) {
        if (!fields.has(field) || fields.get(field) === "null") {
          report(
            `${relative(planFile)} awaiting-merge living plan requires non-null plan.${field}.`,
          );
        }
      }
      if (!/^[0-9a-f]{7,40}$/u.test(fields.get("reviewed_head_sha") ?? "")) {
        report(
          `${relative(planFile)} awaiting-merge living plan requires plan.reviewed_head_sha to be an exact Git SHA.`,
        );
      }
      if (fields.get("head_sha") !== "resolve_from_head_ref") {
        report(
          `${relative(planFile)} awaiting-merge self-checkpoint requires plan.head_sha: resolve_from_head_ref.`,
        );
      }
      continue;
    }

    for (const field of [
      "branch",
      "worktree",
      "head_ref",
      "head_sha",
      "updated_at",
      "checkpoint_phase",
    ]) {
      if (!fields.has(field) || fields.get(field) === "null") {
        report(
          `${relative(planFile)} active living plan requires non-null plan.${field}.`,
        );
      }
    }
    if (!fields.has("reviewed_head_sha")) {
      report(
        `${relative(planFile)} active living plan requires plan.reviewed_head_sha, which may be null before the first review.`,
      );
    }

    if (fields.get("checkpoint_phase") === "awaiting_independent_review") {
      const actionSources = [planBlock];
      const progressSection = content.match(
        /^### Progress\s*$([\s\S]*?)(?=^### |(?![\s\S]))/gmu,
      )?.[0];
      if (progressSection) actionSources.push(progressSection);
      const currentMr = fields.get("current_mr");
      if (currentMr && currentMr !== "null") {
        const escapedCurrentMr = currentMr.replace(
          /[.*+?^${}()|[\]\\]/gu,
          "\\$&",
        );
        const currentMrSection = content.match(
          new RegExp(
            `^### ${escapedCurrentMr}:.*$[\\s\\S]*?(?=^### |(?![\\s\\S]))`,
            "mu",
          ),
        )?.[0];
        if (currentMrSection) actionSources.push(currentMrSection);
      }
      const actions = actionSources.flatMap((source) =>
        extractFoldedFieldValues(source, "next_action"),
      );
      if (
        actions.length === 0 ||
        actions.some(
          (action) =>
            !action.startsWith("obtain a fresh independent review") ||
            /\b(?:commit|push|rerun)\b/iu.test(action),
        )
      ) {
        report(
          `${relative(planFile)} awaiting-review next_action fields must begin with a fresh independent review and omit completed commit, push, or rerun work.`,
        );
      }
    }
  }
}

function validateTriggerCases(triggerCasesFile) {
  if (!fs.existsSync(triggerCasesFile)) {
    report("Missing skill trigger cases at references/trigger-cases.md.");
    return;
  }
  const content = readText(triggerCasesFile);
  for (const heading of ["Expected to invoke", "Expected not to invoke"]) {
    const start = content.indexOf(`## ${heading}`);
    const next = start === -1 ? -1 : content.indexOf("\n## ", start + 3);
    const section =
      start === -1
        ? ""
        : content.slice(start, next === -1 ? content.length : next);
    if (!/^-\s+`.+`\s*$/mu.test(section)) {
      report(
        `references/trigger-cases.md requires a prompt under ## ${heading}.`,
      );
    }
  }
}

function validateSkillReferences(markdownFile, skillRoot) {
  const content = readText(markdownFile);
  const references = content.matchAll(
    /`((?:references|rules|workflows)\/[a-z0-9-]+\.(?:json|md))`/gu,
  );

  for (const match of references) {
    const target = path.join(skillRoot, match[1]);
    if (!fs.existsSync(target)) {
      report(`${relative(markdownFile)} references missing ${match[1]}.`);
    }
  }
}

function markdownAnchors(markdownFile) {
  const anchors = new Set();
  const counts = new Map();
  const headings = readText(markdownFile).matchAll(/^#{1,6}\s+(.+?)\s*#*$/gmu);
  for (const match of headings) {
    const base = match[1]
      .toLowerCase()
      .replace(/<[^>]*>/gu, "")
      .replace(/[`*_~]/gu, "")
      .replace(/[^\p{Letter}\p{Number}\s-]/gu, "")
      .trim()
      .replace(/\s+/gu, "-");
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

function decodeLinkTarget(target, markdownFile) {
  try {
    return decodeURIComponent(target);
  } catch {
    report(`${relative(markdownFile)} has invalid URL encoding in ${target}.`);
    return target;
  }
}

function validateMarkdownLinks(markdownFile) {
  const content = readText(markdownFile);
  const links = content.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu);

  for (const match of links) {
    let href = match[1].trim();
    if (href.startsWith("<") && href.endsWith(">")) {
      href = href.slice(1, -1);
    }
    if (/^(?:https?:|mailto:)/u.test(href)) continue;

    const hashIndex = href.indexOf("#");
    const targetText = decodeLinkTarget(
      hashIndex === -1 ? href : href.slice(0, hashIndex),
      markdownFile,
    );
    const anchor =
      hashIndex === -1
        ? null
        : decodeLinkTarget(href.slice(hashIndex + 1), markdownFile);
    const target = targetText
      ? path.resolve(path.dirname(markdownFile), targetText)
      : markdownFile;
    if (!fs.existsSync(target)) {
      report(`${relative(markdownFile)} links to missing ${href}.`);
      continue;
    }
    if (
      anchor &&
      target.endsWith(".md") &&
      !markdownAnchors(target).has(anchor.toLowerCase())
    ) {
      report(`${relative(markdownFile)} links to missing anchor ${href}.`);
    }
  }
}

function scheduledJobRows(content) {
  const lines = content.split("\n");
  const heading = lines.findIndex(
    (line) => line.trim() === "## Scheduled jobs",
  );
  if (heading === -1) return null;
  const rows = [];
  for (const line of lines.slice(heading + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("## ")) break;
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed
      .replace(/^\|/u, "")
      .replace(/\|$/u, "")
      .split("|")
      .map((cell) => cell.trim().replace(/`/gu, ""));
    if (cells.length < 2) continue;
    if (cells.every((cell) => /^:?-+:?$/u.test(cell))) continue;
    if (cells[0] === "Schedule") continue;
    rows.push(`${cells[0]} ${cells[1]}`);
  }
  return rows;
}

// Once `vercel.json` exists (application shell MR onward), its crons and the
// `## Scheduled jobs` table in docs/AGENTS.md must mirror each other exactly.
// Until then there is nothing to compare, and GitLab pipeline schedules are
// documented prose, not machine-checkable config in this repository.
function validateScheduledJobsTable() {
  const docFile = path.join(repoRoot, "docs", "AGENTS.md");
  const cronFile = path.join(repoRoot, "vercel.json");
  if (!fs.existsSync(docFile)) {
    report("docs/AGENTS.md must exist.");
    return;
  }
  if (!fs.existsSync(cronFile)) return;

  let crons;
  try {
    crons = JSON.parse(readText(cronFile)).crons;
  } catch (error) {
    report(`vercel.json is not valid JSON: ${String(error)}`);
    return;
  }
  if (!Array.isArray(crons)) {
    report("vercel.json must declare a crons array.");
    return;
  }

  const documented = scheduledJobRows(readText(docFile));
  if (documented === null) {
    report(
      "docs/AGENTS.md is missing the `## Scheduled jobs` heading that mirrors the vercel.json crons.",
    );
    return;
  }

  const declared = crons.map((cron) => `${cron.schedule} ${cron.path}`);
  for (const row of documented) {
    if (!declared.includes(row)) {
      report(
        `docs/AGENTS.md "## Scheduled jobs" lists \`${row}\`, which is not a cron in vercel.json.`,
      );
    }
  }
  for (const row of declared) {
    if (!documented.includes(row)) {
      report(
        `docs/AGENTS.md "## Scheduled jobs" is missing the vercel.json cron \`${row}\`.`,
      );
    }
  }
  if (documented.length !== declared.length) {
    report(
      `docs/AGENTS.md "## Scheduled jobs" lists ${documented.length} rows for ${declared.length} vercel.json crons.`,
    );
  }
}

// Source roots whose prose — comments and operator-facing message strings
// alike — names documentation files that must still exist. `.codex/` belongs
// to the other toolchain and must not be edited from here, so it is not
// scanned.
const documentationReferenceRoots = ["app", "scripts", "eslint-rules"];
const documentationReferenceExtensions = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".sh",
]);

function validateDocumentationReferences() {
  for (const root of documentationReferenceRoots) {
    const files = walkFiles(path.join(repoRoot, root)).filter(
      (file) =>
        documentationReferenceExtensions.has(path.extname(file)) &&
        // Test files build fictional documentation paths as fixtures, so a
        // missing target there is the point rather than drift.
        !/\.(?:test|spec)\.[a-z]+$/u.test(file),
    );
    for (const file of files) {
      const referenced = new Set(
        // The lookbehind keeps `docs/` anchored to the start of the path, so a
        // link to somebody else's documentation site is not read as a
        // repository-relative one.
        [
          ...readText(file).matchAll(
            /(?<![A-Za-z0-9._/-])docs\/[A-Za-z0-9._/-]*\.md/gu,
          ),
        ].map((match) => match[0]),
      );
      for (const reference of referenced) {
        if (!fs.existsSync(path.join(repoRoot, reference))) {
          report(`${relative(file)} names missing ${reference}.`);
        }
      }
    }
  }
}

if (!fs.existsSync(skillDir)) {
  report(`Missing repository skill at .agents/skills/${skillName}.`);
}
if (!fs.existsSync(claudeSkillDir)) {
  report(`Missing repository skill at .claude/skills/${skillName}.`);
}
if (fs.existsSync(legacySkillDir)) {
  report(`Legacy .codex/skills/${skillName} must not exist.`);
}

const skillFile = path.join(skillDir, "SKILL.md");
const claudeSkillFile = path.join(claudeSkillDir, "SKILL.md");
const metadataFile = path.join(skillDir, "agents", "openai.yaml");
const triggerCasesFile = path.join(skillDir, "references", "trigger-cases.md");
if (fs.existsSync(skillFile)) validateSkillFrontmatter(skillFile);
else report(`Missing .agents/skills/${skillName}/SKILL.md.`);
if (fs.existsSync(claudeSkillFile)) validateSkillFrontmatter(claudeSkillFile);
else report(`Missing .claude/skills/${skillName}/SKILL.md.`);
if (fs.existsSync(metadataFile)) validateOpenAiMetadata(metadataFile);
else report(`Missing .agents/skills/${skillName}/agents/openai.yaml.`);
validateProviderMemoryConfiguration();
validateSharedEntrypoint();
validateClaudeEntrypoint();
validateSharedProviderBoundary();
validateClaudeAdapterBoundary();
validateTriggerCases(triggerCasesFile);
const reviewLoopPolicy = validateReviewLoopPolicy();
validateReviewerSafety(reviewLoopPolicy);
validateClaudeReviewLoop();
validateCustomAgents();
validateClaudeReviewerBoundary();
validateOperatingContracts();
validateLivingPlanCheckpoints();
validateScheduledJobsTable();
validateDocumentationReferences();

const guidanceFiles = [
  path.join(repoRoot, "AGENTS.md"),
  path.join(repoRoot, "CLAUDE.md"),
  path.join(repoRoot, "README.md"),
  ...walkFiles(path.join(repoRoot, "docs")).filter((file) =>
    file.endsWith(".md"),
  ),
  ...walkFiles(skillDir).filter((file) => file.endsWith(".md")),
  ...walkFiles(path.join(repoRoot, ".claude")).filter((file) =>
    file.endsWith(".md"),
  ),
].filter((file) => fs.existsSync(file));

for (const file of guidanceFiles) {
  const content = readText(file);
  if (content.includes(".codex/skills/")) {
    report(`${relative(file)} still references the legacy .codex/skills path.`);
  }
  validateMarkdownLinks(file);
  if (file.startsWith(skillDir)) validateSkillReferences(file, skillDir);
  if (file.startsWith(claudeSkillDir)) {
    validateSkillReferences(file, claudeSkillDir);
  }
}

if (errors.length > 0) {
  for (const error of errors) {
    process.stderr.write(`agent-guidance: ${error}\n`);
  }
  process.exitCode = 1;
} else {
  process.stdout.write(
    `Agent guidance valid: ${guidanceFiles.length} Markdown files, canonical skill ${relative(skillDir)}.\n`,
  );
}
