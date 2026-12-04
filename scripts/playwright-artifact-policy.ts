/**
 * Keep secret-bearing deployed smoke traces out of uploaded CI artifacts.
 *
 * E2E_BASE_URL is the mode switch for the already-deployed target. That mode
 * initializes each test jar with a derived Vercel bypass cookie and signs in a
 * real Clerk test user, so its trace archives can contain credentials and
 * session material. Local traces remain useful and are not uploaded by this
 * repository's pipeline.
 */
export function playwrightTraceMode(
  externalBaseURL: string | undefined,
): "off" | "retain-on-failure" {
  return externalBaseURL === undefined ? "retain-on-failure" : "off";
}
