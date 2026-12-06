#!/usr/bin/env bash
# check-architecture.sh — enforce the boundaries in ARCHITECTURE.md.
#
# Run from anywhere; CI runs it on every push to staging/main
# (see .github/workflows/ci.yml). Every failure prints one line:
#   FAIL [RULE] file:line: message
# and the script exits non-zero when any check fails. A required folder
# or file that is missing is a failure, and so is a search that must
# find something finding nothing (an anchor pattern that vanished means
# the boundary it guarded moved without the rule changing).
#
# What this script CAN check (rules R1–R8 in ARCHITECTURE.md):
#   R1  the `pg` driver is imported only by src/neon.ts and
#       src/tenant-router.ts
#   R2  `new Client` only in neon.ts; `new Pool` only in tenant-router.ts
#   R3  set_config / BEGIN / COMMIT / ROLLBACK only in neon.ts and
#       tenant-router.ts
#   R4  raw client.query only in neon.ts (inside queryClient) and
#       tenant-router.ts (transaction control); queryClient is defined
#       in neon.ts
#   R5  console.log only in src/logging.ts
#   R6  `any` only in src/index.ts and src/logging.ts
#   R7  no imports from another step folder (no `../` imports in src/)
#   R8  registerTool / registerAppTool only in src/index.ts; the
#       McpServer is created once there; the logging wrapper is in place
#   Layout: the folders and files a step must have all exist.
#
# What it CANNOT catch (human-checked; see ARCHITECTURE.md):
#   - whether a justifying comment for an `any` is actually a good
#     reason (it checks only the file, plus that the two known comments
#     still exist as anchors);
#   - whether a new table has RLS and policies, or a new background
#     handler re-checks membership before a consequential action (R10);
#   - whether a new tool's description and schema are clear to the model;
#   - whether a secret has been pasted into a string literal (R9);
#   - whether a new module respects the spirit of a boundary while
#     passing its letter — for example, smuggling a database client out
#     of neon.ts through a new export (the script catches a new `pg`
#     import anywhere, but not a new export of a client).
#
# Generated code is excluded from every check: src/widgets.generated.ts
# is a bundled widget file, not hand-written source.
#
# To change a rule: change ARCHITECTURE.md and this script first, in
# one change, with the reason — then change the code in a separate
# change. Never change a rule and the code it governs together.
set -euo pipefail

STEP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$STEP_DIR"

failures=0

fail() { # fail RULE FILE LINE MESSAGE
  echo "FAIL [$1] $2:$3: $4"
  failures=$((failures + 1))
}

require_dir() { # require_dir DIR
  if [ ! -d "$1" ]; then
    fail "layout" "$1" "-" "required folder is missing"
  fi
}

require_file() { # require_file FILE
  if [ ! -f "$1" ]; then
    fail "layout" "$1" "-" "required file is missing"
  fi
}

# require_match RULE PATTERN FILE — fails when a search that MUST find
# something finds nothing (the anchor for a boundary is gone).
require_match() { # require_match RULE PATTERN FILE
  if ! grep -q -E -- "$2" "$3" 2>/dev/null; then
    fail "$1" "$3" "-" "expected pattern not found: $2"
  fi
}

# check_only_in RULE PATTERN ALLOWED_FILE... — every grep hit for
# PATTERN in src/ whose file is not in the allowed list is a failure.
check_only_in() {
  local rule="$1"
  local pattern="$2"
  shift 2
  local allowed=("$@")
  while IFS= read -r hit; do
    [ -z "$hit" ] && continue
    local file="${hit%%:*}"
    local rest="${hit#*:}"
    local line="${rest%%:*}"
    local ok=0
    for a in "${allowed[@]}"; do
      if [ "$file" = "$a" ]; then ok=1; fi
    done
    if [ "$ok" -eq 0 ]; then
      fail "$rule" "$file" "$line" "appears outside ${allowed[*]}"
    fi
  done < <(grep -rn --include='*.ts' --exclude='*.generated.ts' -E "$pattern" src/ 2>/dev/null || true)
}

