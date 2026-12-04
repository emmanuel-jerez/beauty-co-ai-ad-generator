# Specialist Agents

## Ownership

- The main agent owns requirements, decisions, implementation, Git and database
  state, final verification, and the user response.
- Every specialist is a leaf agent. Complete the assigned task directly; do not
  spawn, delegate, or coordinate subagents.
- Specialists are read-only evidence gatherers. Their provider-native tool and
  permission boundaries are safety controls, not permission for the parent to
  delegate writes through another route.
- Run at most three specialists concurrently. Batch a fourth role after one
  finishes.
- Never delegate parallel writes to generated files, migrations, lockfiles,
  snapshots, database state, Git state, or any shared artifact.
- A specialist request for a write, secret, production action, network access,
  or wider scope returns to the main agent for a decision. Do not relax the
  specialist contract to finish the task.

## Selection

Use project specialists only when the user directly requests subagents or an
applicable repository workflow requires them. `system-mr-reviewer` is the named
specialist for the fetched-source GitLab MR workflow. Do not use a specialist
for an ordinary local search the main agent can complete directly.

For `system-mr-reviewer`, the main agent follows the canonical
[parent metadata and ref preflight](../workflows/mr-review-loop.md#parent-metadata-and-ref-preflight).
The prompt supplies the exact MR metadata and fetched source and target refs;
the specialist never retrieves them or requests network, secret, mutation, or
broader-sandbox access. An incomplete handoff returns the bounded blocker
defined by that preflight.

## Coordination

When an already-authorized workflow uses two or more specialists, maintain a
conversation-local lane ledger with agent, lane/question, allowed paths,
dependencies, status, and parent validator. Use it before spawning and when a
lane changes to resolve overlaps and dependencies, route blockers, and retain
parent verification ownership. The ledger neither authorizes specialist use nor
changes leaf or read-only boundaries; do not persist it.

## Delegation Contract

Give every specialist:

1. a bounded question and explicit non-goals;
2. the absolute repository or worktree path and relevant source/target refs;
3. the exact rules or workflow to apply;
4. a reminder that the checkout and all external systems are read-only; and
5. the evidence format below.

Use the provider adapter's mechanically isolated reviewer runner. Never
substitute a general-purpose agent or a checkout-owned executable whose
permissions do not match the specialist contract.

The specialist response must be a summary, not raw logs:

```text
Scope:
Evidence:
- path:symbol — observation
Invariants checked:
Unknowns or limitations:
Verdict:
```

Keep evidence attributable to a file, symbol, route, commit, or command result.
The main agent rechecks consequential claims before acting.
