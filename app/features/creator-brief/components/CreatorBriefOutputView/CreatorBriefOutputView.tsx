import type {
  CreatorBriefOutputContent,
  CreatorBriefOutputViewProps,
} from "./CreatorBriefOutputView.types";

/**
 * One immutable creator-brief version as a readable working document. All
 * creative fields are model-generated content rendered strictly as text; the
 * deadline beside them is governed workflow metadata from the request itself.
 */
export function CreatorBriefOutputView({
  content,
  deadlineAt,
}: CreatorBriefOutputViewProps) {
  return (
    <article className="grid max-w-3xl gap-4 rounded-md border border-border p-5">
      {deadlineAt === null ? null : (
        <p className="text-sm font-medium">
          Deadline:{" "}
          <time dateTime={deadlineAt.toISOString()}>
            {deadlineAt.toUTCString()}
          </time>
        </p>
      )}
      <section className="grid gap-1">
        <h4 className="font-medium">Overview</h4>
        <p className="whitespace-pre-wrap text-sm leading-6">
          {content.overview}
        </p>
      </section>
      <BulletSection label="Talking points" items={content.talkingPoints} />
      <ShotList shots={content.shotList} />
      {content.script === undefined ? null : (
        <section className="grid gap-1">
          <h4 className="font-medium">Suggested script</h4>
          <p className="whitespace-pre-wrap text-sm leading-6">
            {content.script}
          </p>
        </section>
      )}
      <p className="font-medium">{content.callToAction}</p>
      <div className="grid gap-4 md:grid-cols-2">
        <BulletSection
          label="Claims to include"
          items={content.claimsToInclude}
        />
        <BulletSection label="Claims to avoid" items={content.claimsToAvoid} />
      </div>
    </article>
  );
}

function BulletSection({
  label,
  items,
}: {
  readonly label: string;
  readonly items: readonly string[];
}) {
  if (items.length === 0) return null;
  return (
    <section className="grid gap-1">
      <h4 className="font-medium">{label}</h4>
      <ul className="list-disc pl-5 text-sm leading-6">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

function ShotList({
  shots,
}: {
  readonly shots: CreatorBriefOutputContent["shotList"];
}) {
  if (shots.length === 0) return null;
  return (
    <section className="grid gap-1">
      <h4 className="font-medium">Shot list</h4>
      <ol className="grid list-decimal gap-2 pl-5 text-sm leading-6">
        {shots.map((shot, index) => (
          <li key={index}>
            <p>{shot.description}</p>
            {shot.notes === undefined ? null : (
              <p className="text-muted-foreground">{shot.notes}</p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
