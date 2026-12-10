import { createAccount, retrieveAccount } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { Scrypt } from "lucia";
import { internalAction } from "./_generated/server";

declare const process: { env: Record<string, string | undefined> };

export const seedTestUser = internalAction({
  args: {},
  returns: v.object({
    success: v.boolean(),
    message: v.string(),
  }),
  handler: async ctx => {
    const email = process.env.TEST_USER_EMAIL ?? "agent-edeb3086@test.local";
    const password = process.env.TEST_USER_PASSWORD;
    const name = process.env.TEST_USER_NAME ?? "Test Agent";
    if (!password) {
      return { success: false, message: "TEST_USER_PASSWORD manquant" };
    }

    try {
      await retrieveAccount(ctx, {
        provider: "test",
        account: { id: email },
      });
      return { success: true, message: "Test user already exists" };
    } catch {
      // User doesn't exist, create them
    }

    try {
      const hashedPassword = await new Scrypt().hash(password);
      await createAccount(ctx, {
        provider: "test",
        account: {
          id: email,
          secret: hashedPassword,
        },
        profile: {
          email,
          name,
          emailVerificationTime: Date.now(),
        },
        shouldLinkViaEmail: false,
      });
      return { success: true, message: "Test user created successfully" };
    } catch (error) {
      return {
        success: false,
        message: `Failed to create test user: ${error}`,
      };
    }
  },
});
