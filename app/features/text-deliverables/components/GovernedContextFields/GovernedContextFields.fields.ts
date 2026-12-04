/**
 * The governed inputs every deliverable request names, keyed by the field the
 * form submits. The fields render these labels, and validation feedback uses
 * the same words to name a refused field.
 */
export const GOVERNED_CONTEXT_FIELDS = {
  productId: "Product",
  audienceId: "Audience",
  funnelId: "Funnel",
} as const;
