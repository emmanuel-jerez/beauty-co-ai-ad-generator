import type { GovernedContextFieldsProps } from "../GovernedContextFields/GovernedContextFields.types";

export interface GenerationWorkspaceReadinessProps extends GovernedContextFieldsProps {
  readonly canConfigureGeneration: boolean;
  readonly deliverableLabel: string;
}
