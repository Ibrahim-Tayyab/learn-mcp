// Shared widget runtime for the Step 10 widgets.
//
// Every widget follows the same shape:
//   1. Read the tool result (structuredContent when present, else the
//      text content parsed as JSON, else the text itself).
//   2. Render it. 3. Call tools back through the host when the user
//      acts (never a direct fetch — the sandbox blocks it).
//
// The ext-apps runtime is inlined into each widget's HTML at build
// time (scripts/build-widgets.mjs replaces /*__EXT_APPS_BUNDLE__*/
// with the app-with-deps bundle, rewritten to expose
// globalThis.ExtApps). The widget code never imports the bundle
// from a CDN: the iframe CSP blocks it and the widget renders
// blank with no error in the main console.
//
// Dev preview: opening a built widget HTML directly in a browser
// with ?payload=<url-encoded JSON> renders that payload without a
// host (no App connection, no callServerTool). Hosts never pass
// ?payload= — they pipe the tool result in via ontoolresult.

import type { App } from "@modelcontextprotocol/ext-apps";

/** The tool-result shape the widgets receive (MCP CallToolResult). */
export interface ToolResultLike {
  content?: { type?: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export type HostApp = App;

declare global {
  interface Window {
    ExtApps?: typeof import("@modelcontextprotocol/ext-apps");
  }
}

function extApps(): typeof import("@modelcontextprotocol/ext-apps") {
  const bundle = globalThis.window?.ExtApps ?? (globalThis as { ExtApps?: typeof import("@modelcontextprotocol/ext-apps") }).ExtApps;
  if (!bundle) {
    throw new Error(
      "The ext-apps runtime is missing from this widget bundle " +
        "(the /*__EXT_APPS_BUNDLE__*/ placeholder was not replaced at build time).",
    );
  }
  return bundle;
}

/** Apply the host theme: a .dark class on <html> + color-scheme. */
export function applyTheme(theme: string | undefined): void {
  const dark = theme === "dark";
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

/** Read a tool result's data: structuredContent first, then JSON text. */
export function resultData(result: ToolResultLike): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content?.[0]?.text;
  if (typeof text === "string" && text.trim().startsWith("{")) {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  return null;
}

/** The tool result's plain-text message (the text fallback). */
export function resultText(result: ToolResultLike): string {
  const text = result.content?.[0]?.text;
  return typeof text === "string" ? text : "";
}

export interface WidgetHandlers {
  onResult: (result: ToolResultLike) => void;
  onInput?: (args: Record<string, unknown>) => void;
}

export interface WidgetConnection {
  /** Null in ?payload= preview mode (render-only, no host). */
  app: App | null;
  preview: boolean;
}

/**
 * Connect a widget to its host, or render a ?payload= preview.
 * Handlers must be set before connect() so no notification is missed.
 */
export async function connectWidget(
  name: string,
  handlers: WidgetHandlers,
): Promise<WidgetConnection> {
  const params = new URLSearchParams(window.location.search);
  const previewPayload = params.get("payload");
  if (previewPayload !== null) {
    applyTheme(params.get("theme") ?? undefined);
    try {
      const parsed = JSON.parse(decodeURIComponent(previewPayload)) as Record<string, unknown>;
      handlers.onResult({ structuredContent: parsed });
    } catch {
      handlers.onResult({
        content: [{ type: "text", text: "Preview payload is not valid JSON." }],
        isError: true,
      });
    }
    return { app: null, preview: true };
  }
  const { App } = extApps();
  const app = new App({ name, version: "1.0.0" }, {}, { autoResize: true });
  app.ontoolresult = (result) => {
    handlers.onResult(result as ToolResultLike);
  };
  if (handlers.onInput) {
    const onInput = handlers.onInput;
    app.ontoolinput = (input) => {
      onInput((input as { arguments?: Record<string, unknown> }).arguments ?? {});
    };
  }
  app.onhostcontextchanged = (hostContext) => {
    applyTheme(hostContext?.theme);
  };
  await app.connect();
  applyTheme(app.getHostContext()?.theme);
  return { app, preview: false };
}

/** Call a server tool through the host and parse its result. */
export async function callTool(
  app: App,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResultLike> {
  const result = await app.callServerTool({ name, arguments: args });
  return result as unknown as ToolResultLike;
}
