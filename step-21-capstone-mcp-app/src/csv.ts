// Step 12 — CSV parsing for bulk_import_orders (src/csv.ts).
//
// The CSV travels as text inside the tool call, through the model's
// context, so it must stay small (MAX_CSV_CHARS / MAX_CSV_ROWS below).
// One order per row: customer_name, product_name, quantity.
//
// A naive comma split would break on a name like "Smith, Jones & Co",
// so this is a small real parser: double-quoted fields, "" escapes,
// \r\n line endings, blank lines ignored. It is a pure function with
// unit tests in test/imports.test.ts — no database, no Worker.

export const CSV_HEADER = ["customer_name", "product_name", "quantity"];
export const MAX_CSV_CHARS = 100_000;
export const MAX_CSV_ROWS = 500;
export const IMPORT_BATCH_SIZE = 50;

export interface CsvRow {
  /** 1-based data-row number (header is not counted). */
  rowNumber: number;
  customerName: string;
  productName: string;
  quantity: number;
}

export interface CsvParseResult {
  rows: CsvRow[];
  /** Rows that failed shape validation, with reasons — the tool records
   * these as failed rows immediately and imports the valid rows. */
  failed: { rowNumber: number; reason: string }[];
}

/** Parse one CSV line into fields, honouring double quotes. */
function parseLine(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(field);
      field = "";
    } else {
      field += ch;
    }
  }
  fields.push(field);
  return fields.map((f) => f.trim());
}

function isIntegerText(text: string): boolean {
  return /^-?\d+$/.test(text);
}

/**
 * Parse and shape-validate CSV text. Throws (with a clear message) when
 * the whole import must be refused — text too long, too many rows, or
 * a wrong header. Shape-invalid rows do NOT throw: they come back in
 * `failed` so the tool can record them and import the valid rows.
 */
export function parseImportCsv(csv: string): CsvParseResult {
  if (csv.length > MAX_CSV_CHARS) {
    throw new Error(
      `CSV text is too long (${csv.length} characters, max ${MAX_CSV_CHARS}) — split the import into smaller files.`,
    );
  }
  const lines = csv.split(/\r\n|\n|\r/).filter((line) => line.trim() !== "");
  if (lines.length === 0) {
    throw new Error("The CSV is empty — send a header row and at least one order row.");
  }
  const header = parseLine(lines[0]).map((h) => h.toLowerCase());
  if (
    header.length !== CSV_HEADER.length ||
    !CSV_HEADER.every((name, i) => header[i] === name)
  ) {
    throw new Error(
      `Wrong CSV header — expected exactly "customer_name,product_name,quantity", got "${lines[0].trim()}".`,
    );
  }
  const dataLines = lines.slice(1);
  if (dataLines.length === 0) {
    throw new Error(
      "The CSV has a header but no order rows — send at least one order row.",
    );
  }
  if (dataLines.length > MAX_CSV_ROWS) {
    throw new Error(
      `Too many rows (${dataLines.length}, max ${MAX_CSV_ROWS} per import) — split the import into smaller files.`,
    );
  }
  const rows: CsvRow[] = [];
  const failed: { rowNumber: number; reason: string }[] = [];
  dataLines.forEach((line, index) => {
    const rowNumber = index + 1;
    const fields = parseLine(line);
    if (fields.length !== CSV_HEADER.length) {
      failed.push({
        rowNumber,
        reason: `Row has ${fields.length} columns, expected 3 (customer_name, product_name, quantity).`,
      });
      return;
    }
    const [customerName, productName, quantityText] = fields;
    if (!customerName) {
      failed.push({ rowNumber, reason: "customer_name is empty." });
      return;
    }
    if (!productName) {
      failed.push({ rowNumber, reason: "product_name is empty." });
      return;
    }
    if (!isIntegerText(quantityText)) {
      failed.push({
        rowNumber,
        reason: `quantity "${quantityText}" is not a whole number.`,
      });
      return;
    }
    const quantity = Number(quantityText);
    if (quantity < 1 || quantity > 1000) {
      failed.push({
        rowNumber,
        reason: `quantity ${quantity} is out of range (1-1000).`,
      });
      return;
    }
    rows.push({ rowNumber, customerName, productName, quantity });
  });
  return { rows, failed };
}

/** Split valid rows into batches of IMPORT_BATCH_SIZE for the queue. */
export function splitIntoBatches<T>(rows: T[]): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < rows.length; i += IMPORT_BATCH_SIZE) {
    batches.push(rows.slice(i, i + IMPORT_BATCH_SIZE));
  }
  return batches;
}

