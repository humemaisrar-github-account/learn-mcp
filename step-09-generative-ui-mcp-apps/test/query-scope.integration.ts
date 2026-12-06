import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";

const tenantParameter = /\b(?:WHERE|ON)\s+(?:\w+\.)?org_id\s*=\s*\$1\b/i;
const businessTable = /\b(?:sales|staging)\.(?:customers|categories|products|orders|order_items|flat_sales)\b/i;

function checkScope(sql: string) {
  assert.match(sql, tenantParameter, "Business query must constrain company to its first parameter.");
}

for (const file of ["sales.ts", "orders.ts"]) {
  const source = await readFile(new URL(`../src/${file}`, import.meta.url), "utf8");
  const queries = [...source.matchAll(/`([\s\S]*?)`|"([^"\r\n]*)"/g)]
    .map((match) => match[1] ?? match[2]).filter((sql) => businessTable.test(sql));
  assert.ok(queries.length > 0, `No business queries found in ${file}.`);
  for (const query of queries) checkScope(query);
}

const example = "SELECT count(*) FROM sales.orders WHERE org_id = $1";
checkScope(example);
assert.throws(() => checkScope(example.replace(" WHERE org_id = $1", "")));
console.log("Business query scope check passed and detected a removed company filter.");
