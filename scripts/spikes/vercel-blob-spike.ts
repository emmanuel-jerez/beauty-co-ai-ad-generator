/**
 * Answers the two Blob questions MR-07 needs and the docs cannot settle.
 *
 * 1. Whether a private blob fetched through a presigned GET carries the
 *    security response headers. Vercel documents that header set under public
 *    storage, and the private-storage guidance sets `nosniff` by hand in every
 *    example — which implies the platform is not adding it. Invariant 8 says
 *    uploaded active content is never rendered, so the answer decides whether
 *    a presigned URL may ever point at anything but a re-encoded raster.
 * 2. Whether the ETag is a content hash. Blob runs on S3, and S3 multipart
 *    ETags are the MD5 of concatenated part MD5s with a part count appended —
 *    not a hash of the bytes. Section 14 requires recorded and verified
 *    checksums, so if this confirms, the checksum is a SHA-256 we compute and
 *    the ETag stays a change-detection token.
 *
 * `pnpm spike:blob --dry-run` explains both without contacting anything.
 */
import { createHash } from "node:crypto";
import process from "node:process";

import {
  exitCodeFor,
  formatProbeReport,
  runProbe,
  type Probe,
  type ProbeOutcome,
  type ProbeReport,
} from "./probe-runner";

const PREFIX = "spike/blob-probe";

/** Headers invariant 8 would rely on if a presigned URL ever served an original. */
const SECURITY_HEADERS = [
  "content-security-policy",
  "x-frame-options",
  "x-content-type-options",
  "content-disposition",
] as const;

interface PutResult {
  readonly url: string;
  readonly pathname: string;
  readonly etag: string;
}

interface BlobModule {
  put(
    pathname: string,
    body: Buffer,
    options: Record<string, unknown>,
  ): Promise<unknown>;
  issueSignedToken(options: Record<string, unknown>): Promise<unknown>;
  presignUrl(
    token: unknown,
    options: Record<string, unknown>,
  ): Promise<unknown>;
  del(url: string): Promise<void>;
}

function hasFunctions(value: unknown, keys: readonly string[]): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return keys.every((key) => typeof Reflect.get(value, key) === "function");
}

function isBlobModule(value: unknown): value is BlobModule {
  return hasFunctions(value, ["put", "issueSignedToken", "presignUrl", "del"]);
}

function isPutResult(value: unknown): value is PutResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return ["url", "pathname", "etag"].every(
    (key) => typeof Reflect.get(value, key) === "string",
  );
}

function readPresignedUrl(value: unknown): string {
  if (typeof value === "object" && value !== null) {
    const url = Reflect.get(value, "presignedUrl");
    if (typeof url === "string") {
      return url;
    }
  }
  throw new Error("presignUrl did not return a presignedUrl string.");
}

/**
 * A missing package downgrades to a dry run. An installed package whose
 * surface does not match is a loud failure instead: silently degrading to a
 * dry run would read as "nothing to report" on a run that was meant to
 * produce evidence.
 */
async function loadBlobModule(): Promise<BlobModule | null> {
  const specifier = "@vercel/blob";
  let loaded: unknown;
  try {
    loaded = await import(specifier);
  } catch {
    return null;
  }
  if (!isBlobModule(loaded)) {
    throw new Error(
      "@vercel/blob is installed but does not expose put, issueSignedToken, presignUrl and del; the SDK surface this spike was written against has moved. Update the spike before trusting any of its answers.",
    );
  }
  return loaded;
}

const PROBES: readonly Probe[] = [
  {
    id: "presigned-get-headers",
    question:
      "Does a private blob fetched by presigned GET carry CSP, X-Frame-Options, nosniff and content-disposition?",
    gating: false,
    onFail:
      "A presigned URL may only ever point at bytes we re-encoded. Previews stay raster-only and originals are never linked directly — which invariant 8 already requires, so this tightens a rule rather than changing the plan.",
  },
  {
    id: "svg-disposition",
    question:
      "Is an SVG served with an explicit attachment disposition from a private store?",
    gating: false,
    onFail:
      "SVG must never reach a browser from the store. Rasterise on ingest and keep the original unlinked.",
  },
  {
    id: "multipart-etag",
    question:
      "Is the ETag a hash of the content, for single and multipart uploads?",
    gating: false,
    onFail:
      "Confirms the checksum design: record a SHA-256 computed during processing and keep the ETag for ifMatch and ifNoneMatch only.",
  },
];

function probeById(id: string): Probe {
  const found = PROBES.find((probe) => probe.id === id);
  if (found === undefined) {
    throw new Error(`Unknown probe id: ${id}`);
  }
  return found;
}

async function putPrivate(
  sdk: BlobModule,
  pathname: string,
  body: Buffer,
  contentType: string,
  options: Record<string, unknown> = {},
): Promise<PutResult> {
  const result: unknown = await sdk.put(pathname, body, {
    access: "private",
    contentType,
    addRandomSuffix: true,
    ...options,
  });
  if (!isPutResult(result)) {
    throw new Error("put() returned a value without url, pathname and etag.");
  }
  return result;
}

