// Builds public/data/words.json from the source lists below.
//   node scripts/build-words.mjs <dir containing the four files>
// Sources (download into one folder):
//   enable1.txt   - ENABLE word list, public domain
//                   https://raw.githubusercontent.com/dolph/dictionary/master/enable1.txt
//   en_50k.txt    - hermitdave/FrequencyWords 2018 English (OpenSubtitles), CC-BY-SA-4.0
//                   https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/en/en_50k.txt
//   google10k.txt - first20hours/google-10000-english, usa-no-swears
//                   https://raw.githubusercontent.com/first20hours/google-10000-english/master/google-10000-english-usa-no-swears.txt
//   first.txt     - dominictarr/random-name first names (to drop names from "known")
//                   https://raw.githubusercontent.com/dominictarr/random-name/master/first-names.txt
//
// Output tiers, per word length (4 and 5):
//   valid  - every word a player may step through
//   known  - familiar words; "par" is the shortest ladder using only these
//   common - everyday words used as auto-generated start/end words
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: node scripts/build-words.mjs <source dir>"); process.exit(1); }
const lines = (f) => readFileSync(join(dir, f), "utf8").split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean);
const ok = (w) => /^[a-z]{4,5}$/.test(w);

const enable = new Set(lines("enable1.txt"));
const rank = new Map(lines("en_50k.txt").map((l, i) => [l.split(" ")[0], i]));
const names = new Set(lines("first.txt"));
const BLOCK = new Set("exec info poly intl univ corp dept govt prev misc casa anti stat mort bach".split(" "));

const valid = new Set([...enable].filter(ok));
const isKnown = (w) => valid.has(w) && (rank.get(w) ?? Infinity) < 20000 && (!names.has(w) || rank.get(w) < 4000) && !BLOCK.has(w);
const known = new Set([...valid].filter(isKnown));
const inflected = (w) =>
  (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && enable.has(w.slice(0, -1))) ||
  (w.endsWith("es") && enable.has(w.slice(0, -2))) ||
  (w.endsWith("ed") && (enable.has(w.slice(0, -2)) || enable.has(w.slice(0, -1))));
// Words that are fine to step through but make poor start/end words (names, places, brands, contractions, sensitive).
const NOT_ENDPOINT = new Set(`alan brad carl cole earl gage jake john josh kent kirk marc mart matt mike nick rand rick troy
  burke colin harry henry jimmy jones lewis logan louis mason monte paris peter ralph roger smith texas china hong fuji lang
  euro ciao java cant dont wont isnt aint drug naked slave sperm oral colon hung nova blah`.split(/\s+/));
const common = new Set(lines("google10k.txt").filter((w) => ok(w) && known.has(w) && !inflected(w) && !names.has(w) && !NOT_ENDPOINT.has(w)));

const byLen = (set, n) => [...set].filter((w) => w.length === n).sort().join(" ");
const out = {};
for (const n of [4, 5]) out[n] = { valid: byLen(valid, n), known: byLen(known, n), common: byLen(common, n) };
writeFileSync(new URL("../public/data/words.json", import.meta.url), JSON.stringify(out));
for (const n of [4, 5]) console.log(n, Object.fromEntries(Object.entries(out[n]).map(([k, v]) => [k, v.split(" ").length])));

// Pre-computed start/end pairs for auto-generated days (Worker-only, keeps request CPU tiny).
const { buildLexicon, buildPairBank } = await import("../public/js/ladder.js");
const t = Date.now();
const bank = buildPairBank(buildLexicon(out));
writeFileSync(new URL("../src/pairs.json", import.meta.url), JSON.stringify(bank));
console.log("pair bank", Date.now() - t + "ms", Object.fromEntries(Object.entries(bank).map(([n, b]) => [n, Object.fromEntries(Object.entries(b).map(([d, a]) => [d, a.length]))])));
