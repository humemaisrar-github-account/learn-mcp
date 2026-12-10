// Runs the 20-prompt dashboard eval set in evals/prompts.json against the deployed step.
//
// Part 1 (choice-only): lists the server's tools over MCP, then asks the model
// to pick a tool for each prompt without executing it.
// Part 2 (MCP connector): sends the read-only prompts through the Messages API's
// MCP connector, which calls the tools itself, and reads the mcp_tool_use blocks.
//
// Usage: npm run evals
// Requires ANTHROPIC_API_KEY (and, for authenticated servers, EVALS_MCP_TOKEN).

import { readFile, writeFile } from "node:fs/promises";
import {
  Client,
  StreamableHTTPClientTransport,
  type Tool,
} from "@modelcontextprotocol/client";

type EvalCase = {
  id: number;
  prompt: string;
  kind: "read" | "write";
  expectedTool: string;
  expectedArgs: Record<string, unknown>;
  widget: string | null;
};

type ApiBlock = {
  type: string;
  name?: string;
  input?: unknown;
  text?: string;
};

type ApiResponse = {
  content: ApiBlock[];
  stop_reason?: string;
};

type Result = {
  id: number;
  prompt: string;
  pass: boolean;
  tool: string | null;
  args: unknown;
  widget: string | null;
  reason: string;
};

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2026-10-21";
const MCP_BETA = "mcp-client-2025-11-20";

const apiKey = process.env.ANTHROPIC_API_KEY;
const mcpUrl = process.env.EVALS_MCP_URL ?? "https://learn-mcp-step-20.humemaisrarali.workers.dev/mcp";
const mcpToken = process.env.EVALS_MCP_TOKEN;
const model = process.env.EVALS_MODEL ?? "claude-sonnet-4-6";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!apiKey) {
  fail("Set ANTHROPIC_API_KEY to run the automated evals. See evals/README.md for the manual fallback.");
}

async function loadCases(): Promise<EvalCase[]> {
  const raw = await readFile(new URL("../evals/prompts.json", import.meta.url), "utf8");
  return JSON.parse(raw) as EvalCase[];
}

async function listTools(): Promise<Tool[]> {
  const client = new Client(
    { name: "step-20-evals", version: "1.0.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    authProvider: mcpToken ? { token: async () => mcpToken } : undefined,
  });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    return tools;
  } finally {
    await client.close();
  }
}

async function send(body: Record<string, unknown>, beta?: string): Promise<ApiResponse> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey!,
        "anthropic-version": API_VERSION,
        ...(beta ? { "anthropic-beta": beta } : {}),
      },
      body: JSON.stringify({ ...body, model, max_tokens: 1024 }),
    });
    if (response.ok) {
      return (await response.json()) as ApiResponse;
    }
    const text = (await response.text()).slice(0, 300);
    if ((response.status === 429 || response.status === 529) && attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      continue;
    }
    throw new Error(`Messages API ${response.status}: ${text}`);
  }
  throw new Error("Messages API retries exhausted");
}

function matches(expected: unknown, actual: unknown): boolean {
  if (expected === null || typeof expected !== "object") {
    return expected === actual;
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item, index) => matches(item, actual[index]))
    );
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) {
    return false;
  }
  const record = actual as Record<string, unknown>;
  return Object.entries(expected).every(([key, value]) => matches(value, record[key]));
}

function widgetOf(tool: Tool | undefined): string | null {
  const meta = tool?._meta as { ui?: { resourceUri?: string } } | undefined;
  return meta?.ui?.resourceUri ?? null;
}

function check(
  testCase: EvalCase,
  tool: string | null,
  args: unknown,
  widget: string | null,
): Result {
  let reason = "";
  if (tool !== testCase.expectedTool) {
    reason = `expected ${testCase.expectedTool}, got ${tool ?? "no tool call"}`;
  } else if (!matches(testCase.expectedArgs, args)) {
    reason = `arguments did not match: ${JSON.stringify(testCase.expectedArgs)} vs ${JSON.stringify(args)}`;
  } else if (testCase.widget !== null && widget !== testCase.widget) {
    reason = `expected widget ${testCase.widget}, got ${widget ?? "none"}`;
  } else {
    reason = "ok";
  }
  return {
    id: testCase.id,
    prompt: testCase.prompt,
    pass: reason === "ok",
    tool,
    args,
    widget,
    reason,
  };
}

async function runChoice(cases: EvalCase[], tools: Tool[]): Promise<Result[]> {
  const definitions = tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? "",
    input_schema: tool.inputSchema,
  }));
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const results: Result[] = [];

  for (const testCase of cases) {
    const response = await send({
      tools: definitions,
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: testCase.prompt }],
    });
    const block = response.content.find((item) => item.type === "tool_use");
    const name = block?.name ?? null;
    results.push(check(testCase, name, block?.input ?? {}, widgetOf(name ? byName.get(name) : undefined)));
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return results;
}

async function runConnector(cases: EvalCase[]): Promise<Result[]> {
  const results: Result[] = [];
  for (const testCase of cases.filter((item) => item.kind === "read")) {
    const response = await send(
      {
        mcp_servers: [
          {
            type: "url",
            url: mcpUrl,
            name: "stockroom",
            ...(mcpToken ? { authorization_token: mcpToken } : {}),
          },
        ],
        tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom" }],
        messages: [{ role: "user", content: testCase.prompt }],
      },
      MCP_BETA,
    );
    const block = response.content.find((item) => item.type === "mcp_tool_use");
    results.push(check(testCase, block?.name ?? null, block?.input ?? {}, null));
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return results;
}

function table(results: Result[]): string {
  const rows = results.map(
    (result) =>
      `| ${result.id} | ${result.prompt.replace(/\|/g, "\\|")} | ${result.tool ?? "—"} | ${result.pass ? "pass" : "fail"} | ${result.reason} |`,
  );
  return [
    "| # | Prompt | Tool | Result | Notes |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function summary(label: string, results: Result[]): string {
  const passed = results.filter((result) => result.pass).length;
  return `**${label}: ${passed}/${results.length} passed.**`;
}

const cases = await loadCases();
const tools = await listTools();
console.log(`Loaded ${cases.length} prompts and ${tools.length} tools from ${mcpUrl}`);

const choice = await runChoice(cases, tools);
const connector = await runConnector(cases);

const output = [
  "# Eval results (automated run)",
  "",
  `Server: ${mcpUrl}`,
  `Model: ${model}`,
  `Run: ${new Date().toISOString()}`,
  "",
  "## Part 1: tool choice (MCP tools/list plus the Messages API)",
  "",
  summary("Choice", choice),
  "",
  table(choice),
  "",
  "## Part 2: read-only prompts through the MCP connector",
  "",
  summary("Connector", connector),
  "",
  table(connector),
  "",
].join("\n");

await writeFile(new URL("../evals/results.md", import.meta.url), output, "utf8");
await writeFile(
  new URL("../evals/results.json", import.meta.url),
  JSON.stringify({ run: new Date().toISOString(), model, mcpUrl, choice, connector }, null, 2),
  "utf8",
);

console.log(summary("Choice", choice));
console.log(summary("Connector", connector));
console.log("Wrote evals/results.md and evals/results.json");

if (choice.some((result) => !result.pass) || connector.some((result) => !result.pass)) {
  process.exit(1);
}
