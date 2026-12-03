// DELIBERATELY BAD DESIGN — do not import this file. It exists only so
// BAD-VS-GOOD.md can point at a concrete bad example and explain why the
// tools in src/index.ts are designed the way they are.

import { z } from "zod";

// Bad: vague name, no description, loose schema (anything goes), no
// annotations, no structured output, throws an opaque error.
export const badToolDefinition = {
  name: "do_stuff",
  // description: missing — the model has to guess what this does.
  inputSchema: z.object({
    data: z.any(),
    x: z.string().optional(),
  }),
  // No output schema, no annotations, no error handling.
  handler: async ({ data }: { data: unknown }) => {
    if (!data) throw new Error("bad input");
    return { content: [{ type: "text", text: String(data) }] };
  },
};
