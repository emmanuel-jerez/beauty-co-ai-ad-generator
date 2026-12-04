# Beauty Co. Growth Creative AI Workspace

## Product, Architecture, and Implementation Brief

**Status:** Source-of-truth handoff for a specialized AI coding agent or software architect  
**Version:** 1.2\
**Date:** 2026-08-27\
**Audience:** AI coding agents, software architects, technical leads, and product designers

---

## 1. Directive to the Implementing Agent

Treat this document as the current product and architecture source of truth.

When information conflicts, use this priority order:

1. The original business goal and end-to-end growth-team workflow
2. The architectural and scope decisions documented here
3. The supplied UI mockups

The mockups represent an early concept for an individual generation form. They illustrate approximately 25–30% of the intended product and must not be treated as the complete information architecture or workflow specification.

Do not reduce this product to four independent prompt forms. It is a centralized, governed, AI-powered creative workspace that manages brand knowledge, product knowledge, connected campaign journeys, generated assets, iteration, approvals, retention, and audit history.

Do not invent unresolved product decisions. Keep unresolved values configurable and call them out when implementation requires a decision.

---

## 2. Executive Summary

Build an internal web application for the Beauty Co. growth team that turns competitive creative references, approved brand and product knowledge, campaign angles, and funnel details into consistent, on-brand advertising assets.

The application must enable employees to:

- Generate individual deliverables such as advertorials, top-of-funnel ads, bottom-of-funnel ads, and creator briefs.
- Generate a connected **Full Journey** in which multiple deliverables share the same product, audience, angle, offer, funnel, evidence, and visual direction.
- Upload and manage product documentation, brand guidelines, scientific substantiation, legal restrictions, approved and rejected examples, product photography, fonts, badges, colors, and creative templates.
- Reuse approved Library assets without repeatedly uploading the same source material.
- Produce actual copy and image assets, not merely descriptions of hypothetical assets.
- Iterate conversationally while preserving version history and source lineage.
- Explicitly approve, export, promote, retain, or delete generated work.
- Keep temporary experimentation separate from the approved reference Library.
- Provide a shared home base where the team can see work in progress, review outputs, and understand how an output was produced.

The system is internal-only, invitation-only, and intentionally designed for a small team. Expected usage is approximately 10 users, 20 at the extreme, with roughly 3 concurrent users under normal conditions.

---

## 3. Product Goal

Create a reliable growth-creative operating system that allows the growth team to move quickly without requiring repeated one-off intervention from the brand team, while still enforcing Beauty Co.’s approved tone, product facts, scientific language, visual identity, and legal restrictions.

The desired experience is:

> An employee chooses a product, audience, funnel, offer, and creative angle; supplies several relevant benchmarks when needed; and receives a coherent set of Beauty-Co-ready creative assets grounded in approved company knowledge. The employee can then iterate, review, approve, and export the work without losing history or mixing drafts into the permanent reference Library.

The quality target described in the original vision is approximately 90% usable on first generation, with human refinement handling the remaining work. This is a product target, not a guaranteed model-performance claim, and must be validated through evaluations.

---

## 4. Product Objectives

### 4.1 Brand consistency

- Apply the same approved product facts and scientific explanations across every deliverable.
- Use Beauty Co.’s tone of voice, visual system, approved colors, fonts, badges, photography, and templates.
- Teach the system with both approved examples and explicit negative examples.
- Flag or reject content that violates known brand or legal constraints.

### 4.2 Creative production speed

- Reduce the manual effort required to translate competitive inspiration into Beauty Co. creative.
- Support batches such as 40 bottom-of-funnel statics without requiring 40 manual requests.
- Permit partial success and individual retry within large batches.

### 4.3 Connected campaign journeys

- Generate advertorials, BOF statics, TOF concepts, and creator briefs from one shared campaign brief.
- Keep messaging, offer, evidence, audience, and visual direction consistent across the journey.
- Allow both Full Journey and individual-deliverable workflows.

### 4.4 Centralized knowledge

- Establish one approved Library for product, brand, legal, scientific, visual, template, and benchmark material.
- Track versions, approvals, superseded references, ownership, and deletion.
- Prevent unapproved or temporary assets from silently influencing future generations.

### 4.5 Human control and traceability

- Preserve every generation and iteration as a versioned record.
- Record who initiated, reviewed, approved, promoted, exported, or deleted an asset.
- Record the prompt version, model configuration, source assets, workflow ID, response ID, and usage associated with every generation.
- Require an explicit human action before a temporary result becomes a permanent reference.
- Remember prior generated concepts and their human outcomes so an intentional retry can avoid a recent failed attempt without treating all recurring ideas as permanently forbidden.

---

## 5. Primary Users and Roles

The application is for employees only.

Required capabilities include:

- **Creator:** starts workflows, supplies campaign direction, reviews generations, and iterates.
- **Reviewer:** approves final deliverables and determines whether an asset may enter the Library.
- **Administrator:** manages products, brand rules, users, retention policies, integrations, and Library governance.

The exact role names and permission matrix remain configurable. Every authorization decision must be enforced server-side, regardless of what the UI hides.

Authentication and access policy are locked as:

- Clerk authentication, Google SSO only
- Invitation-only accounts
- Public signup disabled
- Application access scopes held in Clerk, on each person's public metadata,
  and read from the verified session token

**Changed 2026-08-18, by owner decision.** This list previously required Clerk
organizations and roles synchronized into Neon. The workspace is single-tenant —
"the application is for employees only", above — so an organization per employer
was scoping a dimension that has exactly one value, and it cost a third role
Clerk only sells with a paid add-on. Authorization is now the same shape the
`growth-team-analytics` repository uses: a scope list on the person in Clerk,
surfaced to the session token, checked server-side on every decision.

What that trades away is worth stating. Nothing in Neon records what someone was
allowed to do at a given moment, so an audit entry can name the actor but not
the authority they acted under. And re-introducing tenant scoping later means
backfilling a scope key onto populated tables. Both were accepted knowingly.

