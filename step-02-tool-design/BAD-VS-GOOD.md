# Bad design vs good design — one tool, two ways

The bad version lives in `src/bad-design.ts` (never imported). The good version
is `create_note` in `src/index.ts`. Same job — save a note — very different
odds of the model calling it correctly.

## The bad version: `do_stuff`

```ts
// name: "do_stuff" — no description, no output schema, no annotations
inputSchema: z.object({ data: z.any(), x: z.string().optional() })
handler: throws new Error("bad input") when data is missing
```

What goes wrong:

1. **The model can't find it.** Clients search tools by the words in the user's
   request. A user saying "save a note about Ali" never matches `do_stuff`,
   so the tool may never even be shown to the model.
2. **The model can't use it.** With no description, there is nothing to say
   when to call it, what `data` should hold, or what `x` is for. The model
   guesses — and guesses wrong, wasting tokens on failed calls.
3. **`z.any()` lets everything through.** A number, a list, an empty string all
   pass validation, so bad calls fail deep in the handler instead of early
   with a clear message.
4. **Errors are dead ends.** `throw new Error("bad input")` tells the model
   nothing it can act on. It cannot tell the user what to fix, so it either
   retries the same bad call or gives up.
5. **No annotations, no safety signal.** The host cannot tell whether this
   tool reads or writes, so it cannot ask for confirmation where it matters.

## The good version: `create_note`

- **Name uses the user's words:** `create_note` matches "create a note", "save
  a note", "note this down".
- **Description is a prompt:** it says when to use the tool and gives a
  realistic example ("called Ali at Karachi Foods, wants a price list on
  Friday"), so the model recognises the situation.
- **Tight schema:** `title` required, 1–100 chars; `body` required, 1–5000
  chars. Invalid input fails at validation with a message naming the field.
- **Structured output + short text:** the model gets the new note's id
  machine-readably (`structuredContent.note.id`) and a one-line summary for
  the user.
- **Errors the model can act on:** a missing note returns `isError: true`
  with "No note with id … Call list_notes to see the notes that do exist" —
  a next step, not a dead end.
- **Annotations:** reads are `readOnlyHint`, `delete_note` is
  `destructiveHint`, so the host can confirm destructive calls and skip
  confirmation for safe reads.

## The rule of thumb

A tool's name, description and schema are its user interface — the model
never reads your code. Write them for the model the way you would write a
button label for a person: the words they would use, the job it does, and
what happens if they get it wrong.
