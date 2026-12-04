---
name: beauty-co-ai-ad-generator
description: Use for beauty-co-ai-ad-generator repository work in Claude Code; delegates repository policy to the canonical shared skill and adds only Claude-native invocation mechanics.
---

# Claude Code repository adapter

## Provider Purpose

Claude Code discovers project skills under `.claude/skills`, so this adapter
keeps native skill invocation available without creating a second repository
rule tree. Read and follow the canonical shared skill at
`.agents/skills/beauty-co-ai-ad-generator/SKILL.md`, including every rule and
workflow it routes for the task.

This adapter may translate Claude-specific tool names and discovery mechanics.
It must not restate, override, or weaken shared repository policy.

## Claude Mechanics

- Treat invoking this skill as invoking the canonical shared skill.
- Use the Claude-specific bounded secret runner and guard hooks documented in
  `docs/secrets.md` and `.claude/settings.json` when shared guidance calls for
  the current runtime's protected execution path.
- Use `.claude/skills/git-proceed/SKILL.md` only as the Claude invocation
  adapter for the canonical shared `git-proceed` workflow.
- Use the two files under `workflows/` only for Claude-native safe-mode reviewer
  snapshot and invocation mechanics. Reviewer policy remains in the canonical
  shared workflows they reference.
