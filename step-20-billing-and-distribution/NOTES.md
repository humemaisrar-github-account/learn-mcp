https://learn-mcp-step-20.humemaisrarali.workers.dev/mcp

Step 20 puts Stockroom on plans: Starter is free (100 tool calls and 12 report units a month), Pro is $29 (2,000 and 240) and Team is $99 (10,000 and 1,200). A per-company Durable Object counts calls and report units and refuses work past the limit. An upgrade from the chat goes to Stripe Checkout in test mode through a URL-mode elicitation, and a webhook (signature checked, each event applied once, out-of-order events ignored) moves the company to the new plan. A costly report asks for a sealed confirmation first. `DISTRIBUTION.md` holds the directory checklist, the ChatGPT listing setting (`LISTING_MODE`) and draft privacy and terms pages.

## Environments and release

- **Worker:** `learn-mcp-step-20`, deployed with Cloudflare CLI 1.0 and Vite. Live version `3228fd2b-dbd7-41b0-ad99-01dbb7a3e290` contains the report cancellation fix and dedicated enterprise binding.
- **Own resources:** D1 database `learn-mcp-step-20-auth`, KV namespace `COMPANY_CACHE`, separate cache-disabled Hyperdrive configs for Neon branches `step-20` and `step-20-enterprise`, Workflow `learn-mcp-step-20-sales-report`, Durable Objects `UserState`, `CompanyEventState` and `BillingState` (usage lives in `org:<orgId>:billing`), the `order-imports` and `events` queues with their dead-letter queues, and the minute cron. The dedicated branch was forked from the latest available branch in the enterprise Neon project, `step-13`, because the later project was at its Free branch limit. The remaining migrations were applied to the dedicated branch.
- **Secrets:** the Stripe secret key and webhook signing secret live in the deployed secret store (set in my own terminal) and in the git-ignored `.dev.vars`. `.dev.vars.example` holds placeholders only; no secret, token or connection string is committed.
- **Listing mode:** `standard` on the deployed Worker, so limit messages may carry a personal sealed upgrade link. The `chatgpt-directory` setting that drops every promotion and checkout link for a listed plugin is documented in `DISTRIBUTION.md`; this test used the custom MCP server, not a directory listing.

## Live test walk-through

