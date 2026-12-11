import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { createAccessControl } from "better-auth/plugins/access";
import { jwt, organization } from "better-auth/plugins";
import type { BetterAuthOptions } from "better-auth";
import { fetchClientMetadata } from "./client-metadata.ts";

// Stockroom Inventory has two working roles. Staff change stock and drafts;
// managers also approve purchase orders and the company playbook.
const ac = createAccessControl({ inventory: ["read", "write", "approve"] });
const staff = ac.newRole({ inventory: ["read", "write"] });
const manager = ac.newRole({ inventory: ["read", "write", "approve"] });

export function createAuth(database: NonNullable<BetterAuthOptions["database"]>, baseURL: string, secret: string, selectedCompany?: string) {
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
      organization({ ac, roles: { staff, manager }, requireEmailVerificationOnInvitation: true }),
      mcp({
        resource,
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: ["openid", "offline_access", "mcp:tools", "mcp:write"],
        postLogin: {
          page: "/select-company",
          shouldRedirect: ({ isContinuation }) => !isContinuation || !selectedCompany,
          consentReferenceId: () => selectedCompany,
        },
        customAccessTokenClaims: ({ user, referenceId }) => user && referenceId ? { org_id: referenceId } : {},
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["openid", "offline_access", "mcp:tools", "mcp:write"],
        refreshTokenReuseInterval: 0,
      }),
      cimd({ fetchClientMetadataResource: fetchClientMetadata, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
}