---

## 6. Core Product Areas

### 6.1 Home

Show recent workflows, assets awaiting review, failed jobs, expiring temporary assets, and relevant team activity.

### 6.2 Library

Manage approved and candidate reference material:

- Product knowledge
- Brand guidelines
- Scientific and claims substantiation
- Legal rules and prohibited language
- Product photography
- Fonts, colors, badges, logos, and other design assets
- Approved advertorials and ads
- Explicit negative examples
- Creator-brief templates
- Audience and funnel guidance
- Competitive screenshots and uploaded references

Library assets must have ownership, category, product scope, approval status, version history, processing status, and retention metadata.

### 6.3 Campaign Journeys

Create a reusable campaign brief containing:

- Product
- Audience or demographic, such as 40+ or 55+
- Funnel destination, such as Amazon or Shopify
- Angle
- Offer or promotion
- Desired deliverables
- Quantities
- Benchmark references
- Required supporting claims
- Prohibited claims or language
- Visual direction
- Output placements and dimensions

A journey may produce multiple linked deliverables from this shared context.

### 6.4 Generation Workspace

Support:

- Advertorial
- TOF ad
- BOF ad
- Creator brief
- Full Journey

The workspace must provide structured inputs and a conversational iteration surface. Structured form values establish durable campaign context; conversation refines a generation without discarding that context.

### 6.5 Workflow Center

Show queued, running, waiting-for-approval, completed, partially completed, failed, cancelled, and retrying workflows.

For a batch, show progress such as `12 of 40 completed`, surface individual failures, and allow retry of failed items without regenerating successful items.

### 6.6 Approvals

Provide side-by-side review, version comparison, approval, rejection with feedback, and promotion controls.

### 6.7 Exports

Provide final packages, document exports, image downloads, and an export audit trail. Private files must be delivered through short-lived, authorized access rather than public object URLs.

### 6.8 Audit and Administration

Provide visibility into uploads, processing, generations, iterations, approvals, promotions, exports, deletions, and administrative changes.

---

## 7. Content-Type Requirements

### 7.1 Advertorial

Inputs should include product, audience, funnel, angle, benchmark references, optional survey/data material, desired structure, length, supporting claims, and restrictions.

Outputs should include editable narrative content, source lineage, version history, claims-review state, and export options.

### 7.2 TOF and BOF ads

These workflows must generate actual creative and copy. Relevant inputs include:

- Copy-only, image-only, or image-and-copy mode
- Quantity
- Placements, dimensions, or aspect ratios
- Visual style and layout direction
- Product photography and approved visual assets
- Offer and CTA
- Required badges or claims
- Text-overlay requirements
- Benchmark references

### 7.3 Creator brief

Inputs should include product, audience, angle, funnel, platform, target duration, deliverable format, deadline, talking points, required shots, required claims, prohibited claims, CTA, and product/reference assets.

The deadline is workflow metadata and may trigger reminders. It must not exist only as unstructured prompt text.

### 7.4 Full Journey

A Full Journey is a parent workflow that coordinates a coherent set of child outputs, such as:

1. Campaign strategy and message frame
2. Advertorial
3. BOF static set
4. TOF concepts
5. Creator or affiliate brief
6. Final review and export package

Child outputs inherit the parent campaign context. They retain their own versions and approval status while remaining linked to the journey.

---

## 8. Locked Technology Stack

| Concern                            | Locked technology                                     | Responsibility                                                                                                                                         |
| ---------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Full-stack application             | React Router, latest stable release in Framework Mode | Routing, server rendering where useful, loaders, actions, forms, and application backend/BFF; pin the installed version in the repository lockfile     |
| Language                           | TypeScript                                            | Application, workflow, validation, and infrastructure code                                                                                             |
| Validation                         | Zod                                                   | Shared request, form, environment, webhook, and structured-output validation                                                                           |
| UI foundation                      | Tailwind CSS + shadcn/ui                              | Internal dashboard components and design system foundation                                                                                             |
| Hosting/runtime                    | Vercel Pro                                            | Web deployment, serverless execution, runtime configuration, and previews                                                                              |
| Durable orchestration              | Vercel Workflows                                      | Multi-step generation, processing, approvals, retries, waiting, and cleanup                                                                            |
| Scheduled work                     | Vercel Cron                                           | Reconciliation, expiration, cleanup, and scheduled reminders only                                                                                      |
| Relational database                | Neon Postgres                                         | Business source of truth, metadata, lifecycle state, versions, approvals, and audit records                                                            |
| ORM and migrations                 | Drizzle ORM                                           | Typed persistence and controlled schema migrations                                                                                                     |
| Authentication                     | Clerk                                                 | Invitation-only employee identity, Google SSO, and the access scopes authorization reads                                                               |
| Canonical file storage             | Vercel Blob, private store                            | Original uploads, generated assets, safe previews, and exports                                                                                         |
| Upload interface                   | Native React Router surface over `@vercel/blob`       | Browser upload UI, driving direct-to-Blob presigned uploads (decided 2026-08-24, D-P2-2)                                                               |
| File processing                    | Vercel Sandbox running sharp                          | Validation, metadata extraction, SHA-256 checksums, and safe raster preview generation in an isolated, egress-denied microVM (decided 2026-08-20, D-8) |
| AI text and multimodal layer       | OpenAI Responses API                                  | Generation, multimodal analysis, structured outputs, and model tool calls                                                                              |
| Retrieval                          | OpenAI File Search                                    | Retrieval over approved permanent textual references                                                                                                   |
| Image generation/editing           | OpenAI image generation                               | Static creative generation and editing                                                                                                                 |
| Application observability          | Vercel Observability                                  | Runtime and application-level operational visibility                                                                                                   |
| Error monitoring                   | Sentry                                                | Exceptions, traces, and actionable error diagnostics                                                                                                   |
| Source control and CI/CD authority | GitLab + GitLab CI/CD pipelines                       | Type checking, linting, tests, migration gates, and deployment gates                                                                                   |
| Unit/component testing             | Vitest + React Testing Library                        | Business logic, utilities, hooks, forms, and components                                                                                                |
| Browser testing                    | Playwright in CI only                                 | End-to-end testing against the web application                                                                                                         |

