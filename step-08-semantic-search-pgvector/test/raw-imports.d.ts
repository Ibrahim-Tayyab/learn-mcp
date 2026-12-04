// Type declaration for `?raw` imports of SQL files (Vitest inlines the
// file contents as a string at transform time). Used by the real-DB
// tests in sales.test.ts to reuse db/seed/copy-demo-to-my-company.sql.
declare module "*.sql?raw" {
  const content: string;
  export default content;
}
