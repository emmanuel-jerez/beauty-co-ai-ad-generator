export interface GenerationRequestFormRefusalInit {
  readonly status: 409 | 429;
  /** Authored field issues in the same bounded shape the request page renders. */
  readonly issues?: readonly string[];
}

/**
 * A generation refusal the current request form can resolve. It remains a
 * Response so every existing commit and retry boundary preserves its HTTP
 * behavior, while the field issues let standalone workspaces distinguish a
 * correctable conflict from an infrastructure or configuration failure.
 */
export class GenerationRequestFormRefusal extends Response {
  readonly issues: readonly string[];

  constructor(message: string, init: GenerationRequestFormRefusalInit) {
    super(message, {
      status: init.status,
      headers: { "Cache-Control": "private, no-store" },
    });
    this.issues = init.issues ?? [];
  }
}
