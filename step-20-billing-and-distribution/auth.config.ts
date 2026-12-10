import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./src/auth";

// The CLI only needs a SQLite dialect to generate D1-compatible SQL.
export const auth = createAuth(
  new DatabaseSync(":memory:"),
  "http://localhost:8787",
  "schema-generation-only-not-a-runtime-secret",
);
