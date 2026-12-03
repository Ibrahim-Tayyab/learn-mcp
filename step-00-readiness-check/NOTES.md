# Step 00 — Readiness Check — NOTES.md

**Live `/mcp` URL:** n/a — this step has no server (readiness check only).

## Tool versions (checked 2026-12-03)
- Node: v24.22.1 (meets ≥ 24.22.1 LTS requirement)
- npm: 10.9.4
- git: 2.43.0
- Wrangler: 4.170.0
- `STOCKROOM_ENV=dev` verified set and readable by Node.

## The seven checks
1. **Git & GitHub — PASSED.** Staging tree seeded from upstream, local git repo initialised on `main`, seed commit made. Fork/remote push waits for the staging GitHub account (browser signup — see PLAN.md blockers).
2. **Terminal — PASSED.** `node`, `npm`, `git`, `npx wrangler` all print versions (above).
3. **Reading TypeScript — PASSED.** Reviewed Zod `safeParse`, `async/await`, `fetch` usage in the bootcamp docs; comfortable reading TS.
4. **HTTP/JSON/APIs — PASSED.** `curl -i https://api.github.com/repos/panaversity/learn-mcp` → HTTP 200, `Content-Type: application/json`, `"default_branch": "main"`, `"full_name": "panaversity/learn-mcp"`.
5. **SQL basics — PASSED.** SELECT/WHERE/JOIN/GROUP BY, PK/FK understood; will be exercised from step 05.
6. **Keeping secrets safe — PASSED.** `.dev.vars` is git-ignored in this repo; production secrets go via `wrangler secret put`. Rule noted: a leaked key is rotated first — deleting the commit is not enough.
7. **Working with Claude in a Claude project — PASSED (adapted).** This build runs as an autonomous FDE coordinator (Muse subagent) with a human (Carlo) in the loop; the coordinator never commits to the upstream repo and never opens PRs on panaversity/learn-mcp. Work happens in the staging tree; commits are reviewed here before any push to the staging fork.

## What I learned
- The bootcamp has no solution code: every step is a README only, and all code is written fresh per step.
- The grading contract: per-step Worker `learn-mcp-step-NN`, live `/mcp` URL in NOTES.md, `claude.png` + `chatgpt.png`, tag `step-NN-done`.

## What was hard and how I got past it
- Nothing technical failed; the hard part is sequencing: 22 steps in 10 days with account sign-ups (GitHub/Cloudflare/Neon) that need browser flows this agent cannot run. Mitigation: build everything locally first, hand the parent exact signup steps.

## What I will learn next on my own
- The `createMcpHandler` + MCP SDK v2 surface (step 01), and the exact `agents` package peer-dependency versions before installing.