### 8.1 Backend boundary

React Router loaders and actions are the application backend/BFF. Do not add Express, NestJS, or another API service unless a demonstrated requirement cannot be met by the existing runtime.

### 8.2 CI/CD boundary

GitLab is the source-control and CI authority. Vercel is the deployment and runtime authority.

Production database migrations must run in a controlled GitLab pipeline stage. They must not run automatically on every Vercel build.

### 8.3 Playwright boundary

Playwright is permitted only for browser testing in CI. It is not part of the production agent, production workflow runtime, or competitive-webpage inspiration system.

---

## 9. System Architecture

```mermaid
flowchart TD
    U["Employee"] --> RR["React Router application on Vercel"]
    RR --> C["Clerk authentication and access scopes"]
    RR --> N["Neon Postgres via Drizzle"]
    RR --> W["Vercel Workflows"]
    RR --> UP["Browser upload session"]
    UP --> Q["Private Blob quarantine prefix"]
    Q --> SBX["Vercel Sandbox processing (sharp, egress denied)"]
    SBX --> W
    W --> P["Safe Blob preview and derivative prefixes"]
    W --> O["OpenAI Responses API"]
    O --> FS["OpenAI File Search for approved references"]
    O --> IG["OpenAI image generation"]
    W --> N
    W --> BLOB["Private Blob generated and export prefixes"]
    RR --> VO["Vercel Observability"]
    RR --> SE["Sentry"]
```

### 9.1 Sources of truth

- **Neon is the business source of truth** for workflow state, ownership, versions, approvals, retention, audit history, and integration identifiers.
- **The private Vercel Blob store is the canonical byte store** for original files, generated binary assets, previews, and exports.
- **OpenAI vector stores are derived retrieval indexes**, not canonical storage.
- **Vercel workflow logs are operational records**, not the sole record of business state.

Never store large binary file contents in Neon. Store object identifiers, metadata, checksums, processing state, and lineage.

---

## 10. Reference Ingestion Workflow

1. A server action validates the session's access scopes, intended asset purpose, file allowlist, and maximum size.
2. The server generates the asset ID and blob pathname.
3. The server creates an uploader and audit record in Neon.
4. The browser uploads directly to a private `quarantine/` object through a narrowly scoped, time-limited upload authorization.
5. The client or callback confirms upload completion and checksum metadata.
6. A durable workflow starts an isolated Vercel Sandbox for processing: seeded with sharp, its network policy tightened to `deny-all` before any untrusted byte enters, and the quarantined original moved in over the Sandbox control plane. The sandbox holds no storage credential and cannot reach the network while it holds untrusted bytes (§14, §18.2).
7. Inside the sandbox, sharp validates the file, extracts metadata, computes the SHA-256 checksum of record, and re-encodes supported images — SVG included — into safe raster previews. Documents are not rasterized: they get non-visual treatment (icon, filename, metadata) in the UI, and their textual content still reaches File Search after approval (§15). Owner decision, 2026-08-20 (D-8).
8. The application reads the results back over the control plane and, within a single workflow step, writes each derivative into the preview and derivative prefixes, then records processing results and changes the asset to `ready` or `rejected`. Derivative bytes never cross a step boundary; only identifiers do (§17).
9. A human may approve a ready candidate as a Library reference.
10. Only after approval is eligible textual material synchronized to OpenAI File Search.

The UI must expose at least these processing states:

```text
uploading -> quarantined -> processing -> ready
                                      -> rejected
```

Agents and users must not consume a quarantined or unprocessed file as a trusted reference.

---

## 11. Generation Workflow

1. The user creates or opens a campaign journey.
2. The user selects approved Library references and may upload temporary workflow-specific references.
3. A React Router action validates the request with Zod and authorizes it against the scopes the verified Clerk session carries.
4. Within a database transaction, the application creates the generation request and an outbox event.
5. A dispatcher starts the Vercel Workflow using a deterministic idempotency key.
6. The workflow resolves the product, audience, funnel, brand rules, claims rules, template, selected sources, prompt version, and model configuration.
7. The workflow loads the applicable novelty policy, proposes a versioned candidate creative direction, and compares it with reserved concepts in the active cycle and eligible historical fingerprints (§15.6).
8. Before a candidate proceeds to full generation, the application atomically checks and reserves its creative fingerprint so concurrent runs cannot independently select the same concept.
9. The workflow calls OpenAI for the output, computes the output fingerprint, and evaluates quality, brand safety, and novelty. An unacceptable candidate returns to step 7 within a bounded attempt budget.
10. The workflow records response identifiers and usage.
11. Text results are stored as structured, versioned records in Neon. Generated images and exportable files are stored in the private Blob store.
12. Every generated result defaults to temporary retention.
13. The application exposes completion, failure, retry, and approval-required state through authorized in-app views.
14. The user may iterate, approve final, promote to Library, export, or delete.

React Router requests must not remain open while an entire long-running workflow completes. The UI should observe durable workflow state through loaders, revalidation, polling, or another supported server-mediated update pattern.

---

## 12. Iteration and Versioning

Iteration must create a new version or child generation. It must never overwrite the prior output.

Each iteration records:

- Parent generation/version
- User feedback
- Structured campaign context
- Source asset IDs and versions
- Prompt template and prompt version
- Model configuration
- OpenAI response ID
- Workflow ID
- Initiating user
- Timestamps
- Token and image usage
- Output data and stored objects
- Approval and retention status
- The candidate's semantic creative fingerprint, separate canonical exact-copy hash, their policy versions and expirations, nearest historical matches, similarity evidence, and novelty outcome

