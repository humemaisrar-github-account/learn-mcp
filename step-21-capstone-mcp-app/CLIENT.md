# Client validation: Stockroom Inventory

**Status:** fresh validation session held on 14 December 2026 with a role-play client in ChatGPT (connector "Stockroom Step 21"). All five acceptance tests passed in this session. The participant found the purchase-order form easy, understood the pending-approval status, saw stock rise from 18 to 23 bags after delivery, and understood the audit trail. She noted that terms such as "on hand" and "SKU" could confuse someone unfamiliar with them (plain-language hints were added to the widgets after this feedback). A separate 30-minute discovery interview and a price discussion were not held in this session.

**Session type:** family role-play for a small distributor or retailer.

**Participant name or agreed initials:** Sister (role-play client; initials to confirm).

**Date and format:** 14 December 2026; fresh ChatGPT web chat with the "Stockroom Step 21" connector selected. The participant typed the English prompts in chat and gave feedback in Roman Urdu, relayed by the FDE; quotes below are translated into English.

**Business scenario chosen by the participant:** A small distributor using the Stockroom test company; checking how much Basmati Rice 10kg is left, finding what is low, preparing a supplier order that waits for manager approval, recording its approval and delivery, and checking the audit trail.

## Discovery (30-minute interview)

The full 30-minute interview was not held as a separate session, and the discovery questions drafted for the session were not answered before the session closed. The notes below record only what came up during the guided task session and what was not discussed.

### Discovery notes

- How stock is tracked today: not captured in a separate discovery interview; the session used the Stockroom brief's small-distributor context.
- Cost of stockouts: not discussed in the session.
- Ordering and approval habit: the participant followed the workflow where staff prepare a purchase order and a manager approves it before it goes to the supplier; she understood this flow through the purchase-order form and approval prompts.
- Apps already used: ChatGPT on the web with the Stockroom Step 21 connector.
- What they would pay for: not discussed in the session.

## Proposal (one page)

**Product.** Stockroom Inventory: an assistant inside Claude and ChatGPT that answers stock questions, builds supplier orders, routes them to a manager for approval, and records deliveries, with the company's own data and rules.

**In scope for version one**

- Sign-in per company, staff and manager roles, every company's data kept apart.
- Products, suppliers, on-hand stock from movements, and purchase orders with manager approval and delivery recording.
- Screens chosen from intent: stock table, reorder form, purchase-order card, KPI dashboard.
- A weekly reorder review skill that follows the company's own reorder rules and approvers.
- Multi-message order drafts and a per-user write limit.
- Setup: catalog load, playbook setup, two sample weeks of data, staff invited.

**Proposed out of scope (confirm during the session)**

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

Price was not discussed in this validation session; the participant's reaction was not recorded.

## Demo (live, up to 20 minutes)

Opening script: “Thanks for helping me test Stockroom Inventory. Imagine you run a small distribution business. I’ll show you the stock overview and where to prepare an order. Then I’d like you to try five tasks on your own. Please tell me what you expected, what you saw, and what felt confusing.”

Script: connect the connector, ask "how is the stockroom doing?" (KPI dashboard), "what is running low?" (stock table), build and submit an order from the reorder form, approve it as the manager with `APPROVE ORDER`, record the delivery, run the weekly reorder review, and show the audit log. Close with the price and the acceptance tests.

Use a demo company for the walkthrough and a test company for the hands-on tasks. If using the same test company, record the stock baseline after the walkthrough. Have a test manager account ready for approval and audit-log access. The participant types the prompts and operates the app. Record any coaching or retry that was needed.

### Feedback

- What the client understood without help: in Test 1 she read the stock table and found 18 bags of Basmati Rice 10kg herself ("I can see on hand 18, there are 18 bags") and said finding the number was not hard. In Test 2 she read the low-stock table and understood that Basmati Rice 10kg was the only low-stock product, with a shortfall of 2 against its reorder point ("It is rice and the shortfall is 2, so I understand"; "Yes, I understood"). In Test 3 she found the purchase-order form easy and clear ("The form is very easy and good") and understood the "pending approval" status ("Yes, it is written that the status is pending approval; I understood that too"). In Test 4 she understood the approved and awaiting-receipt states and the status labels on the card ("The delivery status is also understandable; it says awaiting receipt, and approved and created are all written there — the terms are understandable too"; "The stock became 23 bags, approved is showing, everything is understood correctly"). In Test 5 she understood the activity table and its three actions ("Understood everything").
- What confused them: no confusion was reported during the tasks in this session. She noted that "on hand" and "SKU" would be difficult for someone unfamiliar with the terms ("If someone does not understand these terms, like on hand and SKU, then it would be hard for them to understand"). Plain-language headers and hints were added to the widgets after this feedback.
- What they asked for that is missing: nothing ("I did not feel anything was missing").
- What they would drop: not recorded.
- Quotes worth keeping: “I can see on hand 18, there are 18 bags”; “The form is very easy and good”; “It is showing waiting for approval right now, order 38 came, the current stock is 18 bags, everything written is understandable, the cards are nicely made”; “The stock became 23 bags, approved is showing, everything is understood correctly”; “Understood everything” (after the audit table).
- Reaction to the quoted $149 monthly and $750 onboarding price: price was not discussed in the session; reaction not recorded.

