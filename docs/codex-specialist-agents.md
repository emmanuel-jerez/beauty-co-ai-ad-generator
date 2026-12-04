# Cross-provider specialist agents

Project-scoped specialists use provider-native isolation while consuming one
shared review policy and workflow. Codex discovers its TOML definition under
`.codex/agents/`. Claude Code cannot safely execute a reviewer definition or
hook from the source branch before that branch has been reviewed, so its parent
runner instead starts a clean safe-mode process over immutable source and target
snapshots. `pnpm agent:check` requires both provider adapters and fails when
either one weakens the shared leaf, read-only, no-secret, or no-network
contract.

The custom specialists are:

- `system-mr-reviewer`

When Codex starts a named project specialist, use a context-minimized fork.
The installed Codex client rejects an explicit custom agent type on a
full-history fork because that fork inherits the parent agent type.

## `system-mr-reviewer`

An independent system-level GitLab MR reviewer. For either provider, the parent
agent follows the
parent metadata and ref preflight in
`.agents/skills/beauty-co-ai-ad-generator/workflows/mr-review-loop.md`, hands
the specialist the reviewer-relevant MR intent and fetched refs, and treats the
returned structured review as evidence. After the first iteration, the parent supplies
only the prior finding classes, their dispositions, and settled claims needed
to recognize repeats. Loop counters, source validation, convergence
assessments, and transition decisions remain parent-owned. The specialist never
fetches, mutates Git state, calls the network, or reconstructs incomplete
evidence.

### Enforcement matrix

| Safety property                  | Codex definition                                                                     | Claude Code runner                                                                                                                                                 | Parent responsibility                                                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Leaf execution                   | The agent instructions forbid spawning, delegating, or coordinating subagents.       | `--safe-mode` disables custom agents and the explicit tool list omits `Agent`, `Task`, skills, and messaging.                                                      | Invoke only the isolated reviewer runner; never substitute a general-purpose agent.                                                                                   |
| Read-only evidence               | The runtime uses `sandbox_mode = "read-only"` over the fetched refs.                 | The reviewer receives only `Read`, `Grep`, and `Glob` over non-writable `source/` and `target/` snapshots; Bash and mutation tools do not exist in the session.    | Enumerate and materialize every regular blob from the exact refs, reject symlinks and gitlinks, verify the manifests, and perform all mutations outside the reviewer. |
| No external or credential access | Web search, MCP servers, apps, image tools, and permission escalation are disabled.  | The process starts through `env -i`; safe mode, an empty strict MCP configuration, no browser, and the explicit tool list remove checkout code and external tools. | Supply only `HOME`, `PATH`, and locale values to the runtime; do not supply credentials or ask the reviewer to retrieve missing metadata.                             |
| Permission inheritance           | `approval_policy = "never"` prevents escalation.                                     | `--permission-mode dontAsk` denies outside-root reads instead of prompting, while command-line tool controls are independent of project settings and hooks.        | Refuse to launch when the installed runtime lacks any required flag or when the result reports a permission grant, web request, or spawned subagent.                  |
| Git evidence                     | The read-only sandbox permits inspection of parent-fetched refs.                     | No Git process reaches the reviewer. It compares the two snapshots using parent-generated diff stat, changed-path, and commit-log metadata.                        | Fetch and verify both refs immediately before creating every fresh snapshot bundle.                                                                                   |
| Canonical judgment               | The definition delegates the rubric and output to the shared system-review workflow. | The safe-mode process receives that workflow from the verified target ref or a protected runtime copy; source guidance remains review evidence.                    | Validate full loop state, render compact reviewer context, and apply every transition from the shared policy.                                                         |

Claude Code 2.1.245 was the installed-version feasibility baseline for the
safe-mode runner. Dry probes confirmed that a clean environment can authenticate
through the runtime keychain, the explicit tool list permits project reads while
omitting Bash, `dontAsk` denies reads outside the working directory, and the
result records zero web requests and spawned subagents. The repository's
structural and mutation tests retain the invocation contract; a future runtime
change requires re-running those probes before changing this matrix.

The machine-readable
`.agents/skills/beauty-co-ai-ad-generator/references/review-loop-policy.json` is
the canonical source for loop thresholds, packet fields, and convergence
states. The parent validates and resolves that policy; the specialist receives
only reviewer-relevant history and never operates the loop. Markdown guidance
does not carry a second copy of numeric values.
`pnpm agent:check` parses the workflows as CommonMark and requires each policy
consumer in its unique operative level-two section, so headings inside examples
or duplicated obsolete sections cannot satisfy the contract.
Repeated findings in one mechanism trigger a design decision rather than
serial special-case patches. Description format preferences do not block
approval unless the description materially omits or misstates
reviewer-relevant context.

Shared usage rules live in
`.agents/skills/beauty-co-ai-ad-generator/rules/specialist-agents.md`. More
specialists join this table only with a provider-native mechanically isolated
runner, documentation here, and the same enforced contract.
