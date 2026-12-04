import { AD_OUTPUT_MODE_LABELS } from "../../ad-output-items";
import { describeAdPlacement } from "../../ad-placements";
import type { AdBriefSummaryProps } from "./AdBriefSummary.types";

/** The committed §7.2 context a run was requested with, read from the workflow row. */
export function AdBriefSummary({ briefContext }: AdBriefSummaryProps) {
  return (
    <section className="grid gap-3" aria-labelledby="brief-heading">
      <h2 id="brief-heading" className="text-xl font-semibold">
        Committed brief
      </h2>
      <dl className="grid gap-2 text-sm md:grid-cols-2">
        <BriefFact
          label="Output mode"
          value={AD_OUTPUT_MODE_LABELS[briefContext.outputMode]}
        />
        <BriefFact label="Quantity" value={String(briefContext.quantity)} />
        <BriefFactList
          label="Placements"
          values={briefContext.placements.map(describeAdPlacement)}
        />
        <BriefFact label="Call to action" value={briefContext.callToAction} />
        <BriefFact label="Offer" value={briefContext.offer} />
        <BriefFact
          label="Visual style direction"
          value={briefContext.styleDirection}
        />
        <BriefFact
          label="Layout direction"
          value={briefContext.layoutDirection}
        />
        <BriefFact
          label="Text overlay requirements"
          value={briefContext.textOverlayRequirements}
        />
        <BriefFactList
          label="Required badges"
          values={briefContext.requiredBadges}
        />
        <BriefFactList
          label="Required claims"
          values={briefContext.requiredClaims}
        />
        <BriefFactList
          label="Prohibited claims"
          values={briefContext.prohibitedClaims}
        />
      </dl>
    </section>
  );
}

function BriefFact({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string | undefined;
}) {
  if (value === undefined) return null;
  return (
    <div className="rounded-md border border-border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap">{value}</dd>
    </div>
  );
}

function BriefFactList({
  label,
  values,
}: {
  readonly label: string;
  readonly values: readonly string[];
}) {
  if (values.length === 0) return null;
  return (
    <div className="rounded-md border border-border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>
        <ul className="list-disc pl-5">
          {values.map((value) => (
            <li key={value}>{value}</li>
          ))}
        </ul>
      </dd>
    </div>
  );
}
