import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userForSignin } from "../src/auth/routes.ts";
import { makeSvc } from "../src/db.ts";

const svcWith = (vars: Record<string, string | undefined>) => makeSvc({ ...env, ...vars } as never, () => {});

describe("claiming a new instance", () => {
  it("once deployed, refuses the first sign-in until the owner is named, and says how", async () => {
    for (const ENVIRONMENT of ["production", "staging"]) {
      await expect(userForSignin(svcWith({ ENVIRONMENT, OWNER_DBA_ACCOUNT: undefined }), "acct_stranger", null))
        .rejects.toMatchObject({ code: "forbidden", message: expect.stringContaining("OWNER_DBA_ACCOUNT variable to acct_stranger") });
    }
  });

  it("lets only the named account claim it", async () => {
    const svc = svcWith({ ENVIRONMENT: "production", OWNER_DBA_ACCOUNT: "acct_owner" });
    await expect(userForSignin(svc, "acct_stranger", null)).rejects.toMatchObject({ code: "forbidden" });
    expect(await userForSignin(svc, "acct_owner", null)).toMatchObject({ role: "owner" });
    // Once owned, strangers need an invite, and the owner signs straight back in.
    await expect(userForSignin(svc, "acct_stranger", null)).rejects.toMatchObject({ code: "forbidden" });
    expect(await userForSignin(svc, "acct_owner", null)).toMatchObject({ role: "owner" });
  });
});
