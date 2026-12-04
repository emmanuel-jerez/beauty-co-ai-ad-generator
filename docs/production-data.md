# Production Data

**Nothing outside the deployed application writes production rows.**

The application itself writes them constantly — that is what it is for, and its
scheduled routes (docs/AGENTS.md § Scheduled jobs) do it unattended. Everything
else is the subject here, and for everything else the answer is nothing: no
pipeline job, no local command, no agent, and no wrapper that could be talked
into one. Production's _schema_ at least has one authorized path outside the
application, the manual `production-migration` job that invariant 11 exists to
protect. Its _rows_ have none. That is not an omission waiting to be filled in
— it is the posture, and [`docs/secrets.md`](./secrets.md) is where the
credential half of it is enforced.

So when a production row has to change and the application is not what changes
it, a person changes it in the Neon console, deliberately, and writes down here
what they did. This document is the ledger of those acts. An empty ledger is the
expected steady state.

## Why there is no mechanism

A one-off gated job modelled on `production-migration` would work. It would also
leave behind a general capability — _a pipeline may write production data_ — and
the cost of that capability is not the first job, which somebody reviews
carefully, but every later one that finds the door already open and needs no
argument to walk through it. Deleting ten rows once is not worth buying that.

A person in the console is slow, unrepeatable, and leaves no code behind. For
something that should happen rarely, those are the properties being bought
rather than the price. If production data ever has to change on a schedule, that
is a decision to make on its own terms, with its own review — not a precedent to
inherit from a cleanup.

## Recording an entry

One heading per act, newest last. Each entry states what was there, why it was
changed, who approved it, who ran it, and the exact statements that ran, so that
a reader who finds an unexpected gap in production can match it to a decision
instead of to an accident. Keep the statements even after they have run: they
are what makes the entry checkable.

**What was there is read from production, never derived from the code.** The
schema says what rows are possible, not which ones exist, and the two have
already diverged once here — see the note in the entry below about how its first
version got the inventory wrong. An entry written before the read is a
proposal, and it should say so until the read replaces it.

Never paste a connection string, a role password, or any other credential into
an entry. Identify rows by the variable that names them
(`E2E_CLERK_USER_EMAIL`) or by an id read at run time, never by a copied secret.

## Ledger

### 2026-08-25 — the rows preview wrote into production

**Status: run by Emi Jerez on 2026-08-25.** Twenty-one rows removed — three
assets, three upload records, fourteen audit entries, one outbox event, no
derivatives. Verified empty afterwards, with the one `users` row deliberately
left standing. The statements that ran are below.

**What put them there.** Until 2026-08-25 a single Vercel row carried
`DATABASE_URL` for Production and Preview together, so every preview deployment
read and wrote _production's_ database. That is fixed twice over now:
`deploy-preview` resolves the preview Neon branch from `NEON_PREVIEW_BRANCH_ID`
and hands it to the deployment, and any deployment whose `VERCEL_ENV` is not
`production` refuses to open a connection whose host is production's.
`preview-write-marker` and `preview-write-proof` turn the first of those from
configured into checked, on every `main` pipeline. See README § Delivery and
[`docs/secrets.md`](./secrets.md).

None of that removed what the misconfiguration had already written.

**What was actually there.** Three uploads of the same file, made by the owner
on a preview deployment while checking their own merge — the Library page landed
at 22:35 and the first upload followed an hour later.

| Asset       | Made        | Ended                     | Upload record | Bytes arrived |
| ----------- | ----------- | ------------------------- | ------------- | ------------- |
| `30b060b8…` | 08-24 23:39 | `rejected`, expired 01:00 | `e93b4672…`   | no            |
| `1ab62c77…` | 08-25 00:49 | `rejected`, expired 02:00 | `4d6096aa…`   | no            |
| `1d060a9e…` | 08-25 01:04 | stuck at `processing`     | `f89789f5…`   | yes, 01:04:19 |

Every one carried `created_by_user_id = e20865c2-f2fd-4aac-ba23-3acbc5542cda`,
the owner's own identity mirror and the only `users` row production has ever
held. Fourteen audit rows, read row by row rather than inferred from the total:
four for each abandoned upload, six for the one that completed. One outbox event,
the third asset's processing request, failed after a single attempt.

The shape of those fourteen corroborates the cause. Neither abandoned upload has
a `storage.upload.authorized` row; the one that completed does. So the first two
never got past the token handshake — which is exactly what a deployment carrying
the pre-`9fa6eb3` storage defect would do, and `9fa6eb3` merged at 00:26, between
the second attempt and the third.

**The expiry sweep had already done half the work, and that is worth keeping.**
The first two uploads never delivered bytes, so the hourly `storage-expiry` cron
claimed them on its unconfirmed-upload branch and rejected both — the
`asset.rejected` rows are stamped 01:00:48 and 02:00:11, roughly an hour and a
quarter after each upload was made, which is what an authorization window plus a
callback grace plus an hourly cron adds up to. (Those are the audit rows' own
timestamps, from the database clock; the intents' `expired_at` values are the
half-second-earlier instants the sweep passed in, so the two legitimately
differ.) The third did deliver, so its
quarantine window ran twenty-four hours from 01:04:19 and the sweep had not
reached it when the rows were removed. Three things follow: the sweep works in
production, it acts on exactly this kind of row, and a cleanup that had waited
another day would have found two more audit rows than this one did.

