import type {
  AdvertorialOutputContent,
  AdvertorialOutputViewProps,
} from "./AdvertorialOutputView.types";

/**
 * One immutable advertorial version as readable narrative. Everything here is
 * model-generated content rendered strictly as text — never markup — and the
 * version itself is never edited in place: refinement is a later version.
 */
export function AdvertorialOutputView({ content }: AdvertorialOutputViewProps) {
  return (
    <article className="grid max-w-3xl gap-4 rounded-md border border-border p-5">
      <h3 className="text-2xl font-semibold tracking-tight">
        {content.headline}
      </h3>
      {content.sections.map((section, index) => (
        <AdvertorialSection key={index} section={section} />
      ))}
      {content.callToAction === undefined ? null : (
        <p className="font-medium">{content.callToAction}</p>
      )}
    </article>
  );
}

function AdvertorialSection({
  section,
}: {
  readonly section: AdvertorialOutputContent["sections"][number];
}) {
  return (
    <section className="grid gap-1">
      {section.heading === undefined ? null : (
        <h4 className="font-medium">{section.heading}</h4>
      )}
      <p className="whitespace-pre-wrap text-sm leading-6">{section.body}</p>
    </section>
  );
}
