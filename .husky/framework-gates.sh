# shellcheck shell=sh
# Framework gates — SYNCED by the boilerplate updater (`husky` component).
#
# WHY THIS FILE EXISTS. `.husky/pre-commit` and `.husky/pre-push` are on the
# updater's PROTECTED_WATCHLIST: delivered once when missing, then never
# overwritten, because a project's own gates live in them. The consequence was
# that a gate added upstream never reached a project scaffolded earlier — four
# of them had already failed to land anywhere downstream. This file carries the
# gates upstream owns and IS synced; each hook sources it and calls one
# function, keeping its own ordering and its own extra gates around that call.
#
# CONTRACT FOR A HOOK. Source this file, then call the function for the hook:
#
#   GATES="$(dirname -- "$0")/framework-gates.sh"
#   if [ -f "$GATES" ]; then . "$GATES"; framework_gates_pre_commit; fi
#
# The guard is not decoration: `.husky/_/h` runs the hook under `sh -e`, so a
# `.` on a file that is not there kills the hook outright. A rollback, a sparse
# checkout or a half-applied sync can leave the hooks present and this file
# absent, and a repo in that state must still be committable.
#
# CONTRACT FOR THIS FILE. Only gates every scaffolded project can run. No
# package.json script key that does not already exist in every project (see the
# note in `framework_gates_pre_push`), no project-specific paths, POSIX sh only.
# Adding a gate here is how it reaches every downstream repo on the next sync.

