// Step 21 — prompt evals (`npm run evals`).
//
// Runs the prompts in evals/inventory-prompts.json (created in M7 —
// the sales prompt sets evals/prompts.json and
// evals/dashboard-prompts.json are removed in the step-21 clean
// base) in up to three parts:
//
//   (a) Validation — ALWAYS runs, no keys, CI-safe. Parses src/index.ts
//       for the tool catalogue (tool name, input keys, readOnlyHint,
//       widget URI) and checks every prompt: the expected tool exists,
//       every argument key is a real input key, the widget matches the
//       tool's declared `_meta.ui.resourceUri`, and readOnly prompts
//       only name read-only tools. Exit 1 on any failure.
//
//   (b) Choice-only eval — needs ANTHROPIC_API_KEY, STAGING_URL and
//       MCP_ACCESS_TOKEN. Fetches the tool definitions from the staging
//       server's tools/list, sends each prompt to the Claude API with
//       those tools, and checks the model chose the expected tool with
//       the expected arguments (extra valid keys are allowed; a wrong
//       tool, a wrong value, or no tool choice fails the prompt).
//       Nothing runs on the server. Results go to evals/results.json.
//
//   (c) Read-only live run — needs STAGING_URL and MCP_ACCESS_TOKEN.
//       Calls the readOnly prompts against staging with tools/call and
//       passes when the call returns without isError. Write tools and
//       prompts needing a real row id are never called here.
//
// Without the keys, parts (b) and (c) print SKIP lines and the script
// exits 0 when part (a) passes — that is the $0 route (see NOTES.md):
// the evals are written and validated, the API parts wait for a key
// or for the manual pass in each client. Getting MCP_ACCESS_TOKEN:
// run the same OAuth sign-up → authorize → consent → token flow the
// step-16 live verify used (a test user against the staging server),
// and pass the access token in the environment. The token is never
// written to a file.
//
// Usage (from the step folder):
//   npm run evals                  # (a) only, unless keys are set
//   npm run evals -- --claude      # (a) + (b)
//   npm run evals -- --live        # (a) + (c)
//   ANTHROPIC_API_KEY=... STAGING_URL=https://learn-mcp-step-21.caruseibu.workers.dev MCP_ACCESS_TOKEN=... npm run evals -- --claude --live
// Env: CLAUDE_MODEL (default claude-sonnet-4-5).

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const stepDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const STAGING_URL =
  process.env.STAGING_URL ?? "https://learn-mcp-step-21.caruseibu.workers.dev";
const MCP_TOKEN = process.env.MCP_ACCESS_TOKEN;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const CLAUDE_MODEL = process.env.CLAUDE_MODEL ?? "claude-sonnet-4-5";
const wantClaude = process.argv.includes("--claude");
const wantLive = process.argv.includes("--live");

function fail(message) {
  console.error(`FAIL ${message}`);
  process.exitCode = 1;
}

