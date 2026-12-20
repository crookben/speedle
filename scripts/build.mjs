// Copies public/ to dist/ and stamps every script, stylesheet and data URL with a
// content hash (e.g. /js/ladder.js?v=1a2b3c4d5e). Browsers — Safari especially — can
// hold on to old ES modules; a new URL per version guarantees a deploy is picked up.
// Wrangler runs this automatically before `wrangler dev` and `wrangler deploy`.
import { cpSync, rmSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = root + "public";
const out = root + "dist";

rmSync(out, { recursive: true, force: true });
cpSync(src, out, { recursive: true });

const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 10);
const memo = new Map();

// Hash of a file after its own imports are stamped (so a change in ladder.js also
// changes the URLs of everything that imports it).
function version(rel) {
  if (memo.has(rel)) return memo.get(rel);
  if (memo.has("@" + rel)) throw new Error(`import cycle at ${rel}`);
  memo.set("@" + rel, true);
  const path = `${out}/${rel}`;
  let s = readFileSync(path, "utf8");
  if (rel.endsWith(".js")) {
    s = s.replace(/(\bfrom\s*|\bimport\s*\(\s*)(["'])\.\/([\w.-]+\.js)\2/g,
      (_, pre, q, file) => `${pre}${q}./${file}?v=${version("js/" + file)}${q}`);
    s = stampAbsolute(s);
    writeFileSync(path, s);
  }
  const v = hash(s);
  memo.set(rel, v);
  return v;
}

// Absolute references used from HTML and JS: /js/*.js, /css/*.css, /data/*.json
function stampAbsolute(s) {
  return s.replace(/(["'])\/((?:js|css|data)\/[\w.-]+\.(?:js|css|json))\1/g,
    (_, q, rel) => `${q}/${rel}?v=${version(rel)}${q}`);
}

for (const f of readdirSync(out)) {
  if (!f.endsWith(".html")) continue;
  const p = `${out}/${f}`;
  writeFileSync(p, stampAbsolute(readFileSync(p, "utf8")));
}
console.log("built dist/ with versioned assets:", [...memo].filter(([k]) => !k.startsWith("@")).map(([k, v]) => `${k}@${v}`).join(", "));
