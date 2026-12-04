# Agent Guidance Audit Workflow

Use this workflow when changing or periodically auditing shared repository
guidance and provider adapters.

## Goals

- Keep `AGENTS.md` concise and navigational.
- Keep detailed policy in one canonical rule or domain document.
- Preserve progressive disclosure by loading only task-relevant references.
- Prefer mechanical enforcement for high-risk, objective invariants.
- Keep the repository skill in the documented `.agents/skills/` discovery path.

## Audit

1. Run `pnpm agent:check`.
2. Review `AGENTS.md` as the precedence and safety entrypoint, not an
   encyclopedia.
3. Review the skill routing table for rules that are loaded too broadly or no
   longer match their described tasks.
4. Search for repeated policy details across `AGENTS.md`, `docs/`, and the
   skill. Keep short safety reminders where useful, but move detailed wording to
   one canonical source.
5. Compare objective requirements with TypeScript, ESLint, tests, build checks,
   and Git hooks. Add enforcement when a violation is high-impact and can be
   detected without false positives.
6. Read changed guidance end to end and run `pnpm format:check` before
   committing.
7. When the skill name or description changes, use the prompts in
   `references/trigger-cases.md` from a fresh agent session and record the
   observed invocation behavior.

## Output

Report discovery-path issues, stale or broken references, unnecessary
always-loaded context, duplicated policy, prose-only high-risk invariants, and
the verification commands run.
