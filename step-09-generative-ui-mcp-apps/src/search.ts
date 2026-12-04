// Step 08 — tenant-scoped search by meaning.
//
// One passage per rule: a document is a short list of numbered rules
// (discounts, returns, credit terms). The splitter produces one
// passage per rule — the passage's content is that rule's full text
// (self-contained, so it makes sense on its own as a search hit) and
// `line` is the rule's number (1-based). The citation is therefore
// (document_id, line): a person can open the document and find the
// rule by number. Headings and blank lines produce no passages.
// A rule may span several lines: a non-numbered, non-blank line
// continues the current rule. The splitter is shared by `npm run
// embed` and add_policy_document — one function, two callers — so a
// document loaded by the script and the same document added by an
// admin split identically.
//
// Every search runs inside forTenant (the tenant router), with the
// tenant from the verified token — never from tool input — and every
// query carries an org_id = $N filter as well as RLS (the Step 06
// belt-and-braces rule: the static query check in the tests covers
// these queries too, because RLS would hide a missing filter).
//
// Threshold: similarity is 1 - cosine_distance, so 1 is identical
// and 0 is unrelated. SEARCH_SIMILARITY_THRESHOLD is the lowest
// similarity the search accepts; below it the tool abstains. The
// value is tuned by the measured eval run (see evals/retrieval.json
// and NOTES.md) — it is a named constant here, never a magic number
// in the SQL and never a tool input (the caller must never be able
// to lower the threshold to force an answer).
//
// Measured Dec 5, 2026 (real bge-m3, 12-question eval set): answered
// questions score top-1 0.60–0.80, abstain questions score top-1
// 0.42–0.50. 0.55 is the midpoint of the observed gap. At the old
// 0.35 both abstain questions answered with a wrong rule instead of
// abstaining (10/12); at 0.55 the eval passes 12/12. Margins are
// 0.05 on each side of the gap — tuned on this 12-question set, not
// on a large corpus; re-measure if the policy set grows. Keep
// evals/retrieval.json "threshold" in sync with this value.

import type { TenantQuery } from "./neon";
import { EMBEDDING_DIMENSIONS } from "./embed";

/** Lowest accepted similarity (1 - cosine distance). Tuned by the measured eval run: 0.55 is the midpoint of the observed gap (answered top-1 0.60–0.80, abstain top-1 0.42–0.50, real bge-m3, Dec 5 2026). */
export const SEARCH_SIMILARITY_THRESHOLD = 0.55;

/** Largest document add_policy_document accepts (characters). */
export const MAX_DOCUMENT_CHARS = 20000;
/** Largest number of rules a document may contain. */
export const MAX_DOCUMENT_RULES = 100;

/** One passage: one numbered rule of a document. */
export interface Passage {
  line: number;
  content: string;
}

/**
 * Split a policy document into one passage per numbered rule.
 * A rule starts with a number followed by `.` or `)` (e.g. `1. ...`
 * or `2) ...`). Headings and blank lines are ignored; a non-numbered
 * line continues the rule above it. Returns passages in rule order,
 * with 1-based line numbers. Throws when the document has no rules.
 */
export function splitPolicyDocument(content: string): Passage[] {
  const passages: Passage[] = [];
  let current: string[] | null = null;
  const flush = () => {
    if (current) {
      const text = current.join(" ").replace(/\s+/g, " ").trim();
      if (text.length > 0) {
        passages.push({ line: passages.length + 1, content: text });
      }
      current = null;
    }
  };
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const numbered = line.match(/^(\d+)[.)]\s+(.*)$/);
    if (numbered) {
      flush();
      current = [numbered[2].trim()];
    } else if (/^#{1,6}\s/.test(line)) {
      // Heading: not a passage, does not continue a rule.
      continue;
    } else if (current) {
      current.push(line);
    }
    // Text before the first numbered rule is ignored: it is a heading
    // or preamble, not a rule.
  }
  flush();
  return passages;
}

