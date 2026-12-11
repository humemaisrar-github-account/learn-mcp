# Client validation: Stockroom Inventory

**Status:** preparation complete, validation session not yet held. The discovery questions, proposal and price below are ready to use; the discovery notes, demo feedback and acceptance-test results are recorded during and after the session, and the status line is updated then.

**Client:** a classmate or local small business playing a small distributor or retailer (name to be filled in at the session).

## Discovery (30-minute interview)

Ask these, and write the answers in the client's own words underneath.

1. How do you track stock today — paper, a spreadsheet, a till system, or memory?
2. How often do you update it, and who does it?
3. What does a stockout cost you in a typical month? Which products hurt most?
4. How do you decide what to reorder, and how far ahead?
5. Who places orders with suppliers, and who checks them before they go?
6. How do you know an order arrived, and what happens when a line is short?
7. Which suppliers do you use, and what terms (lead time, payment) do they give?
8. What do you do with supplier price lists when they change?
9. What would you want to ask an assistant in plain language on a busy morning?
10. Do your staff use phones, a laptop, or both? Which chat app do they already use?
11. What would make you stop using this after a week?
12. What would be worth paying for every month?

### Discovery notes

*(To record at the session. Until then, the design is based on the bootcamp's Stockroom brief: small distributors, 5–20 staff, spreadsheet or till stock, WhatsApp ordering.)*

- How stock is tracked today:
- Cost of stockouts:
- Ordering and approval habit:
- Apps already used:
- What they would pay for:

## Proposal (one page)

**Product.** Stockroom Inventory: an assistant inside Claude and ChatGPT that answers stock questions, builds supplier orders, routes them to a manager for approval, and records deliveries, with the company's own data and rules.

**In scope for version one**

- Sign-in per company, staff and manager roles, every company's data kept apart.
- Products, suppliers, on-hand stock from movements, and purchase orders with manager approval and delivery recording.
- Screens chosen from intent: stock table, reorder form, purchase-order card, KPI dashboard.
- A weekly reorder review skill that follows the company's own reorder rules and approvers.
- Multi-message order drafts and a per-user write limit.
- Setup: catalog load, playbook setup, two sample weeks of data, staff invited.

**Out of scope (agreed as next steps)**

- Editing products and suppliers from the chat.
- Importing supplier price lists from CSV in the background.
- Automatic reminders and email out of the chat.
- Stock counts by barcode or scanner.
- Self-serve sign-up, card payment and a directory listing.

**What the client provides:** a product list with prices and reorder points, supplier list with lead times and terms, the reorder rules, and the names of approvers.

**Timeline:** onboarding one week after the lists arrive; the first live Monday review the week after.

## Price

**$149 per company per month**, plus a **$750 one-off onboarding** (catalog and playbook load, sample data, staff invitations, one training call).

Costs behind it: Workers Paid $5/month, Neon Launch about $19/month, domain and email about $3/month — roughly $30/month for the deployment, shared across companies (about $1.20 per company at 25 companies). Support and onboarding dominate, budgeted at 1–2 hours per company per month (about $15–$30 at a Pakistan-based FDE rate). The price reflects the value: one avoided stockout on a fast-moving line usually covers the month.

**First offer:** the weekly reorder review as a service at $60–$100 per weekly review, sold to the owner as an outcome; convert to the $149 product once the owner trusts the list.

## Demo (live, up to 20 minutes)

Script: connect the connector, ask "how is the stockroom doing?" (KPI dashboard), "what is running low?" (stock table), build and submit an order from the reorder form, approve it as the manager with `APPROVE ORDER`, record the delivery, run the weekly reorder review, and show the audit log. Close with the price and the acceptance tests.

### Feedback

*(To record at the session.)*

- What the client understood without help:
- What confused them:
- What they asked for that is missing:
- What they would drop:
- Quotes worth keeping:

## Acceptance tests (in the client's words)

*(Reword each with the client at the session; mark each passed or failed after they try it themselves.)*

| # | Test | Result |
| --- | --- | --- |
| 1 | "Ask how much basmati rice is left and get the number my staff would give." | pending |
| 2 | "See everything that is low before the Monday order, without a spreadsheet." | pending |
| 3 | "Build an order with a manager's approval before it goes to the supplier." | pending |
| 4 | "Record the delivery and see the stock go up by exactly what arrived." | pending |
| 5 | "Show me what was done today, so I can check my staff's work." | pending |

A test passes only when the client performs it themselves and confirms the result matches their words; note the tool and screen they saw next to each result.
