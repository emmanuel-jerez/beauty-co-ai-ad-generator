# CLAUDE.md - Claude Code entrypoint

Claude Code auto-loads this thin provider adapter. These imports make the
repository entrypoint and canonical shared skill part of Claude's startup
context:

@AGENTS.md
@.agents/skills/beauty-co-ai-ad-generator/SKILL.md

## Required Context

1. Follow the imported `AGENTS.md` entrypoint and the canonical shared skill at
   `.agents/skills/beauty-co-ai-ad-generator/SKILL.md`.
2. Read `docs/AGENTS.md` when the shared entrypoint or skill routes the task
   there. Its numbered invariants are the repository's safety and data
   contract.
3. The product source of truth is `docs/product-brief.md`. When guidance and
   the brief conflict, the brief wins.

## Precedence

When instructions conflict, use this order:

1. Direct user instructions.
2. Repository safety and data invariants in `docs/AGENTS.md`.
3. Shared skill hard requirements in
   `.agents/skills/beauty-co-ai-ad-generator/SKILL.md`.
4. Shared task-specific rule files under
   `.agents/skills/beauty-co-ai-ad-generator/rules/`.
5. Claude-specific invocation and hook mechanics under `.claude/`.
6. Advisory style preferences.

If a lower-priority rule conflicts with a higher-priority requirement, follow
the higher-priority requirement and briefly call out the conflict.

## Guidance Map

- `.agents/skills/beauty-co-ai-ad-generator/` - canonical shared rules,
  workflows, and references.
- `.claude/skills/beauty-co-ai-ad-generator/SKILL.md` - Claude skill-discovery
  adapter; it delegates repository policy to the shared skill.
- `.claude/skills/git-proceed/SKILL.md` - Claude `/git-proceed` invocation
  adapter around the shared workflow.
- `.claude/skills/beauty-co-ai-ad-generator/workflows/` - Claude-native runner
  adapters around the canonical shared reviewer workflows.
- `.claude/settings.json` and `.claude/hooks/` - Claude-native settings,
  permissions, and lifecycle hooks.

Claude's project settings disable automatic memory for new sessions. That
project preference neither deletes existing user memory nor overrides a
deliberate higher-precedence user, command-line, or managed setting.
