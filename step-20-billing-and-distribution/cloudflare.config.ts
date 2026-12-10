import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const localWorker = defineWorker({
	name: "learn-mcp-step-20",
	compatibilityDate: "2026-12-10",
	entrypoint: entrypoint as Pick<typeof entrypoint, "UserState" | "CompanyEventState" | "BillingState" | "SalesReportWorkflow">,
	exports: {
		UserState: exports.durableObject({
			storage: "sqlite",
		}),
		CompanyEventState: exports.durableObject({
			storage: "sqlite",
		}),
		BillingState: exports.durableObject({
			storage: "sqlite",
		}),
		SalesReportWorkflow: exports.workflow({
			name: "learn-mcp-step-20-sales-report",
		}),
	},
});

export default defineConfig({
	worker: {
		...localWorker,
		observability: {
			enabled: true,
			headSamplingRate: 1,
			logs: {
				invocationLogs: true,
				headSamplingRate: 1,
			},
			traces: {
				enabled: true,
				headSamplingRate: 1,
			},
		},
		triggers: [
			triggers.scheduled({
				schedule: "* * * * *",
			}),
			triggers.queue({
				deadLetterQueue: "learn-mcp-step-20-order-imports-dlq",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxRetries: 3,
				name: "learn-mcp-step-20-order-imports",
			}),
			triggers.queue({
				maxBatchSize: 10,
				maxBatchTimeout: 10,
				maxRetries: 3,
				name: "learn-mcp-step-20-order-imports-dlq",
			}),
			triggers.queue({
				deadLetterQueue: "learn-mcp-step-20-events-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 3,
				name: "learn-mcp-step-20-events",
			}),
			triggers.queue({
				maxBatchSize: 10,
				maxBatchTimeout: 10,
				maxRetries: 3,
				name: "learn-mcp-step-20-events-dlq",
			}),
		],
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-20.humemaisrarali.workers.dev"),
			LISTING_MODE: bindings.text("standard"),
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-20-auth",
				id: "ad6cba44-2584-4d32-b662-239b827c6850",
			}),
			SALES_DB: bindings.hyperdrive({
				id: "6f8d16a1fe6e421193c10436783d6b3c",
			}),
			ENTERPRISE_SALES_DB: bindings.hyperdrive({
				id: "6f8d16a1fe6e421193c10436783d6b3c",
			}),
			COMPANY_CACHE: bindings.kv({
				id: "8016a3d7edcb451890c8c1cd47930cf8",
			}),
			ORDER_IMPORTS: bindings.queue({
				name: "learn-mcp-step-20-order-imports",
			}),
			EVENT_DELIVERY: bindings.queue({
				name: "learn-mcp-step-20-events",
			}),
			USER_STATE: bindings.durableObject({

				worker: localWorker,
				exportName: "UserState",
			}),
			COMPANY_EVENTS: bindings.durableObject({

				worker: localWorker,
				exportName: "CompanyEventState",
			}),
			BILLING: bindings.durableObject({

				worker: localWorker,
				exportName: "BillingState",
			}),
			REPORT_WORKFLOW: bindings.workflow({
				name: "learn-mcp-step-20-sales-report",

				worker: localWorker,
				exportName: "SalesReportWorkflow",
			}),
			AI: bindings.ai({}),
		},

	},
});