/** Format a pgvector literal from a 1024-dim embedding: '[0.1,0.2,...]'. */
export function vectorLiteral(embedding: number[]): string {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Cannot store an embedding with ${embedding.length} dimensions, ` +
        `expected ${EMBEDDING_DIMENSIONS}.`,
    );
  }
  return `[${embedding.map((n) => String(n)).join(",")}]`;
}

// ---- Fixed SQL (every query carries an org_id = $N filter) ----------

export const SEARCH_POLICY_SQL =
  "SELECT document_id, line, content, " +
  "1 - (embedding <=> $2::vector) AS similarity " +
  "FROM policy_passages " +
  "WHERE org_id = $1 AND 1 - (embedding <=> $2::vector) >= $3 " +
  "ORDER BY embedding <=> $2::vector ASC LIMIT $4";

export const FIND_PRODUCTS_SQL =
  "SELECT product_id, name, description, " +
  "1 - (description_embedding <=> $2::vector) AS similarity " +
  "FROM products " +
  "WHERE org_id = $1 AND description_embedding IS NOT NULL " +
  "AND 1 - (description_embedding <=> $2::vector) >= $3 " +
  "ORDER BY description_embedding <=> $2::vector ASC LIMIT $4";

export const INSERT_DOCUMENT_SQL =
  "INSERT INTO policy_documents (org_id, document_id, title, version) " +
  "VALUES ($1, $2, $3, $4) " +
  "ON CONFLICT (org_id, document_id) DO UPDATE " +
  "SET title = EXCLUDED.title, version = EXCLUDED.version, " +
  "updated_at = now()";

export const DELETE_PASSAGES_SQL =
  "DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2";

export const INSERT_PASSAGE_SQL =
  "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) " +
  "VALUES ($1, $2, $3, $4, $5::vector)";

export const SELECT_DOCUMENT_VERSION_SQL =
  "SELECT version FROM policy_documents WHERE org_id = $1 AND document_id = $2";

/** One cited passage, as the tools return it. */
export interface CitedPassage {
  document_id: string;
  line: number;
  content: string;
  similarity: number;
}

/** One product match, as find_products returns it. */
export interface ProductMatch {
  product_id: string;
  name: string;
  description: string | null;
  similarity: number;
}

function toNumber(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : (value as number);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The three nearest passages for this company only, above the
 * threshold. Returns an empty list when nothing is close enough —
 * the caller turns that into abstained: true, never the closest
 * wrong passage.
 */
export async function searchPolicyPassages(
  tx: TenantQuery,
  orgId: string,
  embedding: number[],
  limit = 3,
): Promise<CitedPassage[]> {
  const rows = await tx(SEARCH_POLICY_SQL, [
    orgId,
    vectorLiteral(embedding),
    SEARCH_SIMILARITY_THRESHOLD,
    limit,
  ]);
  return rows.map((row) => ({
    document_id: String(row.document_id),
    line: toNumber(row.line),
    content: String(row.content),
    similarity: toNumber(row.similarity),
  }));
}

/** The nearest products by description meaning, above the threshold. */
export async function findProductsByMeaning(
  tx: TenantQuery,
  orgId: string,
  embedding: number[],
  limit = 5,
): Promise<ProductMatch[]> {
  const rows = await tx(FIND_PRODUCTS_SQL, [
    orgId,
    vectorLiteral(embedding),
    SEARCH_SIMILARITY_THRESHOLD,
    limit,
  ]);
  return rows.map((row) => ({
    product_id: String(row.product_id),
    name: String(row.name),
    description: row.description == null ? null : String(row.description),
    similarity: toNumber(row.similarity),
  }));
}

/**
 * Replace one document for one company, in the caller's transaction:
 * delete the previous version's passages, upsert the document row
 * with version = old + 1 (or 1), insert the new passages. All or
 * nothing — a half-replaced document is impossible. The caller embeds
 * first, so a failed embed leaves the old document untouched.
 */
export async function replacePolicyDocument(
  tx: TenantQuery,
  orgId: string,
  documentId: string,
  title: string,
  passages: { line: number; content: string; embedding: number[] }[],
): Promise<{ version: number; passageCount: number }> {
  const existing = await tx(SELECT_DOCUMENT_VERSION_SQL, [orgId, documentId]);
  const version =
    existing.length > 0 ? toNumber(existing[0].version) + 1 : 1;
  await tx(DELETE_PASSAGES_SQL, [orgId, documentId]);
  await tx(INSERT_DOCUMENT_SQL, [orgId, documentId, title, version]);
  for (const passage of passages) {
    await tx(INSERT_PASSAGE_SQL, [
      orgId,
      documentId,
      passage.line,
      passage.content,
      vectorLiteral(passage.embedding),
    ]);
  }
  return { version, passageCount: passages.length };
}

// ---- Static query check registry (Step 06 pattern, extended) --------

/** Every search query, for the test that scans for a missing org_id filter.
 *  Returned raw (with $N placeholders, no org literal), exactly as the
 *  static check expects: SELECTs/DELETEs match /org_id\s*=\s*\$\d/,
 *  INSERTs contain "(org_id,". */
export function listSearchQueries(): {
  name: string;
  kind: "select" | "insert" | "delete";
  text: string;
}[] {
  return [
    { name: "search_sales_policy", kind: "select", text: SEARCH_POLICY_SQL },
    { name: "find_products", kind: "select", text: FIND_PRODUCTS_SQL },
    { name: "add_policy_document:select_version", kind: "select", text: SELECT_DOCUMENT_VERSION_SQL },
    { name: "add_policy_document:delete_passages", kind: "delete", text: DELETE_PASSAGES_SQL },
    { name: "add_policy_document:insert_document", kind: "insert", text: INSERT_DOCUMENT_SQL },
    { name: "add_policy_document:insert_passage", kind: "insert", text: INSERT_PASSAGE_SQL },
  ];
}
