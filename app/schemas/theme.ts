import { z } from "zod";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md): client, server, forms, webhooks, and structured outputs
// import from here instead of hand-rolling per-surface validation. The
// inline pre-hydration script in `app/root.tsx` repeats these literals in
// plain JavaScript because it runs before any bundle loads — keep the two
// in sync.
export const themeSchema = z.enum(["light", "dark", "system"]);

export type Theme = z.infer<typeof themeSchema>;
