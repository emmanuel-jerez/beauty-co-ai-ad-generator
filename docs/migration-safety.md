# Migration Safety

The manual `production-migration` button is an informed decision, not a
hopeful one. Part of that information is static: every pipeline that reaches
the button has already had its committed migrations screened by
`pnpm check:migration-safety` (`scripts/check-migration-safety.mjs`), which
runs inside `pnpm build` and therefore on every push and every CI verify job.

The check classifies each statement in each file under
`app/lib/db/migrations/*.sql`:

- **data-destructive** — `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, and column
  type changes (a rewrite that can narrow or lose data).
- **old-code-breaking** — table or column renames. The old application keeps
  serving traffic between the migrate and promote steps, so a rename breaks
  it even when no data is lost.
- **apply-risk** — statements that must validate existing rows to apply:
  adding a `NOT NULL` column without a default, `SET NOT NULL`, or a new
  `CHECK` / `UNIQUE` / `FOREIGN KEY` / `PRIMARY KEY` constraint or unique
  index on a table the same migration file did not create.

Additive statements pass silently. A flagged statement fails the build unless
this document acknowledges its migration file below. The classifier is a
deliberate keyword-level heuristic with documented false negatives — read the
header of `scripts/check-migration-safety.mjs` for the exact limits before
trusting it with anything clever.

## Acknowledging a flagged migration

There is no global off-switch and no per-class disable. Each flagged file
needs its own entry in the ledger below: a list item whose first backtick
span is the migration filename, followed by the reason the flagged statements
are safe or accepted. The entry is what the reviewer approves and what the
person at the button relies on, so state the actual argument — which
statements were flagged, and why they cannot destroy data or break the
serving application — not a bare "reviewed".

The check also fails on ledger rot: an entry for a file that no longer
exists, an entry for a file the rules no longer flag, a missing reason, or a
duplicate entry. Remove an entry in the same merge request that makes it
stale; Git history is the durable record of retired acknowledgments.

## Acknowledgment ledger

- `0003_asset_domain.sql` — flagged for adding `fk_blob_upload_intents_asset_id`
  (FOREIGN KEY) and `uq_blob_upload_intents_asset_id` (UNIQUE) to the
  pre-existing `blob_upload_intents` table. Both constraints sit on the
  `asset_id` column that the same migration adds as nullable, so every
  existing row holds NULL: a NULL foreign-key reference is not checked, and
  Postgres UNIQUE treats NULLs as distinct, so both constraints validate
  trivially against existing data. The classifier flags it anyway because it
  deliberately has no cross-statement dataflow. Acknowledged by Emi Jerez,
  2026-08-21.
- `0004_elite_pretty_boy.sql` — flagged for adding the
  `assets_permanent_approved_check` CHECK to the existing `assets` table. It
  rejects only a permanent asset whose reference status is neither approved
  nor superseded. Every product writer before this migration creates assets
  with the temporary default and has no transition that grants permanence, so
  no application-produced row can violate it; the development migration and
  database suite also validated the constraint against the current shared
  branch. The old application remains compatible because all of its writes
  stay on the accepted temporary side. Acknowledged for MR-05, 2026-08-25.
- `0006_pink_forge.sql` — flagged for adding one self-referencing FOREIGN KEY
  and two supersession CHECK constraints to the existing `assets` table. The
  migration first adds `superseded_by_asset_id` as nullable, so every existing
  row has NULL and the foreign key plus no-self check validate trivially. The
  status/lineage check additionally requires every pre-migration row to have a
  status other than `superseded`; no product writer before MR-06C can create
  that transition, and the development database suite applied the constraint
  successfully against the shared branch. The old application keeps writing
  NULL and cannot select `superseded`, so it remains compatible between migrate
  and promote. Acknowledged for MR-06C, 2026-08-26.
- `0008_generation_creative_memory_domain.sql` — flagged for re-creating
  `assets_purpose_check` and adding `assets_workflow_input_reference_check` on
  the existing `assets` table. The purpose check is dropped and re-added only
  to widen its allowed set from `library_reference` to that value plus
  `workflow_input`, so every existing row satisfies it by construction — the
  old set is a subset of the new one. The workflow-input check constrains only
  rows whose purpose is `workflow_input`, and no such row can exist before
  this migration because the previous purpose check admitted exactly
  `library_reference`; existing rows validate trivially. The old application
  remains compatible between migrate and promote: it writes only
  `library_reference` assets, which both constraints accept unchanged, and the
  upload boundary continues to accept only that purpose until MR-04B delivers
  purpose-aware processing. Acknowledged for Phase 3 MR-02, 2026-08-31.
- `0009_sad_madelyne_pryor.sql` — flagged for adding the
  `generation_provider_operations_authority_hash_check` CHECK to the existing
  provider-operation ledger. The same migration first adds the governed hash
  column as NOT NULL with a 64-character zero hash default, so every existing
  row satisfies the lowercase SHA-256 shape before the constraint validates.
  The compatibility default remains during the migrate-before-promote window,
  allowing the old application to keep inserting operations; the new kernel
  always supplies a real authority hash, and treats a legacy zero-hash replay
  as a fail-closed provenance conflict. Acknowledged for Phase 3 MR-04A,
  2026-08-31.
- `0011_fine_molecule_man.sql` — flagged for replacing the
  `generation_workflows_launch_state_check` CHECK on the existing workflow
  table. The replacement only widens the previous legal cross-product: failed
  workflows may now preserve an unassigned or acknowledged execution binding
  when durable launch delivery exhausts before a physical run owns the work.
  Every previously valid row remains valid, and the old application continues
  to write only the original subset during migrate-before-promote. Acknowledged
  for Phase 3 MR-04A, 2026-09-01.
- `0012_strong_shadow_king.sql` — flagged for adding one UNIQUE constraint,
  one FOREIGN KEY, and one partial unique index to existing Phase 3 tables.
  The attempt `(id, generation_workflow_id)` pair is unique for every existing
  row because `id` is already the primary key and `generation_workflow_id` is
  non-null. The composite write-intent foreign key replaces two independent
  references, but the write-intent table is created by migration 0010 in this
  same not-yet-deployed MR, so it is empty when this production migration batch
  reaches 0012; the old application has no writer for it during
  migrate-before-promote. The active-template index validates a table with no
  deployed product writer before this MR, and its rehearsal deliberately fails
  rather than choosing a template if unsupported manual rows violate the
  one-active-template context invariant. The database suite applies and proves
  all three constraints. Acknowledged for Phase 3 MR-04A, 2026-09-01.
- `0013_naive_nemesis.sql` — flagged for adding two CHECK constraints to the
  existing provider-operation ledger. The new `result` column is nullable, so
  `generation_provider_operations_result_check` accepts every existing row:
  non-success rows have NULL and success rows satisfy its status branch. The
  strengthened success check additionally requires replay material for a
  succeeded operation. No deployed application version before MR !79 writes
  provider-operation rows, so production cannot contain an application-created
  success without that result; the old application also has no writer during
  migrate-before-promote. An unsupported manual success deliberately blocks the
  gated migration rather than becoming an unreplayable provider receipt. The
  development database suite applied both constraints successfully.
  Acknowledged for Phase 3 MR !79, 2026-09-01.
- `0014_phase_4_governance_targets.sql` — flagged for adding two FOREIGN KEY,
  six UNIQUE, and six CHECK constraints to the existing `assets`,
  `generation_fingerprints`, `generation_output_files`, `generation_outputs`,
  and `generation_workflows` tables. Every constrained column the file adds —
  `assets.generated_from_output_id` and `generated_from_output_file_id`,
  `generation_outputs.promoted_at` and `promoted_by_user_id`,
  `generation_workflows.parent_output_id` and `iteration_feedback` — is
  nullable with no default, so every existing row holds NULL: a NULL
  foreign-key reference is not checked, so both foreign keys validate
  trivially, and the two `assets` origin CHECKs and the two
  `generation_workflows` iteration CHECKs are satisfied by NULL on both sides.
  The two `generation_outputs` promotion CHECKs hold because no application
  version has a writer for `retention_class = 'permanent'` — the Phase 3
  kernel writes only temporary rows with an expiry — so both sides of each
  equality are false on every existing row. Five of the six UNIQUE
  constraints include the table's primary key, which makes them unique by
  construction; the sixth, `uq_assets_generated_from_output_file_id`, sits on
  the new all-NULL column, and Postgres UNIQUE treats NULLs as distinct. The
  old application keeps writing NULL for every new column and never selects
  `permanent`, so it remains compatible between migrate and promote. The
  development database suite applies the file and drives each constraint in
  `app/lib/db/governance-schema.db.test.ts`. Acknowledged for Phase 4 MR-01,
  2026-09-03.
- `0015_phase_4_governance_lineage_keys.sql` — flagged for adding three
  composite FOREIGN KEY constraints to the existing `assets`,
  `generation_outputs`, and `generation_workflows` tables. It is a separate
  file only because each key references a UNIQUE constraint that
  `0014_phase_4_governance_targets.sql` adds, and generated migrations emit
  foreign keys before unique constraints, so the two cannot share one file.
  Every key includes a column that 0014 added as nullable with no default —
  `assets.generated_from_output_file_id`, `generation_outputs.parent_output_id`
  (whose only writer has always written NULL), and
  `generation_workflows.parent_output_id` — and a foreign key with a NULL
  component is not checked, so all three validate trivially against existing
  rows. The old application keeps writing NULL for those columns during
  migrate-before-promote. The development database suite applies the file and
  drives each key in `app/lib/db/governance-schema.db.test.ts`. Acknowledged
  for Phase 4 MR-01, 2026-09-03.