# SCOPE KNOB. `checks.hooks.scope` in `.agents/project.yaml` (documented in
# `.agents/project.schema.yaml`): `full`, the default, runs every gate below as
# it always has; `staged` runs each always-on gate only when the staged files
# (pre-commit) or the push range (pre-push) touch its inputs, and names what it
# skipped. Read with awk, never a `bun` process, so `full` makes exactly the
# calls it made before the knob existed. Anything unreadable means `full`.
_fg_scope_value() {
  [ -f .agents/project.yaml ] || return 0
  awk '
    { sub(/\r$/, "") }
    /^[^[:space:]#]/ { inchecks = ($0 ~ /^checks:[[:space:]]*(#.*)?$/); inhooks = 0; cind = -1; next }
    !inchecks { next }
    /^[[:space:]]*(#.*)?$/ { next }
    { match($0, /^[[:space:]]*/); ind = RLENGTH }
    cind < 0 { cind = ind }
    ind == cind {
      inhooks = 0
      if ($0 ~ /^[[:space:]]*hooks:[[:space:]]*\{/) {
        v = $0
        if (match(v, /scope:[[:space:]]*[^,}#[:space:]]+/)) { v = substr(v, RSTART, RLENGTH); sub(/scope:[[:space:]]*/, "", v); gsub(/["\047]/, "", v); print v; exit }
        next
      }
      if ($0 ~ /^[[:space:]]*hooks:[[:space:]]*(#.*)?$/) { inhooks = 1; hind = -1 }
      next
    }
    inhooks && ind > cind {
      if (hind < 0) { hind = ind }
      if (ind == hind && $0 ~ /^[[:space:]]*scope:/) {
        v = $0; sub(/^[[:space:]]*scope:[[:space:]]*/, "", v); sub(/[[:space:]]+#.*$/, "", v); sub(/[[:space:]]+$/, "", v); gsub(/["\047]/, "", v)
        print v; exit
      }
    }
  ' .agents/project.yaml
}

# Sets `_fg_mode` (full|staged). An unknown value warns and runs every gate.
_fg_resolve_scope() {
  _fg_mode=full
  _fg_skipped=
  _fg_value=$(_fg_scope_value 2>/dev/null) || _fg_value=
  case "$_fg_value" in
    ''|full) ;;
    staged) _fg_mode=staged ;;
    *) echo "⚠️  checks.hooks.scope in .agents/project.yaml is \"$_fg_value\", not full or staged: every gate runs (full)." ;;
  esac
}

# What every gate reads besides its own files: the tooling, its config and the
# install. A change outside this set and each gate's own inputs is content.
_FG_COMMON='^(cli/|scripts/|\.agents/|\.template/)|^(AGENTS\.md|CLAUDE\.md|\.gitignore|package\.json|bun\.lockb?)$'

# _fg_touches <ERE>: true in `full`; in `staged`, true when a file of the set
# matches the common inputs or <ERE>.
_fg_touches() {
  [ "$_fg_mode" = staged ] || return 0
  printf '%s\n' "$_fg_files" | grep -qE "$_FG_COMMON|$1"
}

# _fg_gate <name> <ERE> <command...>: run the command, or record it as skipped.
# The command's status is the function's, so it works inside an `&&` chain.
_fg_gate() {
  _fg_name=$1
  _fg_re=$2
  shift 2
  if _fg_touches "$_fg_re"; then
    "$@"
    return
  fi
  _fg_skipped="${_fg_skipped:+$_fg_skipped, }$_fg_name"
  return 0
}

# A deletion can break a link or a cited path anywhere, so it counts for the
# gates that check those (`skills:check`, `docs:check`).
_fg_deleted_or() {
  if [ "$_fg_mode" = staged ] && [ -n "$_fg_deleted" ]; then
    printf '%s' '.'
  else
    printf '%s' "$1"
  fi
}

_fg_report_skipped() {
  if [ -n "$_fg_skipped" ]; then
    echo "ℹ️  checks.hooks.scope: staged. Skipped (no $1 touches their inputs): $_fg_skipped."
  fi
  return 0
}

_FG_TYPES='\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|json)$'
_FG_LINT='\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|json|jsonc|json5|ya?ml|toml)$|(^|/)eslint\.config'
_FG_KATA='^tests/components/|^kata-manifest\.json$'

_FG_VARS='^\.context/'
_FG_SKILLS='^\.context/|^(tests|api)/'
_FG_FORMAT='\.(json|ya?ml|css|scss|html)$|(^|/)\.prettier'
_FG_ENV='^\.env\.example$|^\.env[^/]*\.schema$'
_FG_DOCS='\.(md|mdx|html)$'
# The cross-harness contract, shared by the pre-commit gate and the pre-push one.
_FG_COMPAT='^(\.agents/hooks/|\.claude/commands/|\.opencode/commands/|\.opencode/plugins/|\.codex/|\.claude/settings\.json$|\.mcp\.json$|opencode\.jsonc$|\.pi/mcp\.json$|\.pi/extensions/agentic-qa\.js$|cli/lib/agent-compatibility.*\.ts$|scripts/agent-compatibility.*\.ts$)'
_FG_ZERO_OID='^0+$'

# The files of the push range, from the refs git writes on the hook's stdin.
# It reads stdin here, in the function body: inside `$(...)` the caller's stdin
# would be lost. The same lines are handed back as stdin, so a project gate
# after `framework_gates_pre_push` can still read them. No refs (a terminal, an
# empty stdin, a caller that already read it) or any git failure means `full`.
_fg_push_range() {
  _fg_files=
  _fg_deleted=
  _fg_refs=
  if [ -t 0 ]; then
    _fg_mode=full
    return 0
  fi
  while IFS= read -r _fg_line || [ -n "$_fg_line" ]; do
    [ -n "$_fg_line" ] && _fg_refs="${_fg_refs:+$_fg_refs
}$_fg_line"
  done
  if [ -z "$_fg_refs" ]; then
    _fg_mode=full
    return 0
  fi
  exec 0<<_FG_REFS_EOF
$_fg_refs
_FG_REFS_EOF
  set -f
  _fg_ifs=$IFS
  IFS='
'
  for _fg_line in $_fg_refs; do
    IFS=' '
    # shellcheck disable=SC2086
    set -- $_fg_line
    IFS='
'
    if [ "$#" -lt 4 ] || printf '%s\n' "$2" | grep -qE "$_FG_ZERO_OID"; then continue; fi
    if ! printf '%s\n' "$4" | grep -qE "$_FG_ZERO_OID" && git cat-file -e "$4^{commit}" 2>/dev/null; then
      _fg_out=$(git diff --name-only --no-renames "$4" "$2") \
        && _fg_del=$(git diff --name-only --no-renames --diff-filter=D "$4" "$2") \
        || { _fg_mode=full; break; }
    else
      _fg_out=$(git log -m --format= --name-only --no-renames "$2" --not --remotes) \
        && _fg_del=$(git log -m --format= --name-only --no-renames --diff-filter=D "$2" --not --remotes) \
        || { _fg_mode=full; break; }
    fi
    _fg_files="${_fg_files:+$_fg_files
}$_fg_out"
    _fg_deleted="$_fg_deleted$_fg_del"
  done
  IFS=$_fg_ifs
  set +f
  return 0
}

_fg_vars_env_check() {
  VARS_ENV_CHECK_DRIFT=warn bun run vars:env:check
}

# Gates that run on EVERY commit. Fast, full-repo, plus the freshness checks
# that only matter when the staged set touches what they guard.
framework_gates_pre_commit() {
  _fg_resolve_scope
  if [ "$_fg_mode" = staged ]; then
    # No renames: a moved file counts at its old path too.
    _fg_files=$(git diff --cached --name-only --no-renames --diff-filter=ACMRD) \
      && _fg_deleted=$(git diff --cached --name-only --no-renames --diff-filter=D) \
      || _fg_mode=full
  fi

  # Light-weight repo health checks (fast, cover full repo): on every commit,
  # or with `checks.hooks.scope: staged` only when the staged set touches them.
  _fg_gate types:check "$_FG_TYPES" bun run types:check
  _fg_gate vars:check "$_FG_VARS" bun run vars:check
  _fg_gate skills:check "$(_fg_deleted_or "$_FG_SKILLS")" bun run skills:check
  _fg_report_skipped "staged file"

  _fg_staged=$(git diff --cached --name-only --diff-filter=ACMRD)

  # kata-manifest freshness gate — only runs when staged files affect it.
  if echo "$_fg_staged" | grep -qE '^(tests/components/|scripts/kata-manifest\.ts$|kata-manifest\.json$)'; then
    bun run kata:manifest:check || {
      echo ""
      echo "❌ kata-manifest.json is stale. Fix:"
      echo "   bun run kata:manifest && git add kata-manifest.json"
      exit 1
    }
  fi

  # project-schema freshness gate — only runs when staged files affect it.
  #
  # TWO guards, both load-bearing. The package.json grep honours this file's
  # contract ("no script key that does not already exist in every project"): a
  # project synced to this release's husky but not its package.json would
  # otherwise have every commit touching `.agents/` killed by a missing script.
  # And `agents:schema:check` itself exits 0 with a note in any repo that is NOT
  # the boilerplate, because the schema is SYNCED there rather than generated —
  # so even when the key IS present downstream, this gate cannot fail for a
  # reason the project can do nothing about.
  if echo "$_fg_staged" | grep -qE '^(\.agents/project\.yaml$|\.agents/project\.schema\.yaml$|cli/lib/agents-schema\.ts$|scripts/agents-schema\.ts$)' \
    && grep -q '"agents:schema:check"' package.json 2>/dev/null; then
    bun run agents:schema:check || {
      echo ""
      echo "❌ .agents/project.schema.yaml and .agents/project.yaml disagree (the check above names each path). Fix:"
      echo "   a value out of sync:   bun run agents:schema && git add .agents/project.schema.yaml"
      echo "   a key on one side only: add it to the other file by hand (schema: with its comment; yaml: value only)"
      exit 1
    }
  fi

  # env-schema freshness gate — only runs when staged files affect it, and only
  # where the script exists (same two guards as the project-schema gate above).
  # `.env.core.schema` is GENERATED from cli/lib/variables-manifest.ts; the check
  # also loads the committed schema pair through the pinned varlock, so a
  # varlock bump that breaks the import fails here, not in someone's session,
  # and fails a secret-looking key without @sensitive in ANY root .env*.schema
  # (`varlock load --agent` would print its value in clear).
  if echo "$_fg_staged" | grep -qE '^(cli/lib/variables-manifest\.ts$|cli/lib/env-schema\.ts$|scripts/env-schema\.ts$|\.env(\.[^/]+)?\.schema$|package\.json$)' \
    && grep -q '"vars:schema:check"' package.json 2>/dev/null; then
    bun run vars:schema:check || {
      echo ""
      echo "❌ .env.core.schema is stale, a secret-looking key lacks @sensitive, or the schema pair does not load."
      echo "   Stale core: bun run vars:schema && git add .env.core.schema"
      echo "   Missing @sensitive: add it above each key the check names"
      exit 1
    }
  fi

  # skill-registry freshness gate — only runs when staged files affect it.
  if echo "$_fg_staged" | grep -qE '^(\.agents/skills/.+/SKILL\.md$|scripts/build-skill-registry\.ts$|\.agents/skills/REGISTRY\.md$)'; then
    bun run skills:registry:check || {
      echo ""
      echo "❌ .agents/skills/REGISTRY.md is stale. Fix:"
      echo "   bun run skills:registry && git add .agents/skills/REGISTRY.md"
      exit 1
    }
  fi

  # cross-harness compatibility gate — only runs when staged files affect it.
  # Covers the generated Claude skills alias, a harness command that shadows a
  # skill, the hook adapters and MCP parity across the host configs.
  # Everything it guards is generated or mirrored, so a hand-edit is invisible to
  # every other check.
  if echo "$_fg_staged" | grep -qE "$_FG_COMPAT"; then
    bun run agents:compat:check || {
      echo ""
      echo "❌ Cross-harness compatibility is out of contract. Fix:"
      echo "   bun run agents:compat   # repairs the Claude skills alias, moves a command that shadows a skill to .backups/"
      echo "   then stage the deletion of any command it moved"
      exit 1
    }
  fi

  # documentation-contract reminder — WARN-ONLY at commit time (ADR-0016): the
  # pages a marked region names often land in the next commit of the same push.
  # The pre-push run below is the one that blocks.
  framework_gate_doc_contracts --staged || true
}

# Gates that run before a PUSH: ONLY the checks pre-commit does not already run
# per-commit.
#
# pre-commit covers (every commit): types:check, vars:check, skills:check
#   + conditional freshness gates (kata:manifest:check, agents:schema:check,
#     vars:schema:check, skills:registry:check, agents:compat:check), each only
#     when the staged files affect what it guards
#   + the documentation-contract reminder, warn-only.
# pre-push adds the full-repo checks pre-commit skips for speed. With
# `checks.hooks.scope: staged` each one below runs only when the push range
# touches its inputs (SCOPE KNOB above); the doc contracts and the git policy
# check always run:
#   - format:check / lint:check  full repo (lint-staged only touches staged files at commit)
#   - vars:env:check             not run at commit time. Runs with
#                                VARS_ENV_CHECK_DRIFT=warn: the manifest/.env.example parity
#                                rules stay FATAL (they describe the repo), but the
#                                process-env-vs-.env drift rule only WARNS here, because it
#                                describes the developer's machine — a stale variable in some
#                                ancestor shell must not block pushing an unrelated change.
#                                `bun run repo:check` (and any direct run) leaves the variable
#                                unset, so drift is a hard error there.
#   - skills:registry:check      unconditional safety net — a commit in the push range may
#                                have changed the registry without pre-commit catching it.
#   - kata:manifest:check        unconditional safety net — same rationale as the registry.
#   - agents:compat:check        unconditional safety net for the cross-harness contract:
#                                the generated `.claude/skills` alias, no harness command
#                                named like a skill (it would hide the skill's instructions),
#                                the three hook adapters, MCP parity for every server
#                                declared in .mcp.json across `.mcp.json` / `opencode.jsonc`
#                                / `.codex/config.toml`, and that eslint.config.js wires
#                                every block the synced base exports. All of it is generated or mirrored,
#                                so nothing else notices when a command shadows a skill or an
#                                MCP is added to one host only.
#                                Fix is always `bun run agents:compat` (regenerates + repairs).
#   - docs:check                 unconditional: dead links and paths, a quoted `bun run` name
#                                package.json does not declare, Critical Rule #17 facts. At
#                                commit time it runs only when docs are staged, the inverse
#                                of drift: a script renamed without touching any doc passed
#                                every hook. Skipped where package.json lacks the key.
#   - doc contracts              `scripts/lint-doc-contracts.ts --push` (ADR-0016): a change
#                                inside a `LINT.IfChange(label)` region of the push range
#                                BLOCKS unless every page its `LINT.ThenChange(...)` names
#                                changed too, or a commit carries `Docs-Checked: <label>
#                                <reason>`. Maintainer-only in v1: prints one line and exits
#                                0 in a downstream project. Called by path, guarded by `-f`,
#                                like the commit-msg check (no package.json key needed).
#   - git:policy verify          declared git_strategy vs the host's enforced ruleset —
#                                pre-push is exactly when that parity matters. Hook-safe by
#                                design: an unreachable host (offline, no gh, no auth) warns
#                                and exits 0 (absence of data is not drift), and divergences
#                                listed in git_strategy.policy.accepted_divergences report
#                                as ACCEPTED, not drift. Only UNACCEPTED drift blocks a push.
#   - edd gate                   the evidence gate (EDD), FIRST in the chain so a failing check
#                                still leaves its record under .session/evidence/. Inert (no bun
#                                process) unless git_strategy.policy.direct_push_to_protected is
#                                `evidence`; called by path, guarded by `-f` (framework_gate_evidence).
#                                It runs the contract's pre-push checks side by side and lists each
#                                one that passed on HEAD; format:check and lint:check below then skip
#                                when the list holds the same command (_fg_once), so a check runs once.
#   - shared:check               the files shared with the dev boilerplate still match their
#                                hashes, where scripts/shared-files.json and the key exist.
#   - varlock load               the developer's own .env against the committed env schema
#                                (.env.schema + .env.core.schema). WARN-ONLY in this phase: it
#                                describes the developer's machine, like vars:env:check's drift
#                                rule, and the runtime does not yet go through varlock. Runs
#                                only when the schema and the pinned devDependency are both
#                                present, so a project synced to this gates file but not to
#                                this package.json is untouched. Output is redacted by varlock
#                                (sensitive values never print); we still send it to /dev/null
#                                and name the command to rerun, so the hook stays quiet on green.
#
# Commands are still spelled out here rather than behind one aggregate npm script:
# every command below already exists in every scaffolded project, so this function
# cannot be broken by a package.json key that lands in a separate, partially-applied
# sync phase. The full suite (incl. types/vars/skills) lives in `repo:check` for
# CI / manual runs.
framework_gates_pre_push() {
  _fg_resolve_scope
  _fg_edd_passed=
  _fg_deduped=
  if [ "$_fg_mode" = staged ]; then _fg_push_range; fi
  # `git:policy verify` reads the host, not the range: it always runs.
  framework_gate_evidence \
    && _fg_gate format:check "$_FG_FORMAT" _fg_once bun run format:check \
    && _fg_gate lint:check "$_FG_LINT" _fg_once bun run lint:check \
    && _fg_gate vars:env:check "$_FG_ENV" _fg_vars_env_check \
    && _fg_gate skills:registry:check '^\.agents/skills/' bun run skills:registry:check \
    && _fg_gate kata:manifest:check "$_FG_KATA" bun run kata:manifest:check \
    && _fg_gate agents:compat:check "$_FG_COMPAT" bun run agents:compat:check \
    && _fg_gate docs:check "$(_fg_deleted_or "$_FG_DOCS")" framework_gate_docs_check \
    && framework_gate_doc_contracts --push \
    && bun run git:policy verify \
    && framework_gate_shared_check \
    && _fg_gate varlock "$_FG_ENV" framework_gate_varlock_warn \
    && _fg_report_skipped "file in the push range" \
    && _fg_report_deduped
}

# Gate that runs on the COMMIT MESSAGE (`.husky/commit-msg`, which passes the
# message file git hands it as $1). WARN-ONLY by contract: the forensic-trailer
# check (AGENTS.md Critical Rule #3, canon in git-flow-master §3.2) prints what
# is missing or forbidden and never blocks, so a human commit, a merge or an
# emergency fix always lands. The script ships in the `scripts` component, a
# separate sync phase from this file, so a project that has this function but
# not the script yet is skipped silently rather than broken.
framework_gates_commit_msg() {
  if [ -f scripts/check-commit-trailers.ts ]; then
    bun scripts/check-commit-trailers.ts "$1" || true
  fi
  return 0
}

# `docs:check` on every push, where the script exists (a project synced to this
# file before its package.json gained the key is skipped, never broken).
framework_gate_docs_check() {
  if grep -q '"docs:check"' package.json 2>/dev/null; then
    bun run docs:check || return 1
  fi
  return 0
}

# The documentation-contract gate (ADR-0016), by path: `--staged` warns,
# `--push` blocks. The script ships in the `scripts` component, a separate sync
# phase from this file, so a project without it yet is skipped silently.
framework_gate_doc_contracts() {
  if [ -f scripts/lint-doc-contracts.ts ]; then
    bun scripts/lint-doc-contracts.ts "$1" || return 1
  fi
  return 0
}

# Prints `git_strategy.<sub>.<key>` of the project.yaml on stdin, block or flow
# style. A key is read only at the indent of the block's own children, so a line
# inside a block scalar (a `description: >` paragraph) can never be taken for it.
_fg_strategy_value() {
  awk -v want_sub="$1" -v want_key="$2" '
    function token(s) { sub(/^[[:space:]]*/, "", s); match(s, /^[^,}#[:space:]]*/); s = substr(s, 1, RLENGTH); gsub(/["\047]/, "", s); return s }
    { sub(/\r$/, "") }
    /^[[:space:]]*(#.*)?$/ { next }
    { match($0, /^[[:space:]]*/); ind = RLENGTH; line = substr($0, ind + 1) }
    ind == 0 { ings = (line ~ /^git_strategy:[[:space:]]*(#.*)?$/); gi = -1; insub = 0; next }
    !ings { next }
    gi < 0 { gi = ind }
    ind == gi {
      insub = 0; si = -1
      if (index(line, want_sub ":") != 1) { next }
      rest = substr(line, length(want_sub) + 2)
      sub(/[[:space:]]#.*$/, "", rest)
      if (rest ~ /^[[:space:]]*(#.*)?$/) { insub = 1; next }
      if (rest ~ /^[[:space:]]*\{/ && match(rest, "[{,[:space:]]" want_key ":")) { v = token(substr(rest, RSTART + RLENGTH)); found = 1; exit }
      next
    }
    insub && si < 0 { si = ind }
    insub && ind == si && index(line, want_key ":") == 1 { v = token(substr(line, length(want_key) + 2)); found = 1; exit }
    END { if (found) print v }
  '
}

# Prints the effective `direct_push_to_protected` of the project.yaml on stdin:
# `forbidden`, `confirm` or `allowed` when `git_strategy.policy` says so, and
# `evidence` for anything else, a missing key, a null value or a missing block
# included (Critical Rule #5, scripts/git-policy.ts).
_fg_policy_value() {
  _fg_pv=$(_fg_strategy_value policy direct_push_to_protected)
  case "$_fg_pv" in
    forbidden|confirm|allowed) printf '%s\n' "$_fg_pv" ;;
    *) printf 'evidence\n' ;;
  esac
}

# Succeeds when git_strategy declares a branch_policy map: a branch in it may be
# `evidence` while git_strategy.policy is not, so the gate runs and decides per branch.
_fg_has_branch_policy() {
  awk '
    { sub(/\r$/, "") }
    /^[[:space:]]*(#.*)?$/ { next }
    { match($0, /^[[:space:]]*/); ind = RLENGTH; line = substr($0, ind + 1) }
    ind == 0 { ings = (line ~ /^git_strategy:[[:space:]]*(#.*)?$/); gi = -1; next }
    !ings { next }
    gi < 0 { gi = ind }
    ind == gi && match(line, /^["\047]?branch_policy["\047]?:/) {
      rest = substr(line, RLENGTH + 1); sub(/[[:space:]]#.*$/, "", rest); gsub(/[[:space:]]/, "", rest)
      if (rest != "null" && rest != "~" && rest != "{}") { found = 1; exit }
    }
    END { exit found ? 0 : 1 }
  '
}

_fg_remote_refs() {
  _fg_prod=$(_fg_strategy_value branches production < .agents/project.yaml 2>/dev/null)
  [ "$_fg_prod" = null ] && _fg_prod=''
  printf '%s\n' refs/remotes/origin/HEAD refs/remotes/origin/main refs/remotes/origin/master
  case "$_fg_prod" in
    ''|main|master) ;;
    *) printf 'refs/remotes/origin/%s\n' "$_fg_prod" ;;
  esac
}

# The gate is on when the working tree OR the remote's copy reads as
# `evidence`, so an uncommitted local edit cannot switch it off; leaving
# `evidence` is a push the gate itself checks. A remote ref without the file
# does not count.
_fg_evidence_on() {
  if [ ! -f .agents/project.yaml ] || [ "$(_fg_policy_value < .agents/project.yaml 2>/dev/null)" = evidence ] || _fg_has_branch_policy < .agents/project.yaml 2>/dev/null; then return 0; fi
  for _fg_ref in $(_fg_remote_refs); do
    _fg_yaml=$(git show "$_fg_ref:.agents/project.yaml" 2>/dev/null) || continue
    if [ "$(printf '%s\n' "$_fg_yaml" | _fg_policy_value 2>/dev/null)" = evidence ] || printf '%s\n' "$_fg_yaml" | _fg_has_branch_policy 2>/dev/null; then return 0; fi
  done
  return 1
}

# The evidence gate (spec WP-D): `scripts/edd.ts gate` re-runs the contract's
# pre-push checks, verifies the evidence commit a protected ref needs and
# writes the record. Inert unless the policy is `evidence` (_fg_evidence_on), so every other
# policy pushes exactly as before. The refs on stdin are read here and handed
# back as stdin, so the gates after this one still see them.
framework_gate_evidence() {
  _fg_edd_passed=$(git rev-parse --git-path edd-passed 2>/dev/null) || _fg_edd_passed=
  if [ -n "$_fg_edd_passed" ]; then rm -f "$_fg_edd_passed"; fi
  if [ -n "$_fg_edd_passed" ] && [ -e "$_fg_edd_passed" ]; then _fg_edd_passed=; fi
  _fg_evidence_on || return 0
  if [ ! -f scripts/edd.ts ]; then
    for _fg_ref in $(_fg_remote_refs); do
      if git cat-file -e "$_fg_ref:scripts/edd.ts" 2>/dev/null; then
        echo "❌ The evidence policy is on and scripts/edd.ts is missing here but present on $_fg_ref: restore it, the gate cannot be skipped by deleting it."
        return 1
      fi
    done
    return 0
  fi
  if [ -t 0 ]; then
    EDD_PASSED="$_fg_edd_passed" bun scripts/edd.ts gate
    return
  fi
  _fg_edd_refs=
  while IFS= read -r _fg_line || [ -n "$_fg_line" ]; do
    [ -n "$_fg_line" ] && _fg_edd_refs="${_fg_edd_refs:+$_fg_edd_refs
}$_fg_line"
  done
  exec 0<<_FG_EDD_EOF
$_fg_edd_refs
_FG_EDD_EOF
  printf '%s\n' "$_fg_edd_refs" | EDD_PASSED="$_fg_edd_passed" bun scripts/edd.ts gate
}

# _fg_once <command...>: skip a command the evidence gate of this push already
# ran and passed on HEAD (it wrote "<HEAD sha> <command>" to the file above),
# so the same check on the same tree does not run twice; anything else runs it.
_fg_once() {
  if [ -n "$_fg_edd_passed" ] && [ -f "$_fg_edd_passed" ]; then
    _fg_head=$(git rev-parse HEAD 2>/dev/null) || _fg_head=
    if [ -n "$_fg_head" ] && grep -qxF -- "$_fg_head $*" "$_fg_edd_passed"; then
      _fg_deduped="${_fg_deduped:+$_fg_deduped, }$*"
      return 0
    fi
  fi
  "$@"
}

_fg_report_deduped() {
  if [ -n "$_fg_deduped" ]; then
    echo "ℹ️  Passed in the evidence gate of this push, not run again: $_fg_deduped."
  fi
  return 0
}

# `shared:check` on every push where the manifest and the key exist (inert
# outside the boilerplate's own checkout, see scripts/shared-check.ts).
framework_gate_shared_check() {
  if [ -f scripts/shared-files.json ] && grep -q '"shared:check"' package.json 2>/dev/null; then
    bun run shared:check || return 1
  fi
  return 0
}

# The warn-only env-schema validation described above. A function so the
# `&&` chain in framework_gates_pre_push stays one expression: this never
# returns non-zero, because a red here is advice, not a block, until the
# runtime itself goes through varlock.
framework_gate_varlock_warn() {
  if [ -f .env.schema ] && grep -q '"varlock"' package.json 2>/dev/null; then
    if ! bunx varlock load --agent >/dev/null 2>&1; then
      echo ""
      echo "⚠️  varlock: your .env does not satisfy .env.schema (warn-only for now)."
      echo "   See what is missing (values are redacted):  bunx varlock load"
    fi
  fi
  return 0
}
