import { Buffer } from "node:buffer";

import * as Config from "effect/Config";
import * as Redacted from "effect/Redacted";
import { z } from "zod";

import {
  envConfigProvider,
  processConfigProvider,
  readConfig,
} from "~/lib/env/config-source.server";
import {
  nonBlank,
  noSurroundingWhitespace,
  requiredSecret,
} from "~/lib/env/config-variable.server";
import type { ExactCopyKeyResolver } from "~/lib/novelty/novelty.types";
import { configVersionLabelSchema } from "~/schemas/generation-config";

const exactCopyKeyRegistry = requiredSecret({
  name: "GENERATION_EXACT_COPY_KEYS",
  requirements: [
    nonBlank("must be a JSON object mapping key versions to base64 keys"),
    noSurroundingWhitespace(),
  ],
});

const keyRegistrySchema = z.record(
  configVersionLabelSchema,
  z
    .string()
    .min(1)
    .transform((value, context) => {
      const bytes = Uint8Array.from(Buffer.from(value, "base64"));
      if (bytes.byteLength < 32) {
        context.addIssue({
          code: "custom",
          message: "must decode to at least 32 bytes",
        });
        return z.NEVER;
      }
      return bytes;
    }),
);

function readExactCopyKeyResolver(
  provider: Parameters<typeof readConfig>[1]["provider"],
): ExactCopyKeyResolver {
  const encoded = readConfig(Config.all({ registry: exactCopyKeyRegistry }), {
    provider,
    failure: (issues) =>
      `Invalid generation exact-copy key registry — ${issues}. See docs/secrets.md.`,
  });
  let raw: unknown;
  try {
    raw = JSON.parse(Redacted.value(encoded.registry));
  } catch {
    throw new Error(
      "Invalid generation exact-copy key registry — GENERATION_EXACT_COPY_KEYS must be valid JSON. See docs/secrets.md.",
    );
  }
  const parsed = keyRegistrySchema.safeParse(raw);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new Error(
      "Invalid generation exact-copy key registry — at least one versioned 32-byte base64 key is required. See docs/secrets.md.",
    );
  }
  const keys = new Map(Object.entries(parsed.data));
  return { resolve: (version) => keys.get(version) };
}

export function parseExactCopyKeyResolver(
  env: NodeJS.ProcessEnv,
): ExactCopyKeyResolver {
  return readExactCopyKeyResolver(envConfigProvider(env));
}

export function getExactCopyKeyResolver(): ExactCopyKeyResolver {
  return readExactCopyKeyResolver(processConfigProvider());
}
