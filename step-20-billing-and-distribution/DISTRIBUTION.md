# Distribution: listing Stockroom's server

This file prepares a directory submission; it does not submit one. It records
what a reviewer checks, the materials to give them, the privacy and terms
drafts the directories expect, and the setting for a ChatGPT listing, where
promoting paid plans and linking to a checkout page are not allowed.

> ⚠️ **Drafts, not legal advice.** The privacy policy and terms below are
> plain-language drafts to adapt with your own provider details, and an owner
> should review them before a public listing.

## Where this server can be listed

| Directory | How a server gets in | What a reviewer opens |
| --- | --- | --- |
| **Claude** (claude.ai and Claude Desktop) | A **custom connector** needs nothing; a public directory entry needs Anthropic's submission form, reviewed by a person | The remote MCP URL, the OAuth sign-in, a test account, the privacy policy and support contact |
| **ChatGPT** | A **custom MCP server** in ChatGPT Plugins (developer mode) needs nothing; a directory app is reviewed by OpenAI | The MCP URL, OAuth, test credentials, privacy policy, a record of what the app does with data |

Keep the endpoint at `https://learn-mcp-step-20.<your-subdomain>.workers.dev/mcp`.
Learn both submission processes from their own pages
([Claude](https://support.claude.com/), [OpenAI's plugin submission guide](https://platform.openai.com/docs/guides/plugins))
and from the build-mcp-app skill's directory checklist; this file only tracks
what this server still needs.

## Reviewer checklist

| Item | Status | Note |
| --- | --- | --- |
| Reachable Streamable HTTP endpoint at `/mcp` | ☐ | Works in claude.ai, Claude Desktop and ChatGPT |
| OAuth 2.1 sign-in with Client ID Metadata Documents | ☐ | The company is chosen at sign-in, never by a tool |
| Test account and company with sample data | ☐ | See **Test account plan** below |
| Privacy policy at a public URL | ☐ | The draft below, hosted (a page in this repo is not enough) |
| Terms of service at a public URL | ☐ | The draft below |
| Support contact | ☐ | An inbox that a person reads |
| Data-handling note (what is stored, where, for how long) | ☐ | See **Data handling** |
| Tool annotations correct (read-only vs. write) | ☑ | Every tool sets `readOnlyHint`/`destructiveHint` |
| No card entry inside the chat | ☑ | Payment is a URL-mode elicitation to Stripe Checkout |
| Usage limits enforced on the server | ☑ | Per company, in a Durable Object, on every call |
| Screenshots for the listing | ☐ | See **Screenshots** |
| Demo video (Claude directory) | ☐ | One tool end to end, in the reviewer's language |
| A ChatGPT listing drops the upgrade link | ☑ | Setting below; limits stay on |

## The ChatGPT listing setting

OpenAI's plugin guidelines (section 5.1) do not allow a listed plugin to promote
its own paid upgrades or link out to a checkout page inside the chat, while the
same server may still enforce usage limits. This server already separates the
two through one variable:

- `LISTING_MODE = "standard"` (the default, used for Claude): limit messages
  may include a personal, sealed upgrade link, and `upgrade_plan` opens the
  Stripe Checkout page in the browser.
- `LISTING_MODE = "chatgpt-directory"`: the plan and usage tools still work and
  the same limits are enforced on every call, but `get_my_plan` reports
  `upgrade.allowed: false` with no URL, `upgrade_plan` refuses, and a limit
  message says "Ask your company administrator to change the plan" without a
  link or promotion.

Deploy the ChatGPT listing as its own Worker (or Cloudflare environment) with
`LISTING_MODE = "chatgpt-directory"` and its own Worker name, so the Claude
listing keeps the upgrade path:

```toml
# wrangler.jsonc, vars of the ChatGPT-listing Worker
"LISTING_MODE": "chatgpt-directory"
```

Sell the paid plans outside the listings (the company's own website or an email
to the company administrator), which is where the Stripe Checkout link already
lives.

## Privacy policy (draft)

> **Stockroom privacy policy (draft)**
>
> Stockroom is a sales assistant that a company connects to its own chat
> account. This policy says what the service stores.
>
> **What we collect.** The name and email address your chat account shares at
> sign-in; the company you belong to and your role in it; the sales records you
> add or ask about (customers, products, orders, imports); monthly counts of
> tool calls and report runs; and, after a payment, the Stripe customer and
> subscription identifiers. We do not receive or store card numbers: Stripe
> takes payment on its own pages.
>
> **Why.** To answer your requests, to enforce your company's plan limits, to
> bill the plan, and to keep the service secure.
>
> **Where.** Data is stored in Cloudflare (Workers, Durable Objects, Workers KV,
> D1) and Neon (Postgres), in the regions those providers use, and is processed
> by Stripe for payments.
>
> **Sharing.** We share data only with those processors and where the law
> requires it. We do not sell it, and we do not use it to train models.
>
> **Retention.** Sales records stay until your company deletes them or closes
> its account. Usage counters reset each month.
>
> **Your choices.** Ask your company administrator to remove you; ask us to
> export or delete the company's data at the contact below.
>
> **Contact.** [your support inbox]

## Terms of service (draft)

> **Stockroom terms of service (draft)**
>
> **The service.** Stockroom provides sales tools to a company through its chat
> app. Results are generated with AI and can be wrong; check important figures.
>
> **Accounts.** You sign in with your chat account and may use the service only
> for a company that has added you. Company administrators manage members and
> the plan.
>
> **Plans and payment.** Free and paid plans have monthly limits shown in
> `get_my_plan`. Paid plans are billed monthly through Stripe in test mode
> during this bootcamp; a canceled plan returns the company to the free plan at
> the next Stripe event.
>
> **Acceptable use.** Do not attempt to reach another company's data, to bypass
> limits, or to use the service unlawfully.
>
> **Availability.** The service is provided as is, without a service-level
> promise, and may change while it is being built.
>
> **Data.** Your company owns its sales records. We process them as described in
> the privacy policy.
>
> **Contact.** [your support inbox]

## Data handling at a glance

| Data | Store | Why |
| --- | --- | --- |
| Sign-in and session | Cloudflare D1 (auth only) | Verify the person and the company |
| Sales records, imports, reports, plans, checkout sessions | Neon Postgres under forced row-level security | The business data and the plan |
| Monthly usage counters | One Durable Object per company (`org:<orgId>:billing`) | Enforce limits exactly, per company |
| Stripe customer and subscription IDs | Neon `sales.company_plans` | Follow webhook plan changes |
| Webhook event IDs | Neon `sales.stripe_events` | Process each event once |
| Stripe keys | Worker secrets | Call Stripe; never in the repo or a chat |

## Test account plan for reviewers

Give the reviewer a company (for example "Review Co") with:

1. A sign-in (email and password, or an invite) for an **admin** and a
   **member**, so both roles can be tried.
2. A few customers, products and orders so the read tools return something.
3. The company on the **free** plan, so the reviewer can reach a limit quickly.

What the reviewer does, and what to expect:

| Step | In Claude or ChatGPT | Expected |
| --- | --- | --- |
| 1 | "Show my recent orders" | A paginated list from the company's data |
| 2 | "Create an order for customer 1 …" | The order form widget, then a created order |
| 3 | "Show key numbers for this month" | The KPI widget |
| 4 | Run report tools until the month's report units are used | A clear limit message, and an upgrade link in the **Claude** listing only |
| 5 | "What plan are we on?" | `get_my_plan` with usage and the reset date |
| 6 | As the admin, "Upgrade us to the Pro plan" | A URL-mode elicitation, then Stripe Checkout in the browser |
| 7 | Pay with the test card **4242 4242 4242 4242**, any future expiry, any CVC | Stripe's return page, then `get_my_plan` shows Pro within a few seconds |
| 8 | As the member, "Upgrade us to the Team plan" | Refused: only an administrator can change the plan |

Delete the reviewer's company and its data after the review window closes.

## Screenshots to capture

For each listing folder, save (cropped so nothing private shows):

1. `claude.png` and `chatgpt.png`: the **limit reached** message after a month
   of report units is used.
2. `claude-plan.png` and `chatgpt-plan.png`: `get_my_plan` **after** a
   test-mode upgrade, showing the Pro plan and the counters.
3. `stripe-checkout.png`: the Stripe test-mode Checkout page.
4. `webhook.png`: the Stripe webhook endpoint's recent deliveries, showing
   `checkout.session.completed` answered with 200.

## What is still missing before a real submission

- A hosted privacy policy and terms URL (the drafts above are not hosted).
- A support inbox and a named data-protection contact.
- A data-deletion runbook (how a company's rows are removed on request).
- Listing copy and a demo video in the reviewer's language.
- Reviewer accounts for both directories, created deliberately and deleted
  afterwards.
- An owner's legal review of the drafts; these are not legal advice.