// ---- Step 21 (M3) — supplier price-list CSV ---------------------------
//
// Same transport and size limits as the orders CSV above. One product
// per row: sku, name, category, supplier_name, unit_cost, sale_price,
// reorder_point. Imported by SKU: a row whose SKU already exists
// updates that product's price and reorder point; a new SKU creates
// the product. A supplier name that matches no existing supplier is
// created (with no contact details — the manager fills those in later).

export const PRICE_LIST_HEADER = [
  "sku",
  "name",
  "category",
  "supplier_name",
  "unit_cost",
  "sale_price",
  "reorder_point",
];

export interface PriceListRow {
  /** 1-based data-row number (header is not counted). */
  rowNumber: number;
  sku: string;
  name: string;
  category: string | null;
  supplierName: string | null;
  unitCost: number | null;
  salePrice: number | null;
  /** Null when the CSV cell was empty — the upsert leaves the existing
   * reorder point alone instead of resetting it to 0. */
  reorderPoint: number | null;
}

export interface PriceListParseResult {
  rows: PriceListRow[];
  /** Rows that failed shape validation, with reasons. */
  failed: { rowNumber: number; reason: string }[];
}

function isMoneyText(text: string): boolean {
  return /^\d+(\.\d+)?$/.test(text);
}

/**
 * Parse and shape-validate a price-list CSV. Throws when the whole
 * import must be refused (too long, too many rows, wrong header, or
 * no data rows). Shape-invalid rows come back in `failed` so the tool
 * can record them and import the valid rows.
 */
export function parsePriceListCsv(csv: string): PriceListParseResult {
  if (csv.length > MAX_CSV_CHARS) {
    throw new Error(
      `CSV text is too long (${csv.length} characters, max ${MAX_CSV_CHARS}) — split the import into smaller files.`,
    );
  }
  const lines = csv.split(/\r\n|\n|\r/).filter((line) => line.trim() !== "");
  if (lines.length === 0) {
    throw new Error(
      "The CSV is empty — send a header row and at least one product row.",
    );
  }
  const header = parseLine(lines[0]).map((h) => h.toLowerCase());
  if (
    header.length !== PRICE_LIST_HEADER.length ||
    !PRICE_LIST_HEADER.every((name, i) => header[i] === name)
  ) {
    throw new Error(
      `Wrong CSV header — expected exactly "sku,name,category,supplier_name,unit_cost,sale_price,reorder_point", got "${lines[0].trim()}".`,
    );
  }
  const dataLines = lines.slice(1);
  if (dataLines.length === 0) {
    throw new Error(
      "The CSV has a header but no product rows — send at least one product row.",
    );
  }
  if (dataLines.length > MAX_CSV_ROWS) {
    throw new Error(
      `Too many rows (${dataLines.length}, max ${MAX_CSV_ROWS} per import) — split the import into smaller files.`,
    );
  }
  const rows: PriceListRow[] = [];
  const failed: { rowNumber: number; reason: string }[] = [];
  dataLines.forEach((line, index) => {
    const rowNumber = index + 1;
    const fields = parseLine(line);
    if (fields.length !== PRICE_LIST_HEADER.length) {
      failed.push({
        rowNumber,
        reason: `Row has ${fields.length} columns, expected 7 (sku, name, category, supplier_name, unit_cost, sale_price, reorder_point).`,
      });
      return;
    }
    const [sku, name, category, supplierName, unitCostText, salePriceText, reorderText] =
      fields;
    if (!sku) {
      failed.push({ rowNumber, reason: "sku is empty." });
      return;
    }
    if (!name) {
      failed.push({ rowNumber, reason: "name is empty." });
      return;
    }
    let unitCost: number | null = null;
    if (unitCostText !== "") {
      if (!isMoneyText(unitCostText)) {
        failed.push({
          rowNumber,
          reason: `unit_cost "${unitCostText}" is not a non-negative number.`,
        });
        return;
      }
      unitCost = Number(unitCostText);
    }
    let salePrice: number | null = null;
    if (salePriceText !== "") {
      if (!isMoneyText(salePriceText)) {
        failed.push({
          rowNumber,
          reason: `sale_price "${salePriceText}" is not a non-negative number.`,
        });
        return;
      }
      salePrice = Number(salePriceText);
    }
    let reorderPoint: number | null = null;
    if (reorderText !== "") {
      if (!isIntegerText(reorderText) || Number(reorderText) < 0) {
        failed.push({
          rowNumber,
          reason: `reorder_point "${reorderText}" is not a non-negative whole number.`,
        });
        return;
      }
      reorderPoint = Number(reorderText);
    }
    rows.push({
      rowNumber,
      sku,
      name,
      category: category === "" ? null : category,
      supplierName: supplierName === "" ? null : supplierName,
      unitCost,
      salePrice,
      reorderPoint,
    });
  });
  return { rows, failed };
}
