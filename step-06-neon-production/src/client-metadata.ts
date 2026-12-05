// Restrict Worker fetch to published connector metadata and its signing keys.
const approvedUrls = new Set([
  "https://chatgpt.com/oauth/client.json",
  "https://chatgpt.com/oauth/jwks.json",
  "https://claude.ai/oauth/mcp-oauth-client-metadata",
]);
const redirects = new Set([301, 302, 303, 307, 308]);

export async function fetchClientMetadata(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, { ...init, redirect: "manual" });
  if (!approvedUrls.has(request.url) || request.method !== "GET") {
    throw new Error("This connector metadata URL is not approved.");
  }

  const response = await fetch(request);
  if (redirects.has(response.status)) {
    throw new Error("Connector metadata redirects are not allowed.");
  }
  return response;
}
