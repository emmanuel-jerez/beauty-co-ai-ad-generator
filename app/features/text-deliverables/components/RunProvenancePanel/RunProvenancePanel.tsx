import { generationUsageSchema } from "~/schemas/generation";

import type { RunProvenancePanelProps } from "./RunProvenancePanel.types";

/**
 * The safe provenance one run exposes (§4.5): the exact sources it was
 * allowed to read, each published output's prompt/model/response/usage
 * lineage, and the persisted provider-operation ledger. Identifiers and
 * authored-safe classifications only — never provider payloads.
 */
export function RunProvenancePanel({
  sources,
  providerOperations,
  outputs,
}: RunProvenancePanelProps) {
  return (
    <details className="rounded-md border border-border p-4">
      <summary className="cursor-pointer font-medium">
        Sources and provenance
      </summary>
      <div className="mt-3 grid gap-4">
        <section className="grid gap-1" aria-label="Selected sources">
          <h3 className="text-sm font-medium">Selected sources</h3>
          {sources.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No sources were attached.
            </p>
          ) : (
            <ul className="grid gap-1 text-xs">
              {sources.map((source, index) => (
                <li key={index}>
                  {source.kind} · {source.purpose} · {source.selectionMethod}
                  {source.assetId === null ? "" : ` · asset ${source.assetId}`}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="grid gap-1" aria-label="Output lineage">
          <h3 className="text-sm font-medium">Output lineage</h3>
          {outputs.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No output has been published.
            </p>
          ) : (
            <ul className="grid gap-1 text-xs">
              {outputs.map((output) => (
                <li key={output.id} className="break-all">
                  Version {output.versionNumber} · prompt version{" "}
                  {output.promptVersionId} · model route version{" "}
                  {output.modelRouteVersionId} · response{" "}
                  {output.providerResponseId} · {usageSummary(output.usage)}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="grid gap-1" aria-label="Provider operations">
          <h3 className="text-sm font-medium">Provider operations</h3>
          <ul className="grid gap-1 text-xs">
            {providerOperations.map((operation) => (
              <li key={operation.operationId} className="break-all">
                {operation.kind} · {operation.status} · route version{" "}
                {operation.modelRouteVersionId}
                {operation.providerResponseId === null
                  ? ""
                  : ` · response ${operation.providerResponseId}`}
                {operation.lastErrorCode === null
                  ? ""
                  : ` · ${operation.lastErrorCode}`}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </details>
  );
}

function usageSummary(usage: unknown): string {
  const parsed = generationUsageSchema.safeParse(usage);
  if (!parsed.success) return "usage unavailable";
  return `${String(parsed.data.totalTokens)} tokens`;
}
