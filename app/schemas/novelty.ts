import { z } from "zod";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe the Phase 3 novelty foundation (product
// brief §15.6, §13, §20): versioned semantic fingerprints, atomic
// active-cycle reservations, keyed exact-copy hashes and their comparison
// cohorts, and the terminal decision each candidate receives. MR-03 owns the
// engine that executes these contracts; the schemas exist first so its state
// is representable, auditable, and fail-closed by construction.
//
// Every enum below is paired with a CHECK constraint in
// `app/lib/db/schema.ts`; SQL cannot import an array, so the test suites
// assert the two never drift.

export const generationFingerprintIdSchema = z
  .uuid()
  .brand<"GenerationFingerprintId">();
export type GenerationFingerprintId = z.infer<
  typeof generationFingerprintIdSchema
>;

export const noveltyReservationIdSchema = z
  .uuid()
  .brand<"NoveltyReservationId">();
export type NoveltyReservationId = z.infer<typeof noveltyReservationIdSchema>;

export const noveltyDecisionIdSchema = z.uuid().brand<"NoveltyDecisionId">();
export type NoveltyDecisionId = z.infer<typeof noveltyDecisionIdSchema>;

export const exactCopyCohortIdSchema = z.uuid().brand<"ExactCopyCohortId">();
export type ExactCopyCohortId = z.infer<typeof exactCopyCohortIdSchema>;

export const exactCopyHashIdSchema = z.uuid().brand<"ExactCopyHashId">();
export type ExactCopyHashId = z.infer<typeof exactCopyHashIdSchema>;

/**
 * The two representations one attempt gets fingerprinted at (product brief
 * §11 steps 7 and 9): the proposed creative direction before generation, and
 * the produced output after it. Both live in the same versioned embedding
 * space; the subject keeps them from being confused as the same measurement.
 */
export const fingerprintSubjectSchema = z.enum([
  "candidate_direction",
  "output",
]);

export type FingerprintSubject = z.infer<typeof fingerprintSubjectSchema>;

export const FINGERPRINT_SUBJECTS: readonly FingerprintSubject[] =
  fingerprintSubjectSchema.options;

/**
 * The two stages a novelty decision is made at (§11 steps 7–9): the candidate
 * direction is checked and reserved before any provider spend, and the
 * produced output is checked again before acceptance.
 */
export const noveltyDecisionStageSchema = z.enum([
  "candidate_direction",
  "output",
]);

export type NoveltyDecisionStage = z.infer<typeof noveltyDecisionStageSchema>;

export const NOVELTY_DECISION_STAGES: readonly NoveltyDecisionStage[] =
  noveltyDecisionStageSchema.options;

/**
 * The terminal novelty outcomes, verbatim from product brief §15.6. The full
 * vocabulary is representable from day one so Phase 4's disclosure and
 * authorized-reuse behavior is a writer change, not a migration — but Phase 3
 * workflows record only `novel`, `no_acceptable_candidate`, and
 * `failed_unknown`. A provider or comparison failure is `failed_unknown`,
 * never `novel`: failure is not evidence of novelty.
 */
export const noveltyOutcomeSchema = z.enum([
  "novel",
  "similar_with_disclosure",
  "authorized_reuse",
  "no_acceptable_candidate",
  "failed_unknown",
]);

export type NoveltyOutcome = z.infer<typeof noveltyOutcomeSchema>;

export const NOVELTY_OUTCOMES: readonly NoveltyOutcome[] =
  noveltyOutcomeSchema.options;

/**
 * Where an active-cycle reservation stands. `reserved` is the atomic claim
 * §11 step 8 requires — the unique (workflow, concept key) row is what makes
 * two concurrent executions of one workflow's cycle (a replayed step, a
 * duplicate physical run, or two racing attempts) unable to select the same
 * concept. The scope is deliberately the active cycle: recurrence across
 * later cycles is Phase 4's cooldown behavior, driven by fingerprints and
 * human outcomes rather than by reservations. `released` records that the
 * holder let go before any provider effect; the row survives so the cycle's
 * history stays complete, and a retry of the same attempt may re-reserve it.
 */
export const noveltyReservationStatusSchema = z.enum(["reserved", "released"]);

export type NoveltyReservationStatus = z.infer<
  typeof noveltyReservationStatusSchema
>;

export const NOVELTY_RESERVATION_STATUSES: readonly NoveltyReservationStatus[] =
  noveltyReservationStatusSchema.options;

/**
 * The legal moves. Release is reversible by the same logical holder — a
 * replayed step that released before a crash may claim again — which is why
 * this map, unlike the forward-only lifecycle maps, has a cycle. The database
 * enforces single ownership through the unique key, not through this map.
 */
export const NOVELTY_RESERVATION_TRANSITIONS: Readonly<
  Record<NoveltyReservationStatus, readonly NoveltyReservationStatus[]>
> = {
  reserved: ["released"],
  released: ["reserved"],
};

export function canTransitionNoveltyReservationStatus(
  from: NoveltyReservationStatus,
  to: NoveltyReservationStatus,
): boolean {
  return NOVELTY_RESERVATION_TRANSITIONS[from].includes(to);
}

/**
 * Where an exact-copy comparison cohort stands (product brief §13):
 *
 * - `current` — the cohort new hashes are written under. Exactly one exists,
 *   held by a partial unique index.
 * - `superseded` — rotation replaced it, but protected hashes still depend on
 *   it, so its canonicalizer, algorithm, and key must remain executable.
 * - `retired` — its last protected hash expired and its key may be destroyed.
 *   Coverage under this cohort has ended, and that end is recorded.
 */
export const exactCopyCohortStatusSchema = z.enum([
  "current",
  "superseded",
  "retired",
]);

export type ExactCopyCohortStatus = z.infer<typeof exactCopyCohortStatusSchema>;

export const EXACT_COPY_COHORT_STATUSES: readonly ExactCopyCohortStatus[] =
  exactCopyCohortStatusSchema.options;

/** The one state no candidate evaluation may ever need again. */
export const TERMINAL_EXACT_COPY_COHORT_STATUSES: readonly ExactCopyCohortStatus[] =
  ["retired"];

/**
 * The legal moves, forward-only: rotation supersedes the current cohort, and
 * retirement is reachable only after supersession — the current cohort always
 * has (or is about to have) dependent hashes, so it can never retire in
 * place. A cohort with any unexpired protected hash must not be retired; that
 * rule needs a cross-table read, so the writer and the database suite hold
 * it rather than a CHECK.
 */
export const EXACT_COPY_COHORT_TRANSITIONS: Readonly<
  Record<ExactCopyCohortStatus, readonly ExactCopyCohortStatus[]>
> = {
  current: ["superseded"],
  superseded: ["retired"],
  retired: [],
};

export function canTransitionExactCopyCohortStatus(
  from: ExactCopyCohortStatus,
  to: ExactCopyCohortStatus,
): boolean {
  return EXACT_COPY_COHORT_TRANSITIONS[from].includes(to);
}

/**
 * A keyed, one-way exact-copy hash value in lowercase hex. The range admits
 * every algorithm a cohort can name today (HMAC-SHA-256's 64 through
 * SHA-512's 128) without freezing the algorithm into the shape: the cohort
 * row, not the value, says how it was computed. Never raw content, never a
 * retrieval key, and the key that produced it stays in the application's
 * secret boundary (product brief §13).
 */
export const exactCopyHashValueSchema = z
  .string()
  .regex(/^[0-9a-f]{32,128}$/u, {
    error: "must be a keyed one-way hash as 32–128 lowercase hex characters",
  })
  .brand<"ExactCopyHashValue">();

export type ExactCopyHashValue = z.infer<typeof exactCopyHashValueSchema>;

/**
 * How long a reservation's concept key may be. The key is a deterministic
 * canonical identity MR-03 derives from the candidate direction — bounded so
 * the unique index over (workflow, concept key) stays inside Postgres's
 * B-tree entry limit, like the outbox idempotency key it is modeled on.
 */
export const NOVELTY_CONCEPT_KEY_MAX_LENGTH = 256;

export const noveltyConceptKeySchema = z
  .string()
  .trim()
  .min(1, { error: "must be a non-empty concept key" })
  .max(NOVELTY_CONCEPT_KEY_MAX_LENGTH, {
    error: `must be at most ${NOVELTY_CONCEPT_KEY_MAX_LENGTH} characters so the unique reservation index can hold it`,
  })
  .brand<"NoveltyConceptKey">();

export type NoveltyConceptKey = z.infer<typeof noveltyConceptKeySchema>;

const boundedEvidenceText = z.string().trim().min(1).max(1_000);

/** The persisted evidence envelope and cohort fan-out must stay in lockstep. */
export const EXACT_COPY_EVIDENCE_COMPARISON_LIMIT = 50;

/**
 * The safe, non-reconstructable evidence one novelty decision preserves
 * (product brief §20): which fingerprints were nearest and at what distance,
 * which exact-copy cohorts were evaluated and whether any matched, and the
 * authored notes the policy engine adds. Identifiers and measurements only —
 * never candidate content, canonical text, or hash keys.
 */
export const noveltyEvidenceSchema = z
  .object({
    nearestMatches: z
      .array(
        z
          .object({
            fingerprintId: generationFingerprintIdSchema,
            distance: z.number().min(0).max(2),
          })
          .strict(),
      )
      .max(50),
    exactCopyComparisons: z
      .array(
        z
          .object({
            cohortId: exactCopyCohortIdSchema,
            matched: z.boolean(),
          })
          .strict(),
      )
      .max(EXACT_COPY_EVIDENCE_COMPARISON_LIMIT),
    notes: z.array(boundedEvidenceText).max(20),
  })
  .strict();

export type NoveltyEvidence = z.infer<typeof noveltyEvidenceSchema>;
