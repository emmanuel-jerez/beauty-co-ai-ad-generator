/**
 * The gate a pipeline job passes before it is allowed to touch a real Neon
 * branch: this must be a push pipeline for protected `main` inside GitLab CI.
 *
 * It lives on its own because two jobs now depend on exactly the same four
 * signals — `migration-rehearsal`, which copies production data, and
 * `deploy-preview`, which resolves the connection string a preview deployment
 * will run on — and a safety policy with two spellings is a policy that drifts.
 * The wording is parameterized rather than the rule: each caller says what it
 * is refusing and why that refusal is the right shape for it, and the signals
 * being checked stay identical.
 *
 * `CI_JOB_MANUAL` is deliberately not here. The production migration gate in
 * `app/lib/db/production-migrate.server.ts` requires it because a person must
 * decide when production's schema moves; neither caller of this module is a
 * button, so neither may borrow that requirement and neither may weaken it.
 */

/** The branch GitLab protects and this project delivers from. */
export const PROTECTED_MAIN_BRANCH = "main";

export interface MainPipelineSignals {
  /** `GITLAB_CI` — "true" inside any GitLab CI job. */
  readonly gitlabCi: string | undefined;
  /** `CI_PIPELINE_SOURCE` — "push" for the pipeline a merge to `main` creates. */
  readonly pipelineSource: string | undefined;
  /** `CI_COMMIT_BRANCH` — set only on branch pipelines. */
  readonly commitBranch: string | undefined;
  /** `CI_COMMIT_REF_PROTECTED` — "true" when the ref is protected in GitLab. */
  readonly refProtected: string | undefined;
}

/** What a refusal from this module should say it is refusing, and why. */
export interface MainPipelineRefusal {
  /**
   * Names the action in the caller's own words — "migration rehearsal",
   * "preview database resolution". Reads as `Refusing <action>: …`.
   */
  readonly action: string;
  /**
   * One sentence on why this action is confined to a `main` pipeline, shown
   * when the job is not in GitLab CI at all — the case where the reader is
   * most likely to be a person on a laptop wondering what they hit.
   */
  readonly confinement: string;
  /**
   * Completes "Protect it before …" on the unprotected-ref refusal, so the
   * message names the specific risk rather than a generic one.
   */
  readonly protectionRationale: string;
}

/** Reads the four gate signals out of a process environment. */
export function buildMainPipelineSignals(
  env: Record<string, string | undefined>,
): MainPipelineSignals {
  return {
    gitlabCi: env["GITLAB_CI"],
    pipelineSource: env["CI_PIPELINE_SOURCE"],
    commitBranch: env["CI_COMMIT_BRANCH"],
    refProtected: env["CI_COMMIT_REF_PROTECTED"],
  };
}

/**
 * Throws unless every signal says this is a push pipeline for protected
 * `main` inside GitLab CI. The checks run in blame order, so the first
 * message names the thing an operator can act on.
 */
export function assertMainPipeline(
  signals: MainPipelineSignals,
  refusal: MainPipelineRefusal,
): void {
  if (signals.gitlabCi !== "true") {
    throw new Error(
      `Refusing ${refusal.action}: not running inside GitLab CI (GITLAB_CI is unset). ${refusal.confinement}`,
    );
  }

  if (signals.pipelineSource !== "push") {
    throw new Error(
      `Refusing ${refusal.action}: CI_PIPELINE_SOURCE must be "push" (the pipeline a merge to ${PROTECTED_MAIN_BRANCH} creates), received ${JSON.stringify(signals.pipelineSource)}. Merge-request pipelines stay credential-free by design.`,
    );
  }

  if (signals.commitBranch !== PROTECTED_MAIN_BRANCH) {
    throw new Error(
      `Refusing ${refusal.action}: CI_COMMIT_BRANCH must equal "${PROTECTED_MAIN_BRANCH}", received ${JSON.stringify(signals.commitBranch)}.`,
    );
  }

  if (signals.refProtected !== "true") {
    throw new Error(
      `Refusing ${refusal.action}: CI_COMMIT_REF_PROTECTED is ${JSON.stringify(signals.refProtected)}, so "${PROTECTED_MAIN_BRANCH}" is not a protected ref in this GitLab project. Protect it before ${refusal.protectionRationale}.`,
    );
  }
}

/**
 * Throws when any named CI/CD variable is missing or blank, naming the first
 * one so the operator has something to go and set. A variable present but
 * empty states nothing, so it is treated as absent rather than compared.
 */
export function assertCiVariablesPresent(
  action: string,
  entries: readonly (readonly [string, string | undefined])[],
): void {
  for (const [name, value] of entries) {
    if (value === undefined || value.trim() === "") {
      throw new Error(
        `Refusing ${action}: ${name} is unset or empty — see README § Delivery for the operator setup.`,
      );
    }
  }
}
