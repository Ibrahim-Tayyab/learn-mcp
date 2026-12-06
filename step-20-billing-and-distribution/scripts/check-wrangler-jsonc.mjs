// Step 20: check wrangler.jsonc parses as JSONC and carries no
// step-19 resource IDs. String-aware comment stripper: // inside
// "..." (e.g. https://...) is not a comment. Run: node
// scripts/check-wrangler-jsonc.mjs [path]. The staging/prod TODO IDs
// are filled in during the live build, so no deploy is attempted.
import fs from 'node:fs';

const file = process.argv[2] ?? 'wrangler.jsonc';
const s = fs.readFileSync(file, 'utf8');
let out = '';
let i = 0;
let inStr = false;
let esc = false;
while (i < s.length) {
  const c = s[i];
  if (inStr) {
    out += c;
    if (esc) esc = false;
    else if (c === '\\') esc = true;
    else if (c === '"') inStr = false;
    i++;
    continue;
  }
  if (c === '"') {
    inStr = true;
    out += c;
    i++;
    continue;
  }
  if (c === '/' && s[i + 1] === '/') {
    while (i < s.length && s[i] !== '\n') i++;
    continue;
  }
  out += c;
  i++;
}
const parsed = JSON.parse(out);
for (const bad of ['step-19', 'f7ffdf19', '2ee0ed3d', '5e3c2e1a', '7d7473b5', '665ef4f7']) {
  if (out.includes(bad)) {
    console.error('step-19 resource ID still present:', bad);
    process.exit(1);
  }
}
console.log(
  'wrangler.jsonc parses, no step-19 IDs; envs:',
  Object.keys(parsed.env ?? {}).join(','),
);