## Acceptance tests (in the client's words)

*(Reword each with the client at the session; mark each passed or failed after they try it themselves.)*

| # | Test | Result |
| --- | --- | --- |
| 1 | "Ask how much basmati rice is left and get the number my staff would give." | Passed — participant sent the stock question; the stock table returned 18 bags on hand (reorder point 20). She found the number easily and understood "on hand". She noted "on hand" and "SKU" would need explanation for an unfamiliar user. |
| 2 | "See everything that is low before the Monday order, without a spreadsheet." | Passed — participant sent the low-stock prompt; the stock table returned 1 product: Basmati Rice 10kg (BR-10), 18 on hand, reorder point 20, shortfall 2, supplier Anatolia Foods, $16.50. She understood the current quantity, reorder point and shortfall of 2. |
| 3 | "Build an order with a manager's approval before it goes to the supplier." | Passed — the purchase-order form loaded suppliers and products. The participant selected Anatolia Foods and Basmati Rice 10kg, entered quantity 5, and clicked **Create purchase order**, creating order #38 with status "Waiting for manager approval". She found the form easy and clear and understood the pending-approval status. |
| 4 | "Record the delivery and see the stock go up by exactly what arrived." | Passed — the participant approved order #38 as manager (with the `APPROVE ORDER` confirmation) and recorded that five bags of Basmati Rice 10kg arrived. Stock rose from 18 to 23 bags, and she understood the approved and delivery status labels. |
| 5 | "Show me what was done today, so I can check my staff's work." | Passed — the activity table showed purchase order created, manager approval, and delivery recorded for order #38. The participant said she understood it. |

A test passes only when the client performs it themselves and confirms the result matches their words; note the tool and screen they saw next to each result.

### Prompts for the participant

1. “How many bags of Basmati Rice 10kg do we have in stock right now?” Compare the returned quantity against the test company's known on-hand count.
2. “Show me all products that are at or below their reorder point. Display the low-stock table.” Check that the expected low-stock products appear in the stock table.
3. “Open a purchase-order form for five bags of Basmati Rice 10kg from Anatolia Foods. I want a manager to approve the order before it goes to the supplier.” The participant selects the supplier and product, enters the quantity, and clicks **Create purchase order** in the test company. Note the actual order ID and confirm it waits for approval.
4. “As manager, approve purchase order #[ID]. Record that five bags of Basmati Rice 10kg arrived against that order, then show me the new stock count.” Replace `[ID]` with the actual order ID from test 3 before sending (order #38 in this session). The participant follows the approval confirmation first, typing `APPROVE ORDER`, then records the delivery. Compare the before and after counts and confirm the increase matches the quantity received.
5. “Show me today’s stockroom activity for purchase order #[ID]. Who created it, who approved it, and what delivery was recorded?” Replace `[ID]` with the actual order ID (order #38 in this session). The participant checks which actions appear in the audit log.

If the test catalog uses a different product or supplier, substitute its actual names before starting and record the exact prompt used.

### Evidence to capture during the session

| Test | First attempt | Retry or final outcome | Actual result, tool or screen, and participant feedback |
| --- | --- | --- | --- |
| 1. Stock quantity | Participant sent the stock question | Passed on first attempt | Tool: stock levels / stock table (`get_stock_levels`). Returned 18 bags on hand, reorder point 20. Participant said “I can see on hand 18, there are 18 bags”; finding the number was easy, but "on hand" and "SKU" would confuse someone unfamiliar with them. |
| 2. Low-stock list | Participant sent the low-stock prompt | Passed on first attempt | Tool: low-stock table (`search_products` with low-stock filter). Returned 1 product: Basmati Rice 10kg, SKU BR-10, 18 on hand, reorder point 20, shortfall 2, supplier Anatolia Foods, $16.50. Participant understood current quantity, reorder point and the 2-bag shortfall. |
| 3. Purchase order | Participant used the purchase-order form | Passed on first attempt | Screen: purchase-order form. Selected supplier Anatolia Foods, product Basmati Rice 10kg, quantity 5, clicked **Create purchase order**. Created order #38, status "Waiting for manager approval". Feedback: form “very easy and good”; pending-approval status understood; nothing missing felt. |
| 4. Approval and delivery | Participant sent `As manager, approve purchase order #38.` and confirmed with `APPROVE ORDER`, then sent the delivery prompt for five bags of Basmati Rice 10kg against order #38 | Passed on first attempt | Screen: purchase-order card and stock table. Order #38 showed approved, then delivery recorded; stock rose from 18 to 23 bags. Participant understood approved, created and awaiting-receipt labels and said “The stock became 23 bags, approved is showing, everything is understood correctly”. |
| 5. Audit trail | Participant sent `Show me today's stockroom activity for purchase order #38. Who created it, who approved it, and what delivery was recorded?` | Passed on first attempt | Audit table returned: Purchase order created — Wholesaler Owner — 11:12:01 PM PKT — Created; Manager approval — Same account — 11:52:34 PM — Approved; Delivery recorded — Not identified by API — 11:53:41 PM — Received. Participant said “Understood everything”. |

Add the date, client app, actual prompts and any supporting screenshot or chat link if available and the participant agrees to share it. Use the participant's wording for feedback and preserve failed first attempts when recording a successful retry.
