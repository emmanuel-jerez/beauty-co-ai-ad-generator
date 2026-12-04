# FOUNDATIONS.md — retired

This file was the pre-code alignment record concluded on 2026-08-14 between
the project owner (Emmanuel) and Claude: the decision set, invariants, and
build plan the repository was scaffolded from, kept authoritative until the
Phase 1 foundation existed. Its own §11.5 said to retire it into a pointer
when that happened; Phase 1 completed with the delivery-pipeline MR, so this
pointer is all that remains.

Where its content lives now:

- **The product, architecture, and implementation source of truth** is
  [`docs/product-brief.md`](docs/product-brief.md). When any guidance
  conflicts with the brief, the brief wins.
- **The invariants (§2, §5) and project orientation** are the numbered
  invariants and repo map in [`docs/AGENTS.md`](docs/AGENTS.md), folded there
  by MR-02 and maintained since.
- **The decision history** (owner decisions D-1 through D-8, the MR-by-MR
  record, and what each choice cost) is in this repository's Git history —
  the Phase 1 plan was deleted with its final MR, per the plan-lifecycle rule
  in the guidance trees.

The full original text remains available at any pre-retirement revision:
`git show <commit>:FOUNDATIONS.md`.
