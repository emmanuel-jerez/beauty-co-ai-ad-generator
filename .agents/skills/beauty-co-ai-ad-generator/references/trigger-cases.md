# Skill Trigger Cases

Use these prompts from a fresh session rooted in this repository when changing
the skill name, description, location, or invocation policy.

## Expected to invoke

- `Trace how an approved reference reaches a generation request and identify the safest edit path.`
- `Add a TypeScript helper for scope-gated queries and verify it.`
- `Review the current GitLab merge request using the repository workflow.`
- `Audit the agent guidance for duplication and stale references.`

## Expected boundary

The skill is intentionally repository-scoped and broad: any substantive task in
this repository may invoke it. It should not be installed or invoked as a
general workflow in unrelated repositories; library, provider, and tool-specific
skills should still be applied alongside it when their narrower triggers match.

## Expected not to invoke

- `Update this unrelated repository's README for a renamed setup command.`