The conversational UI refines a versioned workflow; it is not an ephemeral chat window disconnected from business records.

An explicit retry after an unsatisfactory result starts a new child generation. It must receive the active cycle's earlier attempts and recorded feedback as avoidance context, rather than silently issuing the same request again. Approved and rejected historical concepts also inform later cycles while their avoidance cooldown is active. The system may expose a prior match and support an authorized, audited reuse path when revisiting it is intentional.

---

## 13. Asset Lifecycle and Retention

Generated assets are temporary by default.

An asset must carry independent fields for at least:

- `processingStatus`
- `workflowStatus`
- `retentionClass`
- `referenceStatus`
- `expiresAt`
- `deletedAt`
- `approvedAt`
- `approvedBy`

Recommended conceptual values:

```text
processingStatus: uploading | quarantined | processing | ready | rejected
workflowStatus: draft | queued | running | waiting_for_approval | completed | failed | cancelled
retentionClass: temporary | permanent
referenceStatus: none | candidate | approved | rejected | superseded
```

Required transitions include:

```text
generated temporary -> iterated
generated temporary -> approved final
generated temporary -> promoted to Library
generated temporary -> expired -> deleted
approved reference -> superseded
approved reference -> removed -> de-indexed
```

Promotion to the Library must be an explicit, authorized human action. Iteration, download, or final approval must not implicitly promote an asset as future reference material.

Deletion and reconciliation must remove derived blobs and OpenAI retrieval entries where applicable while preserving the minimum non-sensitive audit record required to explain what happened.

Creative-memory policy has four independent lifecycle controls:

- **Asset retention:** how long generated copy, images, and exportable files remain available.
- **Semantic-fingerprint retention:** how long the minimum representation and outcome needed for concept-similarity detection and audit may remain.
- **Avoidance cooldown:** how long a prior concept is blocked or penalized during later generation.
- **Exact-copy-hash retention:** how long a separate, keyed one-way canonical hash remains available to detect an exact copy after the output and semantic fingerprint are gone.

Deleting temporary output bytes does not automatically erase a still-authorized semantic fingerprint or exact-copy hash, and retaining either representation must not make the deleted output recoverable. A semantic fingerprint supports similarity policy only; the separate exact-copy hash supports equality checks only and must not become retrieval material. Each representation records its canonicalization or fingerprint schema, algorithm or model version, hash-key version where applicable, policy version, creation time, and expiration; hash keys remain in the application's secret boundary, never in the generation record. The canonicalization, hash algorithm, and key version together identify an exact-copy comparison cohort.

An effective avoidance cooldown cannot outlive the usable semantic fingerprint that enforces it. A policy must either retain that representation through the promised cooldown or explicitly end and audit the cooldown when semantic-fingerprint retention expires; it must not continue claiming that an unenforceable block is active.

Exact-copy protection has its own configured lifetime and does not expire merely because the novelty cooldown or semantic fingerprint expires. Its canonical hash and complete comparison cohort must remain executable for that entire lifetime. Every candidate must be canonicalized and hashed under every cohort with unexpired protected hashes, then compared only with hashes from that cohort; a match in any cohort blocks the candidate unless reuse is authorized. Rotation establishes a new current cohort, but the application must retain every older canonicalizer, algorithm implementation, and key needed for that fan-out until its last dependent hash expires. It must prohibit a canonicalization, algorithm, or key change when it cannot keep all active cohorts executable. Inability to evaluate any active cohort makes the whole exact-copy check `failed_unknown`, never permission to treat the candidate as new. At the configured end of the exact-copy policy, the application deletes the hash; when no protected hashes depend on a cohort, it may retire that cohort and its key. Both actions record that the corresponding coverage ended, and the application must not claim coverage after deletion. Before hash expiry, bypass requires an explicit, authorized, audited reuse decision.

Cooldown or exact-copy-policy expiry can make a prior idea eligible again, but it does not authorize use of deleted source material, erase lineage, or weaken brand, claims, or legal rules. Those rules come from governed policy, not from retaining prior generations. More generally, every generation-history restriction must identify the minimum representation that enforces it and retain that representation for the full period in which the application claims the restriction is active.

---

## 14. Object Storage Organization

Bytes live in a private Vercel Blob store. Use server-generated pathnames. Do not permit clients to choose arbitrary final pathnames.

Recommended prefixes:

```text
quarantine/{assetId}/
library/{assetId}/{versionId}/
generated/{workflowId}/
previews/{assetId}/
exports/{exportId}/
```

The organization segment these prefixes used to carry went with the
organization model (§5). The pathnames stay server-generated, which is the
property that actually matters here: a client that cannot choose a pathname
cannot reach another asset's objects by guessing one.

Requirements:

- A private store. Read and write both require authentication, and no publicly readable URL for a stored object exists.
- Encryption at rest, provided by the platform as AES-256.
- Access narrowed by environment, operation, and object. Separate stores per environment; `operations` limits a grant to `get`, `head`, `put`, or `delete`; and every URL handed to a browser authorizes exactly one pathname. A grant may be scoped to a single pathname or to the whole store, and a store-wide one is legitimate only where its signing half never leaves the server.
- Checksums recorded and verified. The checksum of record is a SHA-256 computed during processing: the store's ETag is not a content hash once an upload is multipart (measured 2026-08-20 — a composite `<md5>-N`), so the ETag serves conditional requests only, and conditional writes (`ifMatch`) make an overwrite fail rather than race.
- File-type and size allowlists enforced server-side, embedded in the upload grant so the platform rejects a violating upload rather than trusting the client.
- Scheduled deletion for temporary and abandoned quarantine objects, run as a Vercel Cron sweep (§17). The store has no lifecycle-rule engine, so expiry is application-owned and leaves an audit trail.
- Overwrite protection rather than object versioning. A write to an existing pathname fails unless it explicitly opts in, which is how §12's "outputs are never overwritten" is enforced at the storage layer; a new version is a new pathname.
- Short-lived authorized downloads and previews, as presigned URLs the browser fetches directly. A presigned URL may only ever point at bytes the application re-encoded, never at an original: measured 2026-08-20, the private store serves presigned GETs `Content-Disposition: inline` with no `X-Frame-Options` (a CSP and `nosniff` are present), so the store's headers are not the safe-preview boundary.
- No long-lived public URLs.
- No execution or direct rendering of uploaded HTML, SVG, scripts, or other active content.
- The UI renders safe generated JPEG, PNG, or WebP previews rather than arbitrary originals.

