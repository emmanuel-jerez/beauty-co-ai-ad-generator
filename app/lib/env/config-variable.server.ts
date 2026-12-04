import * as Config from "effect/Config";
import * as ConfigError from "effect/ConfigError";
import * as Either from "effect/Either";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

/**
 * How one runtime variable is described, checked, and represented.
 *
 * A variable is a name plus an ordered list of requirements, each of which is a
 * static clause an operator can act on ("must be at least 16 characters") and a
 * predicate that judges the raw string. That shape is what makes the "never
 * echo the value" rule structural rather than a habit: a call site supplies a
 * name, literal clauses, and predicates, and none of those three can carry a
 * loaded value into an error message. The messages are built here and nowhere
 * else.
 *
 * Secrets come back as `Redacted`, whose `toString`, `toJSON`, and Node
 * inspection all render `<redacted>`. That is the whole point of using it: a
 * credential that reaches a log line, a Sentry event, or a test snapshot by
 * accident prints as nothing, and the only way to see it is
 * `Redacted.value()` at the adapter that genuinely needs the string.
 *
 * Effect ships `Config.redacted`, and this module deliberately does not use it.
 * It redacts more than the value: its provider node replaces the *message* of
 * every error beneath it with `<redacted>`, so a required variable that is
 * simply unset reports `DATABASE_URL: <redacted>` and an operator learns
 * nothing. That trade makes sense when a built-in parser might quote the input
 * it rejected — `Config.integer` does — and makes none here, where every
 * message is a literal written above. `Config.map(…, Redacted.make)` keeps the
 * representation and the diagnostic both.
 *
 * Do NOT import this file from client code; see `config-source.server.ts`.
 */

export interface ConfigRequirement {
  /**
   * A clause completing "<NAME> …", e.g. "must not have leading or trailing
   * whitespace". A literal: interpolating any part of the value into it would
   * put a credential in a log.
   */
  readonly requirement: string;
  /** Judges the raw string. The first requirement to fail is the one reported. */
  readonly accepts: (value: string) => boolean;
}

export interface ConfigVariable {
  readonly name: string;
  readonly requirements: ReadonlyArray<ConfigRequirement>;
}

export interface OptionalConfigVariable extends ConfigVariable {
  /**
   * Optional integrations do not all assign the same meaning to an empty
   * environment entry. Choose explicitly whether `""` means "not configured"
   * or is a present value that must satisfy the requirements.
   */
  readonly emptyValue: "absent" | "validate";
}

/**
 * A required public value.
 *
 * "Absent" means unset or exactly empty. A whitespace-only value is present and
 * therefore judged by the requirements, which is how a variable someone set to
 * a space reports the clause it violates instead of claiming to be unset.
 */
export function requiredString(
  variable: ConfigVariable,
): Config.Config<string> {
  return Config.mapOrFail(optionalRawValue(variable, "absent"), (value) =>
    value === undefined ? Either.left(missing(variable)) : Either.right(value),
  );
}

/** A required value the rest of the process may only hold redacted. */
export function requiredSecret(
  variable: ConfigVariable,
): Config.Config<Redacted.Redacted<string>> {
  return Config.map(requiredString(variable), Redacted.make);
}

/** An optional public value with an explicit policy for `""`. */
export function optionalString(
  variable: OptionalConfigVariable,
): Config.Config<string | undefined> {
  return optionalRawValue(variable, variable.emptyValue);
}

/**
 * An optional secret.
 *
 * Absent and invalid stay different answers: absent is "this integration is not
 * configured", which a caller may legitimately treat as a fail-closed state,
 * while a value that violates a requirement is a mistake and throws.
 */
export function optionalSecret(
  variable: OptionalConfigVariable,
): Config.Config<Redacted.Redacted<string> | undefined> {
  return Config.map(optionalRawValue(variable, variable.emptyValue), (value) =>
    value === undefined ? undefined : Redacted.make(value),
  );
}

/**
 * A variable that must not be set at all.
 *
 * For the credentials this repository refuses rather than accepts: an SDK that
 * would silently fall back to a long-lived ambient token has to fail loudly
 * instead, and the failure belongs with the rest of the configuration read so
 * one error covers it. The reason is rendered without a `NAME:` prefix because
 * there is no value at that path to describe — the finding is that the name
 * exists.
 */