- **Limit reached in Claude.** With the company on Starter, I spent all 12 monthly report units (a 12-month report needed the sealed confirmation first, because it uses the whole month's allowance). A one-month report request then failed with the exact server message: "The Starter plan's monthly limit for report units (12 of 12 used) is reached. It resets on 2027-01-01. The company administrator can upgrade here, outside the chat: …/billing/checkout?plan=pro&…". That raw message is `claude.png`.
- **Upgrade in test mode.** `upgrade_plan` returned a URL-mode elicitation. The Claude connector does not advertise form elicitation, so it surfaced as a tool failure with the checkout link in the message — the link fallback the step describes. I opened the link immediately (the sealed state expires after five minutes), landed on `/billing/checkout`, went to Stripe's hosted Checkout and paid by hand with Stripe's test card `4242 4242 4242 4242`, any future expiry and CVC (card fields sit in cross-origin frames, so only a person can type them). The webhook verified the signature, recorded the event once and moved the company to Pro; `/billing/return?status=success` is `stripe-payment.png`.
- **get_my_plan after the upgrade, both clients.** Claude's plan widget shows Plan Pro, $29/month, active, Tool calls 4 of 2000 and Report units 12 of 240 (`claude-2.png`). ChatGPT's widget shows the same live numbers (`chatgpt.png`), and the chat transcript with the question and the plan answer is `chatgpt-2.png`.
- **Downgrade and the limit in ChatGPT.** To show a live limit in ChatGPT as well, I cancelled the Stripe test-mode subscription in the test dashboard ("Immediately", no real charge). The `customer.subscription.deleted` webhook returned the company to Starter and kept its used units. A fresh `get_my_plan` in ChatGPT confirmed Starter, $0, Canceled, tool calls 4 of 100 and report units 12 of 12 (100%, red), and a one-month July 2025 report then failed with the same limit message and upgrade link (`chatgpt-3.png`, `chatgpt-4.png`).

## Evidence in this folder

| File | What it shows |
| --- | --- |
| `claude.png` | Claude: Starter report-unit limit reached (12 of 12) with the reset date. The personal checkout URL is cropped. |
| `claude-2.png` | Claude: `get_my_plan` widget after the test-mode upgrade — Pro $29, active, 4 of 2000 calls, 12 of 240 units |
| `chatgpt.png` | ChatGPT: the same plan widget after the upgrade |
| `chatgpt-2.png` | ChatGPT: the same chat's `get_my_plan` usage table under Pro — 4 of 2,000 calls, 12 of 240 units |
| `chatgpt-3.png` | ChatGPT: Starter limit reached after the test cancellation — exact message and upgrade link |
| `chatgpt-4.png` | ChatGPT: the failed July 2025 report header with the tool arguments |
| `stripe-payment.png` | Stripe test-mode Checkout return page: "Payment received" |

## Checks I ran

- Follow-up audit: `test:billing` passed with unique synthetic customer and subscription IDs. It reads the existing test price catalog without changing it. `test:billing-cancellation` passed for canceled and active imports and for a report whose plan was canceled before publishing after approval.
- The source uses Cloudflare CLI 1.0 and the Vite bundler. `cf workers types`, TypeScript, the architecture check and `cf build` passed locally.
- The public Claude limit capture is cropped below the limit message to remove the personal checkout state and company identifier. The separate Pro widget capture is retained.
- `npm run test:tenant-databases` verified physical routing, settings permissions and RLS across the two Step 20 databases. The deployment output confirmed both distinct Hyperdrive bindings. The live signed-in [ChatGPT smoke test](https://chatgpt.com/c/6b1b2a44-56bc-83ec-8317-e049751606f1) called `get_my_plan` and rendered the Starter plan with 12 of 12 report units used. See `chatgpt-enterprise-deploy-smoke.jpg`. This was a billing read against the signed-in company. It did not repeat the prior Stripe Checkout transaction.
- The live Worker returned 401 without a token, 200 for OAuth protected-resource discovery and 400 for an unsigned Stripe webhook. The saved hackathon form response was verified with Step 20 and the live URL at the top of these notes.

```text
npm run typecheck                  clean
npm test                           21 files, 124 tests passed in the Workers runtime
scripts/check-architecture.sh      5 rules, 40 files, clean
GET /mcp without a token           401
wrangler deployments list          learn-mcp-step-20 live on d7540674-…
```

The billing attack suites ran against the step-20 Neon branch earlier in the build: `test:billing` (wrong signature, duplicate event, out-of-order event, a session for one company cannot change another's plan, concurrent calls cannot pass the limit) and `test:billing-cancellation` (queued import work stops after a cancellation, while an active Pro company completes).

Practice: not recorded yet (15 scenario questions; mark them before opening the key).

## Trade-offs

- The Claude connector does not advertise form elicitation, so the sealed two-call fallback did the work there and the URL-mode upgrade showed as a tool failure with the link; both paths are the step's documented design, not defects.
- The sealed checkout link lives five minutes. Waiting too long gives "This upgrade link has expired or was meant for another person", and the fix is a fresh `get_my_plan` → `upgrade_plan`.
- One company did both jobs: upgraded for the Pro evidence, then returned to Starter by a test-mode cancellation for the limit evidence. Usage is preserved across a plan change, which is why 12 units of 12 was still the state after the downgrade.
- Card entry is a person's job: Stripe's iframes cannot be filled from the page script, and the bootcamp wants the learner to pay on Stripe's page anyway.
- The plan widgets are taller than the chat area above the composer, so some shots crop the widget bottom; the numbers were cross-checked across the neighbouring screenshots.

## Reflection

What I learned: a plan limit is only real when the server enforces it per company on every call, and the whole upgrade is just a signed hop out of the chat and back in through a verified webhook.

What was hard: demonstrating both the limit and the upgrade with one test company. Cancelling the test subscription and keeping the used units readable in `get_my_plan` was the only honest way to return to Starter without losing the evidence of what had happened.

What I will learn next on my own: how to run the same billing walk-through against a second, untouched test company so one account always shows the free-tier ceiling while the other stays upgraded.
