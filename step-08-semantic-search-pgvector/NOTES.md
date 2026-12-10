Live MCP URL: https://learn-mcp-step-08.humemaisrarali.workers.dev/mcp

On 10 December 2026, the [Claude redeploy test](https://claude.ai/chat/7715105e-6704-416d-b586-edc2c5b14a47) signed in to the redeployed endpoint. Searching for a refund or returns policy returned no passages and `abstained: true`. See `claude-redeploy.jpg`.

On 8 December 2026, Step 08 moved to a Cloudflare Free account with new dedicated D1 and KV bindings and separate Hyperdrive configurations for its existing shared and enterprise Neon branches. On the new URL, OAuth passed, `list_orders` returned a seeded synthetic order, and `search_sales_policy` cited the synthetic discount rule at line 1. An empty test tenant returned an abstention. The saved Claude and ChatGPT captures are from the original deployment.

On 9 December 2026, the [ChatGPT redeploy test](https://chatgpt.com/c/6b187c8d-5e90-83ec-8334-aa6577ddff6e) connected to the new URL via OAuth. In a fresh synthetic company with no policy document, `search_sales_policy` returned an empty passages array and `abstained: true`. See `chatgpt-redeploy.jpg`.

# Step 08 · Stockroom semantic search

The Worker uses the verified company context from Step 07 to select the shared or dedicated Hyperdrive database. The search and document replacement operations use the same transaction helper and pass the authenticated company to PostgreSQL. Policy documents and passages use forced row-level security with company-scoped primary and foreign keys. Document replacement locks its parent record and then replaces passages in one transaction.

## Local verification

- Typecheck passed and all 19 Workers tests passed.
- Applied all seven PostgreSQL migrations to a disposable PostgreSQL 17 database with pgvector.
- At a provisional similarity floor of 0.40, the deterministic embedder returned the cited rule in the top three for 10/10 answerable questions and abstained on 2/2 unrelated questions.
- The evaluation ran as the limited connector with both companies in the same database. Each company saw only its own five passages even when the query omitted the company predicate. An insert for the other company was also rejected.
- The product-code comparison found IDs 18 and 99 by exact lookup, while the test embeddings missed both. Neither matched 99999. The tool now routes explicit numeric codes to exact lookup.
- EXPLAIN chose the company primary-key lookup and a sort for the tiny dataset. HNSW is available for larger sets. Recheck recall and the execution plan at production sizes because approximate indexes can affect results with tenant filters.
- A 1,024-dimensional pgvector value uses 4,104 bytes for the vector, or about 4.1 MB per thousand vectors before rows, source text and indexes. At $0.0118 per million input tokens, embedding 1,000 passages averaging 100 tokens costs about $0.00118 at the listed token rate before usage allowances.

## Running the retrieval evaluation

The workflow at `.github/workflows/step-08-retrieval.yml` starts pgvector, applies migrations, seeds both companies, and runs the 12 questions with the same retrieval queries as the Worker. For Neon, supply the two authorized company IDs and their own Step 08 owner and connector URLs in git-ignored `.env.retrieval`. Set `WORKERS_AI_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN` there, run `npm run embed`, then `npm run eval:retrieval`. Leave `RETRIEVAL_TEST_EMBEDDER` unset for the bge-m3 run. Re-embed both policies and products when switching embedding models.

## Live verification

The Step 08 Worker uses its own D1 auth database, KV namespace and two Hyperdrive configs with query caching disabled. The shared and dedicated Step 08 Neon branches both applied migration 0007. The live MCP URL returned an OAuth challenge to an unsigned request. Both synthetic users completed OAuth and could list the protected tools.

The bge-m3 run on Neon at the same threshold of 0.40 achieved **10/10 found in the top three** and **2/2 correct abstentions**. The public MCP endpoint returned the shared company's 5% first-order cap and the dedicated company's 15% cap, each citing Sales rules, line 1. Both users received an abstention for the password-manager question, found the cold-storage product by description, and retrieved product 99 by exact code.

- [Claude test chat](https://claude.ai/chat/176a6b61-52fb-4f47-a58c-09e126292e8e) and `claude.png` show the cited 5% rule and an abstention.
- [ChatGPT test chat](https://chatgpt.com/c/6b1534c2-3530-83ee-9665-618bf84b3f6d) and `chatgpt.png` show the cited 5% rule and `abstained: true`.

[Step 08 project defence video](https://drive.google.com/file/d/1AcUIHfdxN-AqoEyqQWDRsZgZqmrzJKis/view)

## Reflection

- I learned how pgvector finds the relevant policy passage and how the tool either cites it or says the policy doesn't cover the question.
- The hardest part was checking that the search stayed within the signed-in company. Comparing the 5% and 15% answers on the live server made that difference clear.
- Next, I want to learn how to show those same search results in an interactive MCP App.