async function presignedGet(
  sdk: BlobModule,
  pathname: string,
): Promise<string> {
  const token: unknown = await sdk.issueSignedToken({
    pathname,
    operations: ["get"],
    validUntil: Date.now() + 5 * 60 * 1000,
  });
  return readPresignedUrl(
    await sdk.presignUrl(token, {
      operation: "get",
      pathname,
      access: "private",
    }),
  );
}

async function headersFor(url: string): Promise<Map<string, string>> {
  const response = await fetch(url);
  const headers = new Map<string, string>();
  for (const name of SECURITY_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  return headers;
}

async function probePresignedHeaders(sdk: BlobModule): Promise<ProbeOutcome> {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const blob = await putPrivate(sdk, `${PREFIX}/probe.png`, png, "image/png");
  try {
    const headers = await headersFor(await presignedGet(sdk, blob.pathname));
    const missing = SECURITY_HEADERS.filter((name) => !headers.has(name));
    const present = [...headers.entries()]
      .map(([name, value]) => `${name}: ${value}`)
      .join(" | ");

    return missing.length === 0
      ? { status: "pass", detail: present }
      : {
          status: "fail",
          detail: `Missing ${missing.join(", ")}. Present: ${present || "none"}`,
        };
  } finally {
    await sdk.del(blob.url);
  }
}

async function probeSvgDisposition(sdk: BlobModule): Promise<ProbeOutcome> {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><text>probe</text></svg>',
  );
  const blob = await putPrivate(
    sdk,
    `${PREFIX}/probe.svg`,
    svg,
    "image/svg+xml",
  );
  try {
    const headers = await headersFor(await presignedGet(sdk, blob.pathname));
    const disposition = headers.get("content-disposition");
    if (disposition === undefined) {
      // No header is the dangerous case, not a neutral one: a browser
      // navigating to the URL renders the SVG inline by default.
      return {
        status: "fail",
        detail:
          "No Content-Disposition header; browsers render SVG inline by default when the URL is opened directly.",
      };
    }
    return {
      status: disposition.startsWith("attachment") ? "pass" : "fail",
      detail: `content-disposition: ${disposition}`,
    };
  } finally {
    await sdk.del(blob.url);
  }
}

async function probeMultipartEtag(sdk: BlobModule): Promise<ProbeOutcome> {
  // Multipart is opt-in in the SDK: without `multipart: true`, even a large
  // buffer uploads as a single part and the probe would compare two
  // single-part ETags while claiming otherwise. Size alone triggers nothing.
  const large = Buffer.alloc(6 * 1024 * 1024, 7);
  const small = Buffer.from("small body");

  const smallBlob = await putPrivate(
    sdk,
    `${PREFIX}/small.bin`,
    small,
    "application/octet-stream",
  );
  const largeBlob = await putPrivate(
    sdk,
    `${PREFIX}/large.bin`,
    large,
    "application/octet-stream",
    { multipart: true },
  );

  try {
    const smallMd5 = createHash("md5").update(small).digest("hex");
    const largeMd5 = createHash("md5").update(large).digest("hex");
    const normalise = (etag: string): string => etag.replaceAll('"', "");

    const smallMatches = normalise(smallBlob.etag) === smallMd5;
    const largeMatches = normalise(largeBlob.etag) === largeMd5;

    return {
      status: smallMatches && largeMatches ? "pass" : "fail",
      detail:
        `single-part etag ${normalise(smallBlob.etag)} ${smallMatches ? "==" : "!="} md5; ` +
        `multipart 6MB etag ${normalise(largeBlob.etag)} ${largeMatches ? "==" : "!="} md5`,
    };
  } finally {
    await sdk.del(smallBlob.url);
    await sdk.del(largeBlob.url);
  }
}

function describeDryRun(): string {
  const lines = ["DRY RUN — nothing was contacted.", ""];
  for (const probe of PROBES) {
    lines.push(probe.id);
    lines.push(`      Q: ${probe.question}`);
    lines.push(`      Whatever it shows: ${probe.onFail}`);
    lines.push("");
  }
  lines.push(
    "Every probe writes under `spike/` and deletes what it wrote.",
    "To run for real: `vercel env pull` for VERCEL_OIDC_TOKEN, and set",
    "BLOB_STORE_ID explicitly — the pull does not deliver it (measured",
    "2026-08-20); `vercel blob list-stores` prints it.",
  );
  return lines.join("\n");
}

async function main(): Promise<void> {
  const dryRunRequested = process.argv.includes("--dry-run");
  const sdk = dryRunRequested ? null : await loadBlobModule();

  if (sdk === null) {
    if (!dryRunRequested) {
      console.log("@vercel/blob is not installed, so this is a dry run.\n");
    }
    console.log(describeDryRun());
    return;
  }

  const reports: ProbeReport[] = [
    await runProbe(probeById("presigned-get-headers"), () =>
      probePresignedHeaders(sdk),
    ),
    await runProbe(probeById("svg-disposition"), () =>
      probeSvgDisposition(sdk),
    ),
    await runProbe(probeById("multipart-etag"), () => probeMultipartEtag(sdk)),
  ];

  console.log(formatProbeReport(reports));
  process.exitCode = exitCodeFor(reports);
}

await main();
