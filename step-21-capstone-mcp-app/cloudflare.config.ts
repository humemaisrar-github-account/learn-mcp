import { bindings, defineConfig, defineWorker, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
	const staging = mode === "staging";
	const localWorker = defineWorker({
		name: staging ? "learn-mcp-step-21-staging" : "learn-mcp-step-21",
		compatibilityDate: "2026-12-11",
		entrypoint: entrypoint as Pick<typeof entrypoint, "InventoryState">,
		exports: {
			InventoryState: exports.durableObject({
				storage: "sqlite",
			}),
		},
	});

	return {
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
			env: {
				BETTER_AUTH_URL: bindings.text(
					staging
						? "https://learn-mcp-step-21-staging.humemaisrarali.workers.dev"
						: "https://learn-mcp-step-21.humemaisrarali.workers.dev",
				),
				AUTH_DB: bindings.d1(staging
					// Each environment keeps its own auth database: Better Auth stores
					// its JWT signing key encrypted with BETTER_AUTH_SECRET, so two
					// environments with different secrets cannot share one database.
					? { name: "learn-mcp-step-21-auth", id: "2ff59095-1fba-4c21-b43e-81daba10fbf1" }
					: { name: "learn-mcp-step-21-auth-prod", id: "d3bfc846-2a12-4259-92f1-7197789964c9" }),
				// Staging and production share the free plan's single Neon database and
				// Hyperdrive config; only the Worker, its URL and its secrets differ.
				INVENTORY_DB: bindings.hyperdrive({
					id: "1b4cfe709e1540baa0bfb2d0dc976588",
				}),
				INVENTORY_STATE: bindings.durableObject({
					worker: localWorker,
					exportName: "InventoryState",
				}),
			},
		},
	};
});