// ---- parse the tool catalogue out of src/index.ts -----------------------
// A tool's input keys come from its named `<Name>Input = z.object({...})`
// schema — defined in src/index.ts for most tools, in src/catalog.ts
// for list_catalog. The widget comes from the `_meta: { ui:
// { resourceUri } }` in its registration. readOnlyHint comes from
// `annotations: { readOnlyHint: true }` in the same block.
// This is a source reader, not a second definition of the tools: if a
// prompt disagrees with the code, the prompt is wrong.
async function parseCatalogue(src, stepDir) {
  const schemas = new Map();
  // Schemas written as `BaseInput.extend({...})` (step 21: the two PO
  // action inputs extend PoIdInput): keys are the base's keys plus the
  // extend block's own keys. Resolved after the plain-object pass, so
  // the base may be defined in any file or later in the same file.
  const extensions = new Map();
  // Scan the keys of one `{...}` block starting at its opening brace:
  // top-level `key:` entries only (nested objects are deeper).
  function scanKeys(text, start) {
    let depth = 0;
    const keys = [];
    for (let j = start; j < text.length; j++) {
      const ch = text[j];
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) break;
      } else if (depth === 1) {
        const km = text.slice(j).match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:/);
        if (km) {
          keys.push(km[1]);
          j += km[0].length - 1;
        }
      }
    }
    return keys;
  }
  const { readdir, readFile } = await import("node:fs/promises");
  for (const file of await readdir(path.join(stepDir, "src"))) {
    if (!file.endsWith(".ts") || file.includes("generated")) continue;
    const text = await readFile(path.join(stepDir, "src", file), "utf8");
    for (const m of text.matchAll(/const (\w+Input) = z\s*\.object\(\{/g)) {
      const start = m.index + m[0].length - 1;
      schemas.set(m[1], scanKeys(text, start));
    }
    for (const m of text.matchAll(/const (\w+Input) = (\w+)\.extend\(\{/g)) {
      const start = m.index + m[0].length - 1;
      extensions.set(m[1], { base: m[2], ownKeys: scanKeys(text, start) });
    }
  }
  for (let guard = 0; guard < extensions.size + 1; guard++) {
    if (extensions.size === 0) break;
    for (const [name, { base, ownKeys }] of [...extensions]) {
      const baseKeys = schemas.get(base);
      if (!baseKeys) continue;
      schemas.set(name, [
        ...baseKeys,
        ...ownKeys.filter((k) => !baseKeys.includes(k)),
      ]);
      extensions.delete(name);
    }
  }
  if (extensions.size > 0) {
    throw new Error(
      `cannot resolve base schema for: ${[...extensions.keys()].join(", ")}`,
    );
  }
  const tools = new Map();
  const regRe =
    /(?:registerTool|registerAppTool)\(\s*(?:server,\s*)?"([a-z_0-9]+)"/g;
  let m;
  while ((m = regRe.exec(src))) {
    const name = m[1];
    // Confine the search to this registration's config object: everything
    // up to the handler (`async (args, ...) => {`). Without this bound,
    // the next tool's inputSchema/widget bleeds into this one.
    const after = src.slice(m.index);
    const handlerAt = after.search(/\n\s*async \(/);
    const config = handlerAt === -1 ? after : after.slice(0, handlerAt);
    const schemaRef = config.match(/inputSchema:\s*([A-Za-z_][A-Za-z0-9_]*)/);
    const inlineEmpty = /inputSchema:\s*z\.object\(\{\}\)/.test(config);
    const keys = inlineEmpty
      ? []
      : schemaRef
        ? (schemas.get(schemaRef[1]) ?? null)
        : null;
    if (keys === null) {
      throw new Error(`cannot resolve inputSchema for tool ${name}`);
    }
    const widget =
      config.match(/resourceUri:\s*"([^"]+)"/)?.[1] ?? null;
    const readOnly = /readOnlyHint:\s*true/.test(config);
    tools.set(name, { args: keys, widget, readOnly });
  }
  return tools;
}

// ---- part (a): validate the prompt file ---------------------------------
function validatePrompts(prompts, catalogue) {
  let pass = 0;
  const ids = new Set();
  for (const p of prompts) {
    const label = `prompt ${p.id} (${p.expectedTool})`;
    if (!p.id || ids.has(p.id)) {
      fail(`${label}: duplicate or missing id`);
      continue;
    }
    ids.add(p.id);
    const tool = catalogue.get(p.expectedTool);
    if (!tool) {
      fail(`${label}: unknown tool`);
      continue;
    }
    let ok = true;
    for (const key of Object.keys(p.arguments ?? {})) {
      if (!tool.args.includes(key)) {
        fail(`${label}: argument "${key}" is not an input of ${p.expectedTool}`);
        ok = false;
      }
    }
    if ((p.widget ?? null) !== tool.widget) {
      fail(
        `${label}: widget ${JSON.stringify(p.widget)} does not match ${p.expectedTool}'s declared widget ${JSON.stringify(tool.widget)}`,
      );
      ok = false;
    }
    if (p.readOnly && !tool.readOnly) {
      fail(`${label}: flagged readOnly but ${p.expectedTool} is not read-only`);
      ok = false;
    }
    if (ok) pass++;
  }
  console.log(`part (a) validation: ${pass}/${prompts.length} prompts valid`);
  return pass === prompts.length;
}

// ---- minimal MCP client (streamable HTTP, bearer token) -----------------
async function mcpCall(method, params) {
  const res = await fetch(`${STAGING_URL}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${MCP_TOKEN}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`MCP ${method} HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  // Streamable HTTP answers as SSE `data:` lines (or plain JSON).
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    const dataLines = text
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim());
    payload = JSON.parse(dataLines[dataLines.length - 1]);
  }
  if (payload.error) {
    throw new Error(`MCP ${method} error: ${JSON.stringify(payload.error)}`);
  }
  return payload.result;
}

// ---- part (b): choice-only eval through the Claude API ------------------
async function choiceEval(prompts) {
  const { tools } = await mcpCall("tools/list", {});
  console.log(`part (b) choice-only: ${tools.length} tools from staging tools/list`);
  const results = [];
  for (const p of prompts) {
    const body = {
      model: CLAUDE_MODEL,
      max_tokens: 1024,
      messages: [{ role: "user", content: p.prompt }],
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description ?? "",
        input_schema: t.inputSchema,
      })),
      tool_choice: { type: "auto" },
    };
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": ANTHROPIC_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`Claude API HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const data = await res.json();
    const use = (data.content ?? []).find((b) => b.type === "tool_use");
    if (!use) {
      results.push({ id: p.id, pass: false, reason: "model chose no tool" });
      console.log(`  ${p.id}: FAIL — model chose no tool`);
      continue;
    }
    const expected = p.arguments ?? {};
    let reason = null;
    if (use.name !== p.expectedTool) {
      reason = `chose ${use.name}, expected ${p.expectedTool}`;
    } else {
      for (const [k, v] of Object.entries(expected)) {
        if (JSON.stringify(use.input?.[k]) !== JSON.stringify(v)) {
          reason = `arg ${k}: model passed ${JSON.stringify(use.input?.[k])}, expected ${JSON.stringify(v)}`;
          break;
        }
      }
    }
    results.push({ id: p.id, pass: reason === null, reason, chose: use.name });
    console.log(`  ${p.id}: ${reason === null ? "PASS" : `FAIL — ${reason}`}`);
  }
  const passed = results.filter((r) => r.pass).length;
  console.log(`part (b) choice-only: ${passed}/${prompts.length} prompts`);
  await writeFile(
    path.join(stepDir, "evals", "results.json"),
    JSON.stringify({ model: CLAUDE_MODEL, at: new Date().toISOString(), results }, null, 2),
  );
  console.log("wrote evals/results.json");
  return passed === prompts.length;
}

