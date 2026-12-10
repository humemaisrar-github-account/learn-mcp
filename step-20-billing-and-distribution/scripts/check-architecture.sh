#!/usr/bin/env bash
# Architecture check for the Stockroom MCP server.
#
# It enforces the boundaries written in ARCHITECTURE.md that a text search can check:
#   R1  only src/postgres.ts and src/tenant.ts import the pg driver
#   R2  only src/tenant.ts sets the tenant with app.tenant_id
#   R3  only src/tenant.ts imports the postgres connection helper
#   R4  only src/index.ts and src/embeddings.ts read process.env directly
#   R5  every Durable Object name comes from tenantObjectName() or companyEventObject()
#
# What it cannot catch: whether a tool's input schema meaningfully accepts a company or
# user ID (it only reads names it is told to look for), whether SQL stays inside the
# tenant transaction, whether row-level security is forced on a new table, and any rule
# about code generation, generated widgets, or runtime behaviour. Those need tests and
# review. It also fails, rather than passing, when src/ is missing or a search errors.
set -u

root="$(cd "$(dirname "$0")/.." && pwd)"
src="$root/src"
fail=0

if [ ! -d "$src" ]; then
  echo "architecture check failed: $src is missing."
  exit 2
fi

# report RULE file:line text
report() {
  echo "architecture violation [$1]: $2"
  fail=1
}

# search <rule> <pattern>: print every match, or fail if grep itself errors.
search() {
  local rule="$1" pattern="$2" out status
  out="$(grep -rnE --include='*.ts' "$pattern" "$src")"
  status=$?
  if [ "$status" -eq 2 ]; then
    echo "architecture check failed: search for $rule errored."
    exit 2
  fi
  [ -n "$out" ] && printf '%s\n' "$out"
  return 0
}

allowed_file() {
  local file="$1"
  case "$file" in
    "$src/postgres.ts"|"$src/tenant.ts") return 0 ;;
    *) return 1 ;;
  esac
}

while IFS= read -r line; do
  [ -z "$line" ] && continue
  case "$line" in *"import type"*) continue ;; esac
  file="${line%%:*}"
  allowed_file "$file" || report "R1 pg driver import" "$line"
done < <(search "R1" 'from "pg"')

while IFS= read -r line; do
  [ -z "$line" ] && continue
  file="${line%%:*}"
  [ "$file" = "$src/tenant.ts" ] || report "R2 tenant setting" "$line"
done < <(search "R2" "app\.tenant_id")

while IFS= read -r line; do
  [ -z "$line" ] && continue
  file="${line%%:*}"
  [ "$file" = "$src/tenant.ts" ] || report "R3 postgres helper import" "$line"
done < <(search "R3" 'from "\./postgres')

while IFS= read -r line; do
  [ -z "$line" ] && continue
  file="${line%%:*}"
  case "$file" in
    "$src/index.ts"|"$src/embeddings.ts") ;;
    *) report "R4 direct environment read" "$line" ;;
  esac
done < <(search "R4" "process\.env\.")

while IFS= read -r line; do
  [ -z "$line" ] && continue
  case "$line" in
    *tenantObjectName\(*|*companyEventObject\(*|*companyBillingObject\(*) ;;
    *) report "R5 Durable Object naming" "$line" ;;
  esac
done < <(search "R5" "\.getByName\(")

if [ "$fail" -ne 0 ]; then
  echo "architecture check failed."
  exit 1
fi

echo "architecture check passed: 5 rules, $(find "$src" -name '*.ts' | wc -l | tr -d ' ') source files."
