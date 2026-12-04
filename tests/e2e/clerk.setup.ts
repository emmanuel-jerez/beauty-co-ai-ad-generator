import { clerkSetup } from "@clerk/testing/playwright";
import { test as setup } from "@playwright/test";

// Trades CLERK_SECRET_KEY for a Clerk Testing Token once, before any spec.
// Every project depends on this one, so a run missing the Clerk keys fails
// here, named, rather than inside whichever spec signs in first. Testing
// Tokens exist only on development instances — which is why the smoke targets
// a preview deployment (development-instance keys) and never production.
setup.describe.configure({ mode: "serial" });

setup("obtain a Clerk testing token", async () => {
  await clerkSetup();
});
