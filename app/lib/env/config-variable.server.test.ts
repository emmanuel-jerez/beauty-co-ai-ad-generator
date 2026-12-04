import { inspect } from "node:util";

import type * as Config from "effect/Config";
import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vitest";

import { envConfigProvider, readConfig } from "./config-source.server";
import {
  nonBlank,
  noSurroundingWhitespace,
  optionalParsed,
  optionalSecret,
  optionalString,
  refusedVariable,
  requiredSecret,
  requiredString,
} from "./config-variable.server";

/**
 * How a variable is judged and represented. These are the guarantees every
 * configuration module in the repository leans on, so they are asserted once
 * here rather than re-proved per variable.
 */

const SENTINEL = "sentinel-value-that-must-never-be-logged";

function read<A>(config: Config.Config<A>, env: NodeJS.ProcessEnv): A {
  return readConfig(config, {
    provider: envConfigProvider(env),
    failure: (issues: string) => `Invalid test environment — ${issues}.`,
  });
}

function messageFrom(load: () => unknown): string {
  try {
    load();
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the load to fail");
}

const TOKEN = {
  name: "TOKEN",
  requirements: [
    {
      requirement: "must be at least 8 characters",
      accepts: (value: string) => value.length >= 8,
    },
    noSurroundingWhitespace(),
  ],
};

describe("requiredString", () => {
  it("returns a value that satisfies every requirement", () => {
    expect(read(requiredString(TOKEN), { TOKEN: "long-enough" })).toBe(
      "long-enough",
    );
  });

  it("reports the first requirement the value violates", () => {
    // Ordered, so an operator fixes the thing that is actually wrong instead of
    // a second complaint the first one caused.
    expect(
      messageFrom(() => read(requiredString(TOKEN), { TOKEN: "short" })),
    ).toContain("TOKEN: must be at least 8 characters");
  });

  it("checks the later requirements once the earlier ones pass", () => {
    expect(
      messageFrom(() =>
        read(requiredString(TOKEN), { TOKEN: "long-enough\n" }),
      ),
    ).toContain("TOKEN: must not have leading or trailing whitespace");
  });

  it("tells an unset variable everything it has to satisfy", () => {
    // There is no value to have violated one clause in particular, and whoever
    // is about to write it wants the whole shape.
    expect(messageFrom(() => read(requiredString(TOKEN), {}))).toContain(
      "TOKEN: is not set; must be at least 8 characters; must not have leading or trailing whitespace",
    );
  });

  it("treats an empty value as unset and a blank one as present", () => {
    expect(
      messageFrom(() => read(requiredString(TOKEN), { TOKEN: "" })),
    ).toContain("is not set");
    // A variable someone set to spaces is set; saying otherwise would send them
    // looking for a missing entry that is right there.
    expect(
      messageFrom(() => read(requiredString(TOKEN), { TOKEN: "        " })),
    ).toContain("must not have leading or trailing whitespace");
  });
});

describe("requiredSecret", () => {
  it("renders as nothing however it is printed", () => {
    const secret = read(requiredSecret(TOKEN), { TOKEN: SENTINEL });

    expect(String(secret)).toBe("<redacted>");
    expect(JSON.stringify({ secret })).not.toContain(SENTINEL);
    expect(inspect({ secret }, { depth: 5 })).not.toContain(SENTINEL);
    expect(`${secret}`).not.toContain(SENTINEL);
  });

  it("yields the value only to an explicit unwrap", () => {
    expect(
      Redacted.value(read(requiredSecret(TOKEN), { TOKEN: SENTINEL })),
    ).toBe(SENTINEL);
  });

  it("keeps the rejected value out of the failure message", () => {
    // The structural half of that guarantee is that a call site supplies a
    // name, literal clauses, and predicates — none of which can carry a value
    // into a message. This asserts the result.
    expect(
      messageFrom(() => read(requiredSecret(TOKEN), { TOKEN: " x " })),
    ).not.toContain("x ");
  });
});

describe("optionalString", () => {
  it("always reads an absent variable as undefined", () => {
    expect(
      read(
        optionalString({
          name: "MAYBE",
          requirements: [],
          emptyValue: "validate",
        }),
        {},
      ),
    ).toBeUndefined();
  });

  it("makes each optional variable choose how an empty value behaves", () => {
    expect(
      read(
        optionalString({
          name: "MAYBE",
          requirements: [],
          emptyValue: "absent",
        }),
        { MAYBE: "" },
      ),
    ).toBeUndefined();
    expect(
      messageFrom(() =>
        read(
          optionalString({
            name: "MAYBE",
            requirements: [nonBlank("must say something")],
            emptyValue: "validate",
          }),
          { MAYBE: "" },
        ),
      ),
    ).toContain("MAYBE: must say something");
  });

  it("still judges a value that is present", () => {
    expect(
      messageFrom(() =>
        read(
          optionalString({
            name: "MAYBE",
            requirements: [nonBlank("must say something")],
            emptyValue: "validate",
          }),
          {
            MAYBE: "   ",
          },
        ),
      ),
    ).toContain("MAYBE: must say something");
  });
});

describe("optionalSecret", () => {
  it("keeps absent and invalid as different answers", () => {
    // Absent means "this integration is not configured", which a caller may
    // legitimately treat as a fail-closed state. Invalid is a mistake.
    const optionalToken = { ...TOKEN, emptyValue: "absent" as const };
    expect(read(optionalSecret(optionalToken), {})).toBeUndefined();
    expect(() =>
      read(optionalSecret(optionalToken), { TOKEN: "short" }),
    ).toThrowError(/TOKEN: must be at least 8 characters/u);
  });

  it("redacts the value it did find", () => {
    const found = read(optionalSecret({ ...TOKEN, emptyValue: "absent" }), {
      TOKEN: SENTINEL,
    });

    expect(found).not.toBeUndefined();
    expect(inspect({ found })).not.toContain(SENTINEL);
  });
});

describe("optionalParsed", () => {
  const evenNumber = optionalParsed({
    name: "COUNT",
    requirement: "must be a positive even number",
    parse: (value: string) => {
      const parsed: number = Number(value);
      return Number.isSafeInteger(parsed) && parsed > 0 && parsed % 2 === 0
        ? parsed
        : undefined;
    },
    fallback: 10,
  });

  it("holds the domain value rather than the string that produced it", () => {
    expect(read(evenNumber, { COUNT: "4" })).toBe(4);
  });

  it("takes the documented default when the variable is unset or empty", () => {
    // Both mean "not configured": every variable read this way has a default
    // the code documents, so blanking one is a request for it.
    expect(read(evenNumber, {})).toBe(10);
    expect(read(evenNumber, { COUNT: "" })).toBe(10);
  });

  it("reports the authored clause when the parse rejects the value", () => {
    expect(messageFrom(() => read(evenNumber, { COUNT: "3" }))).toContain(
      "COUNT: must be a positive even number",
    );
  });

  it("judges a value that is present, including a blank one", () => {
    // A variable set to whitespace is set. Reading it as absent would hand back
    // the default and leave the operator believing their entry took effect.
    expect(messageFrom(() => read(evenNumber, { COUNT: "  " }))).toContain(
      "COUNT: must be a positive even number",
    );
  });

  it("never echoes the value it rejected", () => {
    expect(
      messageFrom(() => read(evenNumber, { COUNT: SENTINEL })),
    ).not.toContain(SENTINEL);
  });
});

describe("refusedVariable", () => {
  const refused = refusedVariable(
    "FALLBACK",
    "FALLBACK is refused: use the other thing",
  );

  it("passes when the variable is absent or empty", () => {
    expect(read(refused, {})).toBeUndefined();
    expect(read(refused, { FALLBACK: "" })).toBeUndefined();
  });

  it("fails on the reason alone, with no NAME: prefix", () => {
    // There is no value at that path to describe — the finding is that the name
    // exists at all — so the reason is the whole sentence.
    expect(messageFrom(() => read(refused, { FALLBACK: SENTINEL }))).toBe(
      "Invalid test environment — FALLBACK is refused: use the other thing.",
    );
  });

  it("never echoes the credential it refused", () => {
    expect(
      messageFrom(() => read(refused, { FALLBACK: SENTINEL })),
    ).not.toContain(SENTINEL);
  });
});
