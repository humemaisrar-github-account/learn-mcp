https://learn-mcp-step-04.humema-israr09.workers.dev/mcp

# Step 04 authorization verification

Better Auth issues an access token for the selected company and the MCP resource. The Worker verifies the token, then reads the user's current company membership from D1. Notes and note resources use company and user prefixes in KV. Company administrators can list company members. Their role gives them access to the member list while their note access stays scoped to their own user ID.

## Architecture

- `src/connect.ts` serves the sign-in, company selection and consent UI. Better Auth handles the signed authorization request, password verification and session cookie.
- `src/auth.ts` configures OAuth discovery, registration, consent and signing keys. The selected company is bound to the authorization grant and carried in the verified token.
- `src/index.ts` gates `/mcp` on the resource audience, scope and current D1 membership before the MCP handler runs. `src/company.ts` derives the KV prefix from that verified company and user. Notes, resources and subscription invalidations share the same scope.

## Verification

- Typecheck and 25 Cloudflare Workers tests passed. With the same signed token, demotion blocks the admin tool and membership removal blocks the next MCP request. A company administrator cannot list, read, or delete another user's note. The same user also cannot list, read, or delete a note from a different company than the one in their token. Signed tokens for another audience receive HTTP 401. Tokens missing `mcp:tools` receive HTTP 403 with an insufficient-scope challenge.
- The generated D1 migration applied locally and to the dedicated Step 04 database. The Step 04 KV namespace is separate from Steps 02 and 03.
- `npm run test:oauth` passed against local Wrangler. It covers test account signup, idempotent personal company creation, company selection, consent, PKCE exchange, and an authenticated call to `tools/list`.
- The deployed `/mcp` returned an OAuth discovery challenge with HTTP 401 when called without a token. The live discovery metadata advertised CIMD and the DCR fallback. Authorization requests using the published Claude and ChatGPT identities both reached the Stockroom sign-in page.
- The deployed Worker also returned HTTP 401 for an invalid bearer token and HTTP 403 for an off-origin request to the company selector API. The sign-in page served a Content Security Policy.
- The Worker fetches only the exact allowlisted client metadata and signing-key URLs. Tests cover all five redirect statuses, conditional revalidation with HTTP 304, and rejection of unknown destinations.
- `npm audit --omit=dev` reported no known vulnerabilities in production dependencies.

## Reproduce the local checks

From this folder, install the locked dependencies with `npm ci`. Copy `.dev.vars.example` to `.dev.vars`, and replace its placeholder with a fresh random secret for local use. Run `npx wrangler d1 migrations apply AUTH_DB --local`, `npm run typecheck`, and `npm test`. Start `npm run dev`, then run `npm run test:oauth` in a second terminal. The integration test creates a disposable local account and requires a loopback URL.

## Client evidence

ChatGPT completed the CIMD sign-in flow. In the [authenticated test chat](https://chatgpt.com/c/6b115a45-fa2c-83ee-8021-121ce378b818), the first `list_notes` call returned an empty list. A second check called `create_note`, `list_notes`, and `get_note` successfully with a synthetic note titled `Step 04 verification`.

Claude completed sign-in using its published CIMD identity. In the [Claude test chat](https://claude.ai/chat/9f5abf86-52c4-47bb-9ddd-d08789b1a128), `list_notes` found the same synthetic note and `get_note` returned its title and body. Both read-only tool calls were approved once for this test.

The recorded authenticated tool responses are saved as `claude.png` and `chatgpt.png`. The deployed sign-in screen is saved as `sign-in.png` with empty credential fields. The connection UI keeps the sign-in, company selection and consent screens consistent, shows a loading state, and distinguishes an expired OAuth request from a failed sign-in. [Step 04 project defence video](https://drive.google.com/file/d/1X8sZKbq5tOUtRMJMOevSfZRio2OQZLzF/view) (2:39).

## Reflection

- I learned how to connect an MCP server to an OAuth sign-in flow and use the verified company ID and user ID to keep each user's notes private.
- The hardest part was troubleshooting sign-in and checking that another user could not access my notes. I worked through the flow one step at a time and compared the live results in Claude and ChatGPT.
- Next I want to learn how to move from KV notes to relational data in Postgres and keep the data scoped to the signed-in company.