export function refusedVariable(
  name: string,
  reason: string,
): Config.Config<undefined> {
  return Config.mapOrFail(
    Config.option(Config.string(name)),
    (found: Option.Option<string>) =>
      Option.getOrElse(found, () => "") === ""
        ? Either.right(undefined)
        : Either.left(ConfigError.InvalidData([], reason)),
  );
}

export interface ParsedConfigVariable<A> {
  readonly name: string;
  /**
   * The literal clause completing "<NAME> …" when `parse` rejects the raw
   * value. One clause rather than an ordered list: a parse either produced the
   * domain value or it did not, so there is no second complaint to sequence.
   */
  readonly requirement: string;
  /**
   * Converts a present raw value, or returns `undefined` to report
   * `requirement`. `undefined` is the rejection signal, so `A` may not itself
   * include it.
   */
  readonly parse: (value: string) => A | undefined;
  /** What the process uses when the variable is unset or empty. */
  readonly fallback: A;
}

/**
 * An optional variable the process holds as a domain value rather than a
 * string, over a default the code documents.
 *
 * The check and the conversion are one pass on purpose. A predicate that judges
 * the raw string plus a separate mapper that converts it can disagree, and the
 * disagreement is the worst kind: a value that passed validation and then
 * became something else. `parse` returning `undefined` *is* the rejection, so
 * there is only ever one answer about a given input.
 *
 * Unset and empty both mean "not configured" here, without the
 * `emptyValue` choice the string readers offer. Every variable read this way
 * has a documented default, so a deployment that blanks one is asking for that
 * default rather than making a mistake worth failing over. A value that is
 * present and not empty is judged, which is how a variable set to whitespace
 * reports the clause it violates instead of silently taking the default.
 */
export function optionalParsed<A>(
  variable: ParsedConfigVariable<A>,
): Config.Config<A> {
  return Config.mapOrFail(
    Config.option(Config.string(variable.name)),
    (found: Option.Option<string>) => {
      const raw: string = Option.getOrElse(found, () => "");
      if (raw === "") {
        return Either.right(variable.fallback);
      }
      const parsed: A | undefined = variable.parse(raw);
      return parsed === undefined
        ? Either.left(
            ConfigError.InvalidData([variable.name], variable.requirement),
          )
        : Either.right(parsed);
    },
  );
}

/** Convenience for the common "any non-blank value" requirement. */
export function nonBlank(requirement: string): ConfigRequirement {
  return { requirement, accepts: (value: string) => value.trim() !== "" };
}

/** Convenience for the copy-paste mistake that leaves a newline behind. */
export function noSurroundingWhitespace(): ConfigRequirement {
  return {
    requirement: "must not have leading or trailing whitespace",
    accepts: (value: string) => value === value.trim(),
  };
}

function optionalRawValue(
  variable: ConfigVariable,
  emptyValue: OptionalConfigVariable["emptyValue"],
): Config.Config<string | undefined> {
  return Config.mapOrFail(
    Config.option(Config.string(variable.name)),
    (found: Option.Option<string>) => {
      if (Option.isNone(found)) {
        return Either.right(undefined);
      }
      const raw: string = found.value;
      if (raw === "" && emptyValue === "absent") {
        return Either.right(undefined);
      }
      const violated = variable.requirements.find(
        (requirement) => !requirement.accepts(raw),
      );
      return violated === undefined
        ? Either.right(raw)
        : Either.left(
            ConfigError.InvalidData([variable.name], violated.requirement),
          );
    },
  );
}

/**
 * An unset required variable is told everything it has to satisfy, not just the
 * first clause: there is no value to have violated one in particular, and the
 * operator about to write it wants the whole shape.
 */
function missing(variable: ConfigVariable): ConfigError.ConfigError {
  const clauses: string = variable.requirements
    .map((requirement) => requirement.requirement)
    .join("; ");
  return ConfigError.MissingData(
    [variable.name],
    clauses === "" ? "is not set" : `is not set; ${clauses}`,
  );
}