**Why the third upload never finished.** The outbox recorded "The quarantined
original could not be read." and gave up after one attempt. The likely
explanation, not established: the scheduled outbox dispatcher runs on the
_production_ deployment, which was still serving pre-`9fa6eb3` code — the commit
whose whole subject was that storage had never worked in a deployed environment
— while the preview deployment that wrote the bytes already had the fix. Whatever
the cause, the classification is the durable question: "could not be read" was
treated as terminal, which is correct for a permanent error and wrong for a
transient one, and whether the outbox can tell them apart is still unexamined.
Worth settling before anything depends on the outbox retrying.

**No synthetic identity was ever in production, and that is a finding of its
own.** `deploy-preview`, `E2E_BASE_URL`, `preview-smoke`, `E2E_CLERK_USER_EMAIL`
and the authenticated sign-in spec all landed together in `80c22e9`
(2026-08-21 00:30). The database split came at `8cb80d9` (2026-08-25 04:53).
Between them, counting `80c22e9` itself and stopping at the last commit before
the split, **twenty-five pushes to `main`** — history is linear there, so that is
twenty-five pipelines, each deploying a preview that read production's database,
each signing the smoke account in and reaching a protected page, which writes a
`users` row when none exists. The population is stated rather than left to be
re-derived: `git log --first-parent 80c22e9^..8cb80d9^`.

Production held no such row. Not one of the twenty-five wrote.

Why is unresolved, and the answer is in GitLab's pipeline history for `main` in
that window, which no agent machine can read. It matters beyond curiosity:
`preview-write-marker` and `preview-write-proof` both rest on that sign-in
writing that row. Since the split it demonstrably does — pipeline #2789778397
read a write at 16:54 on 2026-08-25 — so whatever it was did not survive the
split. Settle it before either job's green is read as evidence of anything
wider than the one thing it checks.

**How the first version of this entry got it wrong, recorded because the failure
is instructive.** It described one asset, one upload record, six-or-eight audit
rows, and a smoke identity to delete. Wrong in count, in ownership and in kind.
Every one of those specifics was derived from the application's code by an agent
and then confirmed as a plausible shape, rather than read from production —
which is the one thing no agent or developer machine may do, and precisely why
the inventory was supposed to be an operator observation. The entry's own first
requirement was that what is in production be established before anything is
proposed about it; it was not.

What made that cheap rather than costly: every statement it shipped was anchored
on `E2E_CLERK_USER_EMAIL`, and an address matching no row selects nothing. Run
verbatim, it would have deleted exactly zero rows. That safe-fail was designed
in and rehearsed for, and it is the only reason a wrong inventory produced a
correction instead of an incident.

**What was kept.** The owner's `users` row. It is as much a product of the
misconfiguration as anything else here — created 2026-08-19 01:32, two minutes
after a merge, by a preview deployment writing to production — and it stays
anyway. It is indistinguishable from the row a production sign-in writes, it is
exactly what invariant 13 says a `users` row is for, and the owner's next
production sign-in would recreate it. Deleting it would have been pointless
rather than dangerous: Clerk holds identity, Neon only mirrors it.

**Why the rest was removed rather than left.** None of it was user-visible — the
Library list is scoped to the uploader — so leaving it was defensible. The
argument against is that the alternative was waiting for the product's own delete
path, which `assets.deletedAt` gets from the Phase 2 approval work and Phase 4's
retention windows, leaving three dead uploads in production for two phases owned
by nobody. Removing them by hand cost one console session.

**Why by hand.** See _Why there is no mechanism_ above. Nothing was built; a
person ran the statements below once.

#### What ran

On the Neon `main` branch, which is production's, behind a copy-on-write branch
taken first. Anchored on the six ids read in the step before, not on a predicate
— once the rows were known there was nothing left to derive and nothing left to
get wrong.

The guard first. It proves the delete reaches every row of the incident and no
row outside it, by requiring each targeted count to equal its table's total:

```sql
SELECT
  (SELECT count(*) FROM assets
     WHERE id IN ('30b060b8-7206-4b3a-9514-0af2a24acf65',
                  '1ab62c77-3609-42cc-a219-ee4bf5e5536d',
                  '1d060a9e-50ee-4907-9c98-6c2a8fe42ffa'))        AS assets_targeted,
  (SELECT count(*) FROM assets)                                   AS assets_total,
  (SELECT count(*) FROM blob_upload_intents
     WHERE id IN ('e93b4672-d392-433d-807e-847f48808242',
                  '4d6096aa-113b-40e0-85e6-c9aeb6fd3d0b',
                  'f89789f5-e271-4af7-b8a9-088e6562ed8c'))        AS intents_targeted,
  (SELECT count(*) FROM blob_upload_intents)                      AS intents_total,
  (SELECT count(*) FROM audit_events
     WHERE target_id IN ('30b060b8-7206-4b3a-9514-0af2a24acf65',
                         '1ab62c77-3609-42cc-a219-ee4bf5e5536d',
                         '1d060a9e-50ee-4907-9c98-6c2a8fe42ffa',
                         'e93b4672-d392-433d-807e-847f48808242',
                         '4d6096aa-113b-40e0-85e6-c9aeb6fd3d0b',
                         'f89789f5-e271-4af7-b8a9-088e6562ed8c')) AS audit_targeted,
  (SELECT count(*) FROM audit_events)                             AS audit_total,
  (SELECT count(*) FROM outbox_events)                            AS outbox_total,
  (SELECT count(*) FROM users)                                    AS users_total;
```

