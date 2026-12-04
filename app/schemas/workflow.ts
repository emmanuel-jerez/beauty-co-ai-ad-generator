import { z } from "zod";

/** One logical launch created before any physical Workflow SDK run exists. */
export const logicalWorkflowLaunchIdSchema = z
  .templateLiteral(["outbox:", z.uuid()])
  .brand<"LogicalWorkflowLaunchId">();

export type LogicalWorkflowLaunchId = z.infer<
  typeof logicalWorkflowLaunchIdSchema
>;

/** One application-owned provider operation, stable across step replays. */
export const workflowStepOperationIdSchema = z
  .string()
  .regex(
    /^workflow-step:v1:outbox:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:[^:]+$/iu,
  )
  .brand<"WorkflowStepOperationId">();

export type WorkflowStepOperationId = z.infer<
  typeof workflowStepOperationIdSchema
>;

/** A physical Workflow SDK run returned by `start()` or observed in a step. */
export const workflowSdkRunIdSchema = z
  .string()
  .min(1, "A Workflow SDK run ID must not be blank.")
  .refine((value) => value.trim() === value, {
    message: "A Workflow SDK run ID must not have surrounding whitespace.",
  });

export const unassignedWorkflowExecutionSchema = z
  .object({ kind: z.literal("unassigned") })
  .strict();

export const acknowledgedWorkflowExecutionSchema = z
  .object({
    kind: z.literal("acknowledged"),
    sdkRunId: workflowSdkRunIdSchema,
  })
  .strict();

export const ownedWorkflowExecutionSchema = z
  .object({
    kind: z.literal("owned"),
    sdkRunId: workflowSdkRunIdSchema,
  })
  .strict();

export const workflowExecutionBindingSchema = z.discriminatedUnion("kind", [
  unassignedWorkflowExecutionSchema,
  acknowledgedWorkflowExecutionSchema,
  ownedWorkflowExecutionSchema,
]);

const pendingWorkflowExecutionSchema = z.union([
  unassignedWorkflowExecutionSchema,
  acknowledgedWorkflowExecutionSchema,
]);

/**
 * Every persisted logical-launch state MR-02 may represent.
 *
 * The status/binding cross-product is deliberately closed: running and
 * completed rows always have one physical owner, while queued rows cannot
 * claim one. A failed launch preserves the binding reached before delivery
 * exhausted, and cancellation likewise preserves whichever binding existed
 * when it won the row compare-and-swap.
 */
export const workflowLaunchStateSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("queued"),
      execution: pendingWorkflowExecutionSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("running"),
      execution: ownedWorkflowExecutionSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("cancel-requested"),
      execution: workflowExecutionBindingSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("completed"),
      execution: ownedWorkflowExecutionSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("failed"),
      execution: workflowExecutionBindingSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("cancelled"),
      execution: workflowExecutionBindingSchema,
    })
    .strict(),
]);

export type WorkflowExecutionBinding = z.infer<
  typeof workflowExecutionBindingSchema
>;
export type WorkflowLaunchState = z.infer<typeof workflowLaunchStateSchema>;

export type WorkflowBusinessStatus = WorkflowLaunchState["status"];
export type WorkflowExecutionBindingKind = WorkflowExecutionBinding["kind"];

/**
 * The status and binding vocabularies, derived from the closed state space
 * above so they cannot drift from it. `app/lib/db/schema.ts` repeats both in
 * CHECK constraints — SQL cannot import an array — and re-states the legal
 * cross-product (queued is unassigned or acknowledged; running and completed
 * always have one owner; failed and cancellation states preserve their
 * binding) so an illegal launch row is a rejected write, not a surprise for
 * the next reader.
 */
export const WORKFLOW_BUSINESS_STATUSES: readonly WorkflowBusinessStatus[] =
  workflowLaunchStateSchema.options.map((option) => option.shape.status.value);

export const WORKFLOW_EXECUTION_BINDING_KINDS: readonly WorkflowExecutionBindingKind[] =
  workflowExecutionBindingSchema.options.map(
    (option) => option.shape.kind.value,
  );