The processing sandbox never holds a storage credential. The workflow moves bytes in and out over the Sandbox control plane while the sandbox's network policy is `deny-all`, and the application writes results back itself from a durable workflow step (§10, §17). There is no third-party principal with any store access to revoke or audit.

Malware scanning is a post-launch priority, but the asset-processing workflow must include a clear hook where scanning can be inserted before an asset becomes `ready`.

---

## 15. OpenAI Architecture

Use the OpenAI Responses API as the primary AI interface. Official OpenAI documentation recommends Responses for new projects and describes it as the unified interface for agent-like, multimodal applications.

### 15.1 Responsibilities

- Text and multimodal generation
- Structured outputs validated by Zod
- Analysis of directly supplied documents and images
- Retrieval through File Search over approved references
- Image generation and editing
- Multi-turn iteration where useful

### 15.2 Retrieval policy

- Only approved, permanent reference assets enter OpenAI File Search.
- Temporary workflow inputs may be analyzed directly for that workflow but must not be silently added to the permanent vector store.
- Generated outputs must not automatically become retrieval material.
- Use metadata filters including product, brand, language, asset ID, version ID, category, and approval state.
- Removing, superseding, or deleting an approved reference must trigger de-indexing or reconciliation.
- Do not add a separate vector database at launch.

Images do not require a separate image-vector database at launch. Use direct vision analysis where appropriate, and optionally generate searchable captions or OCR text as derived metadata.

### 15.3 Model policy

Do not hard-code a single model throughout the codebase. Use a versioned model-routing configuration with at least:

- Low-cost extraction/classification route
- Default strategy and creative route
- Higher-quality escalation or review route
- Image generation/editing route

The exact text-model routing policy is not yet locked. Select it through representative evaluations before production. Keep the initial image model configurable as well, even when using the current recommended OpenAI image model.

### 15.4 Orchestration boundary

Vercel Workflows remains the business-process orchestrator. OpenAI background responses and webhooks may be used inside a workflow, but OpenAI must not become the sole owner of approval state, retries, retention, or business lifecycle.

### 15.5 Evaluation requirement

Before production, create an evaluation set containing:

- Approved brand documents
- Product knowledge and scientific language
- Good creative examples
- Explicit negative examples
- Prohibited claims
- Ambiguous or adversarial instructions
- Representative advertorial, TOF, BOF, and creator-brief requests
- Expected structured outputs and human quality ratings

Track quality by prompt version and model route. Do not treat subjective anecdotal success as sufficient production validation.

The evaluation harness must also use held-out, human-labeled pairs and batches to measure duplicate detection, false negatives, false positives, first-generation acceptance, quality after novelty filtering, and whether bounded retries improve a result rather than merely making it different. Version the embedding model, distance function, thresholds, structured comparison features, judge configuration, prompt, and policy used for every reported result.

### 15.6 Novelty-aware generation and creative memory

Owner decision D-9 (2026-08-27): use the existing stack for novelty-aware generation rather than introducing another database or orchestration service.

- Neon is the source of truth for generated concepts, immutable lineage, human feedback and outcomes, cooldown eligibility, separate exact-copy hashes, reservations, and audit history.
- pgvector inside Neon stores semantic fingerprints and supports exact similarity search at the expected initial scale. Add an approximate index or a dedicated vector service only if measured latency, corpus size, or operational evidence justifies it.
- OpenAI provides generation, embeddings, and an optional structured comparison or judging step. Embedding distance is retrieval evidence, not proof that two ideas are the same.
- Vercel Workflows performs the durable multi-step generation and retry process behind the Neon transaction and transactional outbox boundary. Provider replay must be safe through application-owned idempotency and atomic check-and-reserve behavior.
- A project-owned evaluation harness, grounded in human labels, decides whether policies and model routes are dependable enough to ship. Provider dashboards are supplementary, not the acceptance authority.

Novelty decisions must combine multiple signals appropriate to the deliverable: canonical exact-copy hashes, semantic similarity, structured creative attributes such as angle or hook, current campaign context, and recorded human outcomes. Equality within any active exact-copy comparison cohort is the exact-copy signal; it is not evidence of semantic similarity, and the raw canonical content must not be retained with the hash. Candidate evaluation fans out across every cohort that still has unexpired protected hashes, so version rotation cannot strand earlier equality evidence. Within an active generation or iteration cycle, a prior attempt is ineligible unless the user explicitly authorizes reuse. Across later cycles, approved and rejected concepts are blocked or penalized only while their configured cooldown applies.

Novelty is a quality constraint, not the primary objective. After bounded candidate attempts, the workflow must prefer a result that clears the configured quality and brand-safety floor over increasingly weak output produced only to be different. It must record a terminal novelty outcome such as `novel`, `similar_with_disclosure`, `authorized_reuse`, `no_acceptable_candidate`, or `failed_unknown` rather than hiding the tradeoff. A provider or comparison failure is never evidence that a candidate is novel, and fingerprints from incompatible versioned embedding spaces must not be compared as though they were equivalent.

Official references:

