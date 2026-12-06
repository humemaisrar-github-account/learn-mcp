import { afterEach, expect, it, vi } from "vitest";
import { fetchClientMetadata } from "../src/client-metadata";

const metadataUrl = "https://chatgpt.com/oauth/client.json";

afterEach(() => vi.unstubAllGlobals());

it.each([301, 302, 303, 307, 308])("rejects redirect status %i without following it", async (status) => {
  const fetchMock = vi.fn(async (_request: Request) => new Response(null, { status }));
  vi.stubGlobal("fetch", fetchMock);

  await expect(fetchClientMetadata(metadataUrl)).rejects.toThrow("redirects are not allowed");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0].redirect).toBe("manual");
});

it("preserves 304 responses and conditional request headers", async () => {
  const fetchMock = vi.fn(async (_request: Request) => new Response(null, { status: 304 }));
  vi.stubGlobal("fetch", fetchMock);

  const response = await fetchClientMetadata(metadataUrl, { headers: { "If-None-Match": '"metadata-v1"' } });
  expect(response.status).toBe(304);
  expect(fetchMock.mock.calls[0][0].headers.get("If-None-Match")).toBe('"metadata-v1"');
});

it("does not send a request to an unapproved destination", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);

  await expect(fetchClientMetadata("https://example.com/client.json")).rejects.toThrow("not approved");
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  "https://chatgpt.com/oauth/jwks.json",
  "https://claude.ai/oauth/mcp-oauth-client-metadata",
])("fetches the exact published connector URL %s", async (url) => {
  const fetchMock = vi.fn(async (_request: Request) => Response.json({}));
  vi.stubGlobal("fetch", fetchMock);
  expect((await fetchClientMetadata(url)).status).toBe(200);
  expect(fetchMock.mock.calls[0][0].url).toBe(url);
});