It returned `3, 3, 3, 3, 14, 14, 1, 1` — every asset and every upload record in
production was an incident row, the six ids reached the entire audit table, and
`audit_total` being 14 rather than 16 confirmed the sweep had not yet reached the
third upload.

Then the removal. Upload records and derivatives before assets, because both
foreign keys are `ON DELETE RESTRICT`; audit first, because `target_id` carries
no foreign key at all and would have been left dangling rather than blocked.
There is no `DELETE FROM users` — the surviving row is never referenced.

```sql
BEGIN;

DELETE FROM asset_derivatives
  WHERE asset_id IN ('30b060b8-7206-4b3a-9514-0af2a24acf65',
                     '1ab62c77-3609-42cc-a219-ee4bf5e5536d',
                     '1d060a9e-50ee-4907-9c98-6c2a8fe42ffa');

DELETE FROM audit_events
  WHERE target_id IN ('30b060b8-7206-4b3a-9514-0af2a24acf65',
                      '1ab62c77-3609-42cc-a219-ee4bf5e5536d',
                      '1d060a9e-50ee-4907-9c98-6c2a8fe42ffa',
                      'e93b4672-d392-433d-807e-847f48808242',
                      '4d6096aa-113b-40e0-85e6-c9aeb6fd3d0b',
                      'f89789f5-e271-4af7-b8a9-088e6562ed8c');

DELETE FROM outbox_events
  WHERE payload->>'assetId' IN ('30b060b8-7206-4b3a-9514-0af2a24acf65',
                                '1ab62c77-3609-42cc-a219-ee4bf5e5536d',
                                '1d060a9e-50ee-4907-9c98-6c2a8fe42ffa');

DELETE FROM blob_upload_intents
  WHERE id IN ('e93b4672-d392-433d-807e-847f48808242',
               '4d6096aa-113b-40e0-85e6-c9aeb6fd3d0b',
               'f89789f5-e271-4af7-b8a9-088e6562ed8c');

DELETE FROM assets
  WHERE id IN ('30b060b8-7206-4b3a-9514-0af2a24acf65',
               '1ab62c77-3609-42cc-a219-ee4bf5e5536d',
               '1d060a9e-50ee-4907-9c98-6c2a8fe42ffa');

COMMIT;
```

**Verification.** Run after the commit:

```sql
SELECT
  (SELECT count(*) FROM assets)              AS assets,
  (SELECT count(*) FROM blob_upload_intents) AS intents,
  (SELECT count(*) FROM audit_events)        AS audit_events,
  (SELECT count(*) FROM outbox_events)       AS outbox_events,
  (SELECT count(*) FROM asset_derivatives)   AS derivatives,
  (SELECT count(*) FROM users)               AS users;
```

`0, 0, 0, 0, 0, 1`. The remaining row is the owner's. Because the whole incident
was every row in five of the six tables, unqualified counts are a complete check
here in a way they would not be in a larger database — a property of production
being one person and one week old, not of the method.

**Deleting from `audit_events` is deliberate and is the one uncomfortable part
of this.** That table is append-only in the sense that the application only ever
inserts into it, and history is the point. The product brief §13 is stricter
still: deletion must preserve "the minimum non-sensitive audit record required to
explain what happened", and the brief outranks this document.

This entry is that record, which is the whole argument for the deletion being
allowed. It is a weaker version of the argument than the first draft made, and
the difference should be visible rather than quietly smoothed over: those rows
recorded a real person's real actions, not a synthetic test account's. What makes
it hold anyway is that the actions were three attempts to upload one file into
the wrong database, all of which failed, and the account is the owner's own — so
the person whose history it is, is the person who decided to remove it, and this
entry explains it in more detail than fourteen rows could.

That is a claim about **this** incident and must not be read as precedent. When
the product's own delete path arrives (Phase 2 approval, Phase 4 retention), §13
governs it directly and the answer there is the opposite one: the audit trail of
a real deletion stays.

**What is not cleaned up here.** The bytes the third upload delivered, wherever
the preview deployment put them. Nothing in production references them now, they
are not in a store production serves from, and they cost nothing. If they matter
later, that is a separate and cheaper act than this one.

**Nothing recreates any of it.** The three uploads were manual, the preview
deployments that could reach production's database no longer exist, and the
smoke account — which never wrote here even when it could — now writes to the
preview branch by construction.
