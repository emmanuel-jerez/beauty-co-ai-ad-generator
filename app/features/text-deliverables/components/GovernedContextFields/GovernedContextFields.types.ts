export interface GovernedContextRow {
  readonly id: string;
  readonly name: string;
}

export interface GovernedContextFieldsProps {
  readonly products: readonly GovernedContextRow[];
  readonly audiences: readonly GovernedContextRow[];
  readonly funnels: readonly GovernedContextRow[];
}
