import { RouterContextProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The read that stands between Clerk and a `users` row.
 *
 * Two things here are logic rather than plumbing, and both decide what gets
 * written to Neon: which of a person's addresses counts as *the* address, and
 * what happens when Clerk returns something this workspace cannot store. The
 * network call itself is mocked — what a real Clerk instance returns is settled
 * by signing in, not by a unit test.
 *
 * Nothing here reads a scope. Scopes ride in the session token, never in an API
 * response, which is what keeps this call off the per-request path.
 */
const mocks = vi.hoisted(() => ({ getUser: vi.fn() }));

vi.mock("@clerk/react-router/server", () => ({
  clerkClient: () => ({ users: { getUser: mocks.getUser } }),
}));

const { fetchClerkIdentityProfile } = await import("./clerk-profile.server");

const identity = { clerkUserId: "user_123" };

/** Stands in for the argument object; the mocked client ignores it. */
const args: Parameters<typeof fetchClerkIdentityProfile>[0] = {
  request: new Request("https://example.com/"),
  params: {},
  url: new URL("https://example.com/"),
  pattern: "/",
  context: new RouterContextProvider(),
};

interface ClerkEmailStub {
  id: string;
  emailAddress: string;
}

function clerkUser(input: {
  emailAddresses: ClerkEmailStub[];
  primaryEmailAddressId: string | null;
  fullName: string | null;
}): unknown {
  return input;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue(
    clerkUser({
      emailAddresses: [
        { id: "idn_secondary", emailAddress: "ada.secondary@example.com" },
        { id: "idn_primary", emailAddress: "Ada@Example.com" },
      ],
      primaryEmailAddressId: "idn_primary",
      fullName: "Ada Lovelace",
    }),
  );
});

describe("fetchClerkIdentityProfile", () => {
  it("takes the primary address, normalized", async () => {
    await expect(fetchClerkIdentityProfile(args, identity)).resolves.toEqual({
      email: "ada@example.com",
      displayName: "Ada Lovelace",
    });

    expect(mocks.getUser).toHaveBeenCalledWith("user_123");
  });

  it("makes exactly one Clerk API call", async () => {
    // One read per synchronization, and synchronization runs at most once a day
    // per person. A second read here would be a per-person-per-day cost nobody
    // asked for.
    await fetchClerkIdentityProfile(args, identity);

    expect(mocks.getUser).toHaveBeenCalledTimes(1);
  });

  it("falls back to the only address when Clerk has marked no primary", async () => {
    // The window an invited user arrives in: Clerk marks an address primary once
    // it is verified, and one address is still one person's address.
    mocks.getUser.mockResolvedValue(
      clerkUser({
        emailAddresses: [{ id: "idn_1", emailAddress: "ada@example.com" }],
        primaryEmailAddressId: null,
        fullName: null,
      }),
    );

    await expect(fetchClerkIdentityProfile(args, identity)).resolves.toEqual({
      email: "ada@example.com",
      displayName: null,
    });
  });

  it("fails when Clerk knows no address for the person", async () => {
    mocks.getUser.mockResolvedValue(
      clerkUser({
        emailAddresses: [],
        primaryEmailAddressId: null,
        fullName: "Ada Lovelace",
      }),
    );

    await expect(
      fetchClerkIdentityProfile(args, identity),
    ).rejects.toThrowError(/email/u);
  });

  it("names the field but never the value when a profile is unusable", async () => {
    mocks.getUser.mockResolvedValue(
      clerkUser({
        emailAddresses: [{ id: "idn_1", emailAddress: "not-an-address" }],
        primaryEmailAddressId: "idn_1",
        fullName: null,
      }),
    );

    let message = "";
    try {
      await fetchClerkIdentityProfile(args, identity);
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("email");
    // A signed-in person's address does not belong in a server log, even when
    // the reason it is being logged is that it is malformed.
    expect(message).not.toContain("not-an-address");
  });
});
