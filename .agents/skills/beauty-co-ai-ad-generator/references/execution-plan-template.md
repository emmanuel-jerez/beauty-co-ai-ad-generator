# Execution Plan Templates

Copy one template into `docs/plans/<initiative>.md`. Replace every placeholder
before treating the plan as active.

## Lightweight Plan

```md
# <Outcome>

## Objective

<One verifiable outcome.>

## Governing Context

- Rules: `<paths>`
- Critical paths: `<paths>`
- Dependencies: `<merged refs or none>`

## Requirements And Invariants

- <Requirement or initiative-specific invariant>

## Acceptance

- [ ] <Observable completion condition>

## Verification

- [ ] `<command>` — <meaningful case>

## MR Breakdown

Single MR recommended. Depends on: <refs or none>. Owns: <paths>. Must not
touch: <paths>.
```

## Living Plan

````md
# <Initiative>

```yaml
plan:
  id: <kebab-case-id>
  version: 1
  status: proposed # proposed | active | blocked | complete
  primary_consumer: codex
  repository: beauty-co-ai-ad-generator
  current_mr: null
  completed_mrs: []
  next_mr: MR-01
  merge_order: [MR-01]
  parallel_groups: []
  branch: null
  worktree: null
  head_ref: null
  head_sha: null # exact SHA, or resolve_from_head_ref for a self-checkpoint
  reviewed_head_sha: null
  updated_at: YYYY-MM-DDTHH:MM:SSZ
  checkpoint_phase: implementing
progress:
  MR-01: pending # pending | active | blocked | complete
next_action: start MR-01
```

## Executor Contract

- Startup: load repository rules and this plan; verify dependencies and current
  external contracts.
- Implementation: one write owner; update checkpoints after material events.
- Completion: satisfy exit conditions, record evidence, and run the independent
  review loop.
- Stop: preserve invariants, checkpoint evidence and safe alternatives, then
  request the minimum decision or state change.

## Objective

<Outcome and definition of done.>

## Scope Exclusions

- <Explicit non-goal>

## Initiative Invariants

- <Constraint unique to this initiative>

## Source Authority

1. <Highest-authority current source>

## Architecture And Dependencies

<Ownership map and MR dependency graph.>

## MR Contracts

### MR-01: <Title>

```yaml
mr:
  id: MR-01
  status: pending
  depends_on: []
  parallel_with: []
  objective: <bounded outcome>
  owns: [<paths>]
  must_not_touch: [<paths>]
  next_action: <exact action>
```

Requirements:

- <Output or behavior>

Verification:

- [ ] `<command>` — <case>

Exit when:

- <Observable exit condition>

## Discoveries

```yaml
discoveries: []
```

## Decision Log

```yaml
decisions: []
```

## Verification Evidence

```yaml
verification: []
```

## Unresolved Risks

```yaml
risks: []
```

## Final Outcome

```yaml
outcome:
  status: pending
  merge_requests: []
  review_iterations: 0
  human_decisions: []
```
````