// ---- part (c): read-only live run ---------------------------------------
async function liveRun(prompts) {
  const readOnly = prompts.filter((p) => p.readOnly);
  console.log(`part (c) live read-only run: ${readOnly.length} prompts`);
  let passed = 0;
  for (const p of readOnly) {
    const result = await mcpCall("tools/call", {
      name: p.expectedTool,
      arguments: p.arguments ?? {},
    });
    const isError = result?.isError === true;
    const content = (result?.content ?? [])
      .map((c) => c.text ?? "")
      .join(" ")
      .slice(0, 120);
    console.log(`  ${p.id}: ${isError ? `FAIL — ${content}` : "PASS"}`);
    if (!isError) passed++;
  }
  console.log(`part (c) live read-only run: ${passed}/${readOnly.length} prompts`);
  return passed === readOnly.length;
}

async function main() {
  const src = await readFile(path.join(stepDir, "src", "index.ts"), "utf8");
  const catalogue = await parseCatalogue(src, stepDir);
  console.log(`tool catalogue: ${catalogue.size} tools parsed from src/index.ts`);
  const promptFile = JSON.parse(
    await readFile(path.join(stepDir, "evals", "inventory-prompts.json"), "utf8"),
  );
  const prompts = promptFile.prompts;
  let ok = validatePrompts(prompts, catalogue);

  if (wantClaude) {
    if (!ANTHROPIC_KEY || !MCP_TOKEN) {
      console.log(
        "part (b) choice-only: SKIP — needs ANTHROPIC_API_KEY and MCP_ACCESS_TOKEN (see the header comment; $0 route)",
      );
    } else {
      ok = (await choiceEval(prompts)) && ok;
    }
  } else {
    console.log("part (b) choice-only: SKIP — pass --claude with ANTHROPIC_API_KEY set");
  }

  if (wantLive) {
    if (!MCP_TOKEN) {
      console.log(
        "part (c) live read-only run: SKIP — needs MCP_ACCESS_TOKEN (see the header comment; $0 route)",
      );
    } else {
      ok = (await liveRun(prompts)) && ok;
    }
  } else {
    console.log("part (c) live read-only run: SKIP — pass --live with MCP_ACCESS_TOKEN set");
  }

  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`evals failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
