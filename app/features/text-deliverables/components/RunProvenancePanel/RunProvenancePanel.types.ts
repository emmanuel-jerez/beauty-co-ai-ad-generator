import type { GenerationWorkflowReadModel } from "~/lib/generation/workspace.server";

export interface RunProvenancePanelProps {
  readonly sources: GenerationWorkflowReadModel["sources"];
  readonly providerOperations: GenerationWorkflowReadModel["providerOperations"];
  readonly outputs: GenerationWorkflowReadModel["outputs"];
}
