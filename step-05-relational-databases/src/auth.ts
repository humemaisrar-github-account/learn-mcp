import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import type { BetterAuthOptions } from "better-auth";
import { fetchClientMetadata } from "./client-metadata";

export function createAuth(database: NonNullable<BetterAuthOptions["database"]>, baseURL: string, secret: string) {
  const resource = new URL("/mcp", baseURL).href;

  return betterAuth({
    database,
    baseURL,
    secret,
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: true },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      organization(),
      mcp({
        resource,
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: ["openid", "offline_access", "mcp:tools"],
        postLogin: {
          page: "/select-company",
          shouldRedirect: ({ isContinuation, session }) =>
            !isContinuation || typeof session.activeOrganizationId !== "string" || !session.activeOrganizationId,
          consentReferenceId: ({ session }) =>
            typeof session.activeOrganizationId === "string" ? session.activeOrganizationId : undefined,
        },
        customAccessTokenClaims: ({ user, referenceId }) => user && referenceId ? { org_id: referenceId } : {},
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["openid", "offline_access", "mcp:tools"],
        refreshTokenReuseInterval: 0,
      }),
      cimd({ fetchClientMetadataResource: fetchClientMetadata, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
}