# check_none RULE PATTERN — any hit at all is a failure.
check_none() { # check_none RULE PATTERN
  while IFS= read -r hit; do
    [ -z "$hit" ] && continue
    local file="${hit%%:*}"
    local rest="${hit#*:}"
    local line="${rest%%:*}"
    fail "$1" "$file" "$line" "forbidden pattern: $2"
  done < <(grep -rn --include='*.ts' --exclude='*.generated.ts' -E "$2" src/ 2>/dev/null || true)
}

# ---- layout -------------------------------------------------------------
for dir in src test scripts evals widgets widgets/src/library db migrations; do
  require_dir "$dir"
done
for file in ARCHITECTURE.md OBSERVABILITY.md NOTES.md INTENTS.md \
  src/logging.ts src/index.ts src/neon.ts src/tenant-router.ts \
  evals/prompts.json evals/dashboard-prompts.json scripts/eval-prompts.mjs; do
  require_file "$file"
done
# Step 19 (step-16 untrusted-text rule, machine-checked here): no widget
# renders untrusted text as markup — React escapes by default, and any
# dangerouslySetInnerHTML={...} assignment in widgets/src is a failure.
# (The pattern matches the JSX assignment, not the word in a comment.)
if grep -rn -E "dangerouslySetInnerHTML\s*=\s*\{" widgets/src/ 2>/dev/null; then
  fail "untrusted-text" "widgets/src" "-" "dangerouslySetInnerHTML must never appear in a widget"
fi

if [ ! -d src ]; then
  echo "check-architecture: src/ is missing, skipping source checks"
else
  # ---- R1: the pg driver lives in neon.ts and tenant-router.ts only -----
  check_only_in "R1" 'from ["'"'"']pg["'"'"']' \
    src/neon.ts src/tenant-router.ts
  require_match "R1" 'from ["'"'"']pg["'"'"']' src/neon.ts

  # ---- R2: connections are created in two places only -------------------
  check_only_in "R2" 'new Client\(' src/neon.ts
  check_only_in "R2" 'new Pool\(' src/tenant-router.ts

  # ---- R3: tenant scoping and transactions in the tenant module only ----
  check_only_in "R3" 'set_config' src/neon.ts src/tenant-router.ts
  check_only_in "R3" '"BEGIN"|"COMMIT"|"ROLLBACK"' \
    src/neon.ts src/tenant-router.ts

  # ---- R4: every query passes through queryClient -----------------------
  check_only_in "R4" 'client\.query\(' src/neon.ts src/tenant-router.ts
  require_match "R4" 'export async function queryClient' src/neon.ts

  # ---- R5: structured logging only through src/logging.ts ---------------
  check_only_in "R5" 'console\.log\(' src/logging.ts
  require_match "R5" 'export function (logEvent|withToolLogging|withSpan)' \
    src/logging.ts

  # ---- R6: `any` only in index.ts and logging.ts, with a reason ---------
  check_only_in "R6" '(: any|as any|<any|any\[\])' \
    src/index.ts src/logging.ts
  # Anchors: the two justifying comments must still exist.
  require_match "R6" 'schema-agnostic' src/index.ts
  require_match "R6" 'carried by T' src/logging.ts

  # ---- R7: steps are self-contained — no imports from another folder ----
  check_none "R7" 'from ["'"'"']\.\./'

  # ---- R8: tools are registered in one place ---------------------------
  check_only_in "R8" 'register(Tool|AppTool)\(' src/index.ts
  require_match "R8" 'new McpServer\(' src/index.ts
  require_match "R8" 'server\.registerTool = ' src/index.ts
fi

if [ "$failures" -gt 0 ]; then
  echo "check-architecture: $failures failure(s) — see ARCHITECTURE.md"
  exit 1
fi
echo "check-architecture: PASS (R1–R8, layout)"
