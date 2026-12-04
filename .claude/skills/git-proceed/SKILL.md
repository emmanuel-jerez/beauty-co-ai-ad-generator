---
name: git-proceed
description: Use when Claude Code receives git-proceed or a request for complete branch-to-GitLab-MR delivery; delegates shared delivery policy to the canonical repository workflow.
---

# Claude Code git-proceed adapter

## Provider Purpose

Claude Code discovers the `/git-proceed` skill under `.claude/skills`. This
adapter preserves that native invocation while the complete scope, plan,
verification, publication, MR-description, review, cleanup, and merge-handoff
contract remains canonical in
`.agents/skills/beauty-co-ai-ad-generator/workflows/git-proceed.md`.

Read and follow the canonical repository skill and shared `git-proceed`
workflow. This adapter may translate Claude-specific tool invocation only; it
must not restate, override, or weaken the shared delivery contract.

## Claude Mechanics

- Treat `/git-proceed` as activation of the canonical shared workflow.
- Use Claude's Bash tool for the workflow's repository commands and
  `project-devctl` calls, subject to `.claude/settings.json` permissions and
  guard hooks.
- Use `.claude/skills/beauty-co-ai-ad-generator/workflows/mr-review-loop.md` for
  Claude-native reviewer launch mechanics. Its structured policy source remains
  the canonical shared review policy under `.agents/`.