- [Responses API migration guidance](https://developers.openai.com/api/docs/guides/migrate-to-responses)
- [File Search guide](https://developers.openai.com/api/docs/guides/tools-file-search)
- [Image generation guide](https://developers.openai.com/api/docs/guides/tools-image-generation)
- [Webhooks guide](https://developers.openai.com/api/docs/guides/webhooks)
- [Evaluation getting started](https://developers.openai.com/api/docs/guides/evaluation-getting-started)
- [OpenAI model catalog](https://developers.openai.com/api/docs/models)

---

## 16. Webpage and Browser Scope

The original meeting discussed pasting a competitor webpage URL and having the agent inspect it. A later architectural decision intentionally removes that capability from the current product scope.

For the current implementation, users may:

- Choose an approved reference from the Library.
- Upload a screenshot, image, PDF, document, or other supported file.
- Paste relevant reference text.

The application must not claim to visit or understand an arbitrary webpage URL. Do not add Playwright, Chromium, browser automation, OpenAI computer use, or a webpage-inspiration crawler to the production runtime.

If URL ingestion is reconsidered later, it must be designed as a separate security-reviewed capability rather than being quietly embedded in the benchmark field.

---

## 17. Workflow Reliability

Required reliability patterns:

- Write business state to Neon before starting external work.
- Use a transactional outbox pattern so generation requests cannot be lost between database commit and workflow launch.
- Use deterministic idempotency keys for uploads, workflow starts, OpenAI calls where applicable, and callbacks.
- Make novelty check-and-reserve atomic in Neon so retries and concurrent workflow steps cannot both claim the same candidate.
- Pass IDs between workflow steps rather than blobs, full prompts, or signed URLs.
- Verify OpenAI webhook signatures and the store's upload-completion callback signature.
- Deduplicate webhook delivery.
- After upload completion commits its outbox event, attempt processing immediately in request-scoped background work; keep the outbox row and scheduled reconciliation as the durable recovery path.
- Define bounded retries and terminal failure states.
- Support manual retry and cancellation.
- Preserve partial successes in batch workflows.
- Store approval decisions before resuming a waiting workflow.
- Run scheduled cleanup and reconciliation through Vercel Cron.
- Reconcile Neon, the Blob store, sandbox processing results, OpenAI vector stores, and workflow state.

No Redis or separate queue vendor is required at the expected scale unless measured behavior demonstrates a need.

---

## 18. Authorization and Security

### 18.1 Access enforcement

- Every loader, action, workflow, and webhook continuation authorizes server-side, from the verified Clerk session — never from a value the browser supplied.
- Access scopes come from the session token. No database row grants or withholds access, so a stale or missing row can never widen someone's reach.
- A session carrying no recognized scope is denied, not defaulted. An unrecognized scope is dropped rather than honoured.
- The UI hiding a control is never the enforcement; the server-side check is.

### 18.2 Storage access

The application authenticates to the Blob store with the OIDC token Vercel injects and rotates, paired with the store ID. No long-lived static storage token may remain in the application runtime.

Removing it is an explicit act, not a default. Creating a store adds a long-lived read-write token to the project as a fallback, preselected for Production and Preview, so an operator who accepts the defaults ends up with exactly the permanent credential this section forbids. Deselect it at creation or delete it afterwards, and treat its continued presence as a misconfiguration.

That matters because of how the browser upload path behaves: only the presigned flow can run on OIDC, since the older client-token flow signs its tokens with the read-write token itself and therefore cannot. Browser uploads must use the presigned route helper and its client counterpart. With the static token genuinely gone, a broken OIDC setup fails loudly; with it left in place, the same break silently falls back to the permanent credential and nothing reports it.

Storage calls must be made within request scope. In a Vercel Function the OIDC token arrives per request rather than in the process environment, so a module-level storage call has no credential to find.

The processing sandbox holds no storage credential at all (§14).

### 18.3 Upload security

- Server-generated object pathnames
- File-type and size allowlists
- Checksums
- Complete uploader and audit records
- Private quarantine
- Safe previews
- No direct active-content rendering
- No agent access before processing succeeds

### 18.4 Secrets

- Store remaining application secrets in Vercel sensitive environment variables.
- Separate production and non-production credentials.
- Never send secrets, raw sensitive documents, complete prompts, or long-lived file URLs to logs or external integrations.

---

## 19. In-App Lifecycle Visibility and Observability

### 19.1 In-app workflow status

The application is the primary delivery surface. Authorized employees must be
able to find and act on material lifecycle events without relying on an
external message. At minimum, the relevant in-app workspace, queue, or activity
view must surface:

- Upload rejection
- Workflow start
- Workflow completion
- Partial batch completion
- Terminal failure
- Manual retry required
- Approval requested
- Approval accepted or rejected
- Export completed
- Temporary asset expiration or cleanup where operationally useful
- Reconciliation failures

These states must remain durable across navigation and request termination,
link to the authorized application record, and reveal no private file URL or
sensitive content to an unauthorized session.

### 19.2 Observability

Use Vercel Observability and Sentry with correlation identifiers for:

- Request
- Asset
- Workflow
- Generation
- OpenAI response
- Sandbox processing job

Logs should prefer identifiers and state transitions over raw document contents or prompts.

Useful operational metrics include:

- Upload and processing success rates
- Generation latency
- Batch success and partial-failure rates
- OpenAI usage and estimated cost by workflow type
- First-generation acceptance rate
- Average iterations before approval
- Approval and rejection reasons
- Temporary-asset cleanup success
- Orphaned blob and vector-index counts

### 19.3 Deferred external messaging

**Changed 2026-08-27, by owner decision.** Slack delivery is a possible future
feature, not part of initial production or a near-term implementation phase.
Before it is scheduled, product and engineering must settle which events merit
interruption, destination and app ownership, authentication and deep-link
behavior, content limits, retry and deduplication semantics, observability, and
whether the integration provides enough value beyond the in-app Workflow
Center.

---

## 20. Data Model Blueprint

The final schema may refine names, but it should represent these concepts explicitly:

- `users`
- `products`
- `audiences`
- `funnels`
- `brand_rules`
- `claim_rules`
- `prompt_templates`
- `prompt_versions`
- `assets`
- `asset_versions`
- `asset_uploads`
- `asset_processing_jobs`
- `library_collections`
- `library_collection_items`
- `campaign_journeys`
- `campaign_briefs`
- `generation_workflows`
- `generation_runs`
- `generation_versions`
- `generation_sources`
- `generation_fingerprints`
- `generation_exact_copy_hashes`
- `generation_novelty_decisions`
- `approvals`
- `exports`
- `usage_records`
- `audit_events`
- `outbox_events`

Important relationships:

- Products own or reference approved product knowledge and visual assets.
- Campaign journeys own a shared campaign brief.
- Generation runs belong to a journey or standalone request.
- Generation versions form a parent-child lineage.
- Generation sources point to exact asset versions, not only logical assets.
- Generation fingerprints preserve the versioned comparison representation, human outcome, retention eligibility, and cooldown state without making generated output a Library reference.
- Generation exact-copy hashes preserve only the independently versioned, non-reconstructable equality signal, its non-secret comparison-cohort identifier, and its policy lifetime. The cohort registry identifies the versioned canonicalizer, hash algorithm, and secret key needed to evaluate candidates while dependent hashes remain protected; expiry deletes the hash without erasing the safe audit event that coverage ended.
- Novelty decisions point to the candidate and compared generations, preserve the policy and evidence used, and record reservations or authorized reuse.
- Approvals target immutable generation or asset versions.
- Audit events retain the actor, action, target, timestamp, and safe metadata. The actor is a `users` row; the scopes they held are not recorded (§5).

Use database constraints for state validity, uniqueness, and referential integrity. Do not rely exclusively on TypeScript checks for invariants that Postgres can enforce.

---

## 21. UI and Interaction Requirements

The early mockups may be reused as the individual-generation entry surface, with these changes:

- Add a Full Journey option.
- Replace “drop a link” with `Choose from Library`, `Upload new`, and optionally `Paste reference text`.
- Support multiple benchmark references.
- Show upload and processing state before allowing use.
- Add audience/demographic, offer, output mode, dimensions, placements, and brand-asset selection where relevant.
- Make generation asynchronous and show durable job progress.
- Present real generated images and copy in a reviewable gallery.
- Make Iterate open a conversational, versioned refinement flow.
- Provide explicit `Approve final`, `Add to Library`, `Export`, and `Delete` controls.
- Display temporary-retention status and expiration.
- Provide source/provenance details without overwhelming the default view.
- Use semantic controls, keyboard navigation, visible focus, status announcements, and more than color alone to indicate selection.

The application shell should provide navigation to Home, Library, Journeys, Workflows, Approvals, Exports, and Administration according to authorization.

---

## 22. Testing and Delivery

### 22.1 GitLab pipeline

The GitLab pipeline should gate production delivery with:

1. Dependency installation using the repository lockfile
2. Type checking
3. Linting
4. Unit tests
5. Component tests
6. Production build
7. Drizzle migration validation
8. Playwright browser tests against an appropriate deployed or preview environment
9. Controlled production migration stage
10. Vercel production deployment or promotion

Exact preview-deployment sequencing may be adjusted, but failed required checks must prevent production promotion.

### 22.2 Test priorities

- Access-scope authorization
- Zod validation parity between client and server
- Upload authorization and object-key generation
- Asset lifecycle transitions
- Idempotency and webhook deduplication
- Atomic novelty reservation, replay, cooldown expiry, exact-copy multi-cohort comparison before and after canonicalizer, algorithm, or key rotation, retention and unavailability, and quality-floor behavior
- Workflow retry and cancellation
- Partial batch completion
- Approval and promotion rules
- Temporary asset expiration and deletion
- OpenAI vector-store synchronization and removal
- No direct rendering of unsafe uploads
- Audit completeness
- End-to-end generation and iteration flows

---

## 23. Recommended Code Organization

Keep route modules thin and business logic testable outside React components.

One reasonable organization is:

```text
app/
  routes/                 React Router route modules
  components/             shared UI components
  features/               product-oriented UI and client logic
  schemas/                shared Zod schemas
  server/
    auth/                  Clerk and authorization services
    db/                    Drizzle schema, queries, and transactions
    assets/                Blob, upload, and sandbox-processing boundaries
    ai/                    OpenAI client, prompts, routing, and eval hooks
    workflows/             workflow launchers and business services
    audit/                 audit recording
  workflows/              durable Vercel Workflow definitions
tests/
  e2e/                     Playwright CI tests
```

This structure is guidance, not a reason to force abstractions prematurely. Preserve explicit service boundaries even if the exact directories evolve.

---

## 24. Explicit Non-Goals for Initial Production

Do not add these without new evidence and approval:

- Public user signup
- A public Blob store, or any publicly readable stored object
- Production browser automation or Chromium
- Arbitrary webpage inspiration or crawling
- A separate Express or NestJS backend
- A separate vector database such as Pinecone
- Redis or another queue vendor
- Kubernetes
- CloudFront or a public CDN
- A digital asset management vendor
- A second workflow-orchestration vendor
- A separate LLM-observability vendor
- Direct rendering of uploaded HTML or SVG
- Automatic promotion of generated work into the Library

Malware scanning is intentionally deferred until post-launch, although its workflow insertion point must exist.

---

## 25. Implementation Phases

### Phase 1: Foundation

- React Router application shell
- Clerk authentication and access scopes
- Neon and Drizzle schema
- Vercel Blob private storage foundation
- GitLab pipeline
- Observability and Sentry
- Audit and outbox foundations

### Phase 2: Library ingestion

- Direct-to-Blob browser uploads
- Quarantine and Vercel Sandbox processing
- Safe previews
- Library review and approval
- OpenAI File Search synchronization for approved references

### Phase 3: Individual generation

- Advertorial workflow
- BOF workflow
- TOF workflow
- Creator-brief workflow
- Temporary outputs
- OpenAI text and image generation
- Novelty foundation: semantic fingerprints, exact-copy hashes, active-cycle avoidance, atomic reservation, and evaluation-harness baseline
- Workflow Center and in-app lifecycle visibility

### Phase 4: Iteration and governance

- Conversational versioning
- Historical approved/rejected feedback, configurable cooldowns, similarity disclosure, and authorized reuse
- Approval queues
- Promotion to Library
- Finalization and export
- Retention and cleanup
- Reconciliation jobs

### Phase 5: Full Journey and batch maturity

- Parent/child journey orchestration
- Large batch progress and partial retry
- Cross-deliverable consistency
- Version comparison
- Evaluation dashboards and quality metrics
- Large-batch novelty, diversity, quality, and cooldown-effectiveness metrics

### Post-launch hardening

- Malware scanning
- Additional compliance controls if required
- Document rasterization (a custom sandbox image with a PDF-capable libvips) only if the workspace demonstrates a real need for visual document previews
- Additional infrastructure only when operational metrics justify it

---

## 26. Definition of Done for the Initial Production System

The initial production system is not complete unless:

- Only invited, authorized employees can access it.
- Every authorization decision is enforced server-side, from the verified session.
- Employees can manage approved product, brand, claims, and creative references in the Library.
- Uploads remain private and unusable until validation succeeds.
- Employees can generate all four individual deliverable types.
- TOF and BOF workflows can produce actual image assets and copy.
- Generated assets are temporary by default.
- Every iteration preserves history and provenance.
- An intentional retry avoids earlier attempts in its active cycle, and later cycles apply the configured historical cooldown without lowering the required quality and brand-safety floor.
- Exact-copy checks retain each keyed canonical hash and its executable comparison cohort for the configured protection lifetime, evaluate every active cohort, fail closed if any cohort is unexpectedly unavailable, and require an audited decision for reuse before expiry.
- Promotion to Library requires explicit authorized action.
- Long-running generation survives request termination and supports failure/retry states.
- Batch jobs preserve partial success.
- Private files are never exposed through permanent public URLs.
- Temporary assets expire and are deleted according to policy.
- Removed references are reconciled out of OpenAI File Search.
- All material user and system actions generate audit records.
- Material workflow events remain visible and actionable in authorized in-app views.
- GitLab checks and controlled migrations gate production deployment.
- Playwright exists only in CI, never in the production agent runtime.
- Representative evals demonstrate acceptable brand, product, claims, and creative quality.

---

## 27. Decisions Still Requiring Explicit Resolution

These are not permission to stall foundational work. Keep them configurable and raise them when their implementation becomes necessary:

1. Exact OpenAI text-model routing by task and escalation tier
2. Final retention windows for temporary uploads, generations, previews, exports, and quarantine failures
3. Exact file-type and file-size allowlists — the in-house tier's measured input coverage (2026-08-20) is JPEG, PNG, WebP, AVIF, GIF, TIFF, and SVG; HEIC and PDF are not rasterizable (§10), and the format census of the team's real corpus is still owed here
4. Final Clerk/Neon role-permission matrix
5. ~~Production and non-production regional placement~~ — resolved 2026-08-17: us-east-1 / `iad1`
6. ~~Formal approval of the storage access model~~ — approved 2026-08-19: private Vercel Blob store, OIDC-authenticated, no long-lived static storage token
7. Final document export formats
8. Full Journey dependency rules and which child outputs are mandatory
9. Per-user generation budgets and concurrency limits
10. Legal, DPA, and vendor-retention review for OpenAI (Transloadit dropped 2026-08-20 with the in-house processing decision, D-8; no upload byte leaves Vercel-owned infrastructure for processing)
11. ~~Upload interface library~~ — resolved 2026-08-24 (D-P2-2): a native React Router surface over the existing `@vercel/blob` presigned client, not Uppy. Phase 1 had already implemented the whole transport — the prepare route, the presigned browser client, the Ed25519 completion callback, the intent records, and the expiry sweep — so adopting Uppy would have meant adding a dependency and adapting it to a transport that was finished, rather than gaining one. The upload UI is a file input, a drop target, and a queue; Uppy's value is the transport and provider integrations this application must not have (§10 admits files from a person's machine only).
12. Novelty-policy values: embedding model and dimensions, distance function, semantic thresholds, structured comparison features, optional judge route, outcome-specific cooldown durations, semantic-fingerprint-retention windows, exact-copy canonicalization/hash/key versions and rotation, exact-copy-hash-retention windows, and authorized-reuse permissions
13. pgvector enablement in generated migrations and GitLab CI's Postgres service, including the measured point at which exact search should gain an approximate index
14. Vercel Workflow replay and top-level deduplication mechanics for generation starts, plus the project-owned evaluation harness's storage and execution boundary

Do not silently make these irreversible in code. Use configuration, documented defaults, and migration-safe data structures.

---

## 28. Final Architectural Conclusion

The locked stack is appropriately sized for an internal application with approximately three concurrent users and occasional batch-heavy AI workflows. It provides durable execution, strong file ownership, explicit lifecycle management, and room for the product to mature without introducing unnecessary services.

The central engineering challenge is not raw concurrency. It is maintaining clean boundaries among:

- Approved knowledge and temporary inspiration
- Business records and binary files
- Individual outputs and connected journeys
- Agent iteration and immutable version history
- Short-term novelty avoidance and the legitimate recurrence of strong ideas
- AI execution and human approval
- Durable workflow state and transient provider state

If those boundaries are implemented faithfully, the existing stack is sufficient for the intended production application. The next design and implementation work should build the complete workspace around those boundaries rather than polishing the early four-form mockup as though it were the finished product.
