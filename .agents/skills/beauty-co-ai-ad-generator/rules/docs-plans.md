# Docs And Plans

## Documentation

- Update user-facing docs when behavior, setup, scripts, examples, CLI help, or
  configuration guidance changes.
- Keep `docs/AGENTS.md` as the project/domain orientation for agents.
- Use `docs/` and the canonical shared rules under
  `.agents/skills/beauty-co-ai-ad-generator/rules/` for project guidance.

## Plans

A plan gives direction without pre-committing mechanics. The agent that
implements it is already in the code with the tools open, so it can settle a
file path, a column name, or an endpoint's real behavior far more cheaply and
reliably than a planner can predict one. Asserting those details in the plan
does not save that agent work; it replaces a check it would have made with a
premise it will not think to question, and a wrong premise gets built on
instead of caught.

So investigate deeply while planning, then be honest about what the
investigation actually established.

### Verified Facts Versus Leads

Every specific in a plan is one or the other:

- **Verified facts** are the small set the plan's own shape rests on: whether
  the work splits into more than one MR and in what order, whether a
  capability already exists or has to be built, whether an external API
  exposes the field the whole approach needs. Get one of these wrong and the
  plan is wrong rather than merely imprecise, so confirm each before writing
  it — read the file, run the command, check the vendor docs — and then state
  it flatly, as established.
- **Leads** are everything else, and they are most of the plan's research:
  which module probably holds the change, the helper that looks reusable, how
  a third-party endpoint likely paginates. Record them, they are genuinely
  useful, but write them as starting points to confirm rather than as
  conclusions.

Do not launder a lead into a verified fact by dropping the hedge for a cleaner
sentence. If confirming something at plan time was too expensive or was simply
not done, it is a lead: say so, and say what would settle it. A plan that
honestly marks ten leads is more useful than one that silently asserts ten
guesses.

### Writing The Plan

Use the templates in `references/execution-plan-template.md` for saved plans.

When creating implementation plans in chat or saved plan files:

- Include an **MR Breakdown** for any non-trivial implementation plan.
- Split larger work into logical GitLab merge requests by reviewer scope,
  dependency order, and conflict risk.
- For each proposed MR, state whether it can run in parallel, depends on another
  MR, or should merge first.
- Include a recommended merge order when there is more than one MR.
- For tiny single-scope changes, explicitly say that a single MR is
  recommended instead of inventing unnecessary splits.
- Treat the breakdown itself as resting on verified facts. A split is only as
  good as the dependency structure it was derived from, so confirm the
  dependencies and the conflict surface rather than inferring them from
  filenames.

When saving implementation plans as files:

- Save them under `docs/plans/`.
- Always use Markdown (`.md`) for durable plan artifacts.
- Keep plan content at requirements altitude: context, requirements, critical
  areas to investigate, and what "done" means for each MR.
- Avoid micro-step implementation checklists unless a detail is load-bearing.
  Prescribing the steps is how unverified mechanics get smuggled in, and it
  discourages the implementer from looking for itself.
- Name the areas the work touches and what to look for there, rather than
  dictating the edit.
- Give each MR entry acceptance criteria the implementer can check against the
  running system, not a description of the intended diff.
- Where a lead is load-bearing enough that the plan changes if it is wrong,
  say so explicitly, so the implementer knows to settle that one first and to
  come back rather than improvise.

### Implementing From A Plan

- Treat every specific in a plan as a lead unless the plan marks it verified,
  including in plans written before this rule existed. Confirm it in the code,
  the repository, or the vendor's documentation before building on it.
- Verify the leads an MR depends on up front, together, rather than
  discovering them one failure at a time.
- When a lead is wrong, stop and re-derive that part of the approach from what
  is actually there. Do not bend the code to fit the plan; the plan was a
  proposal and the repository is the authority.
- When a wrong lead changes the approach, the MR boundaries, or what is
  possible at all, correct that plan entry in the same branch and say so under
  `## What to watch` in the MR description. The next agent reads the plan, not
  this session.

### Plan Lifecycle While Implementing MRs

- When finishing the implementation of an MR from a saved plan, mark that
  MR's plan entry as done/complete in the same branch, before the MR is
  created. Do not leave it "in progress": the MR is the finished unit of
  work, and its plan entry is done once the MR merges. Anything that only
  becomes true after merge or human action goes in an explicit follow-up
  item instead.
- When implementing the plan's last remaining MR, delete the plan document
  in that same branch rather than marking it complete. Merging the final MR
  fulfills the entire plan, and this repo does not archive completed plans.
  Deleting it strands every comment and message string that named it, so
  `pnpm agent:check` fails until those mentions are removed too; search
  `app/`, `scripts/`, and `eslint-rules/` for the file's path in the same
  commit.
