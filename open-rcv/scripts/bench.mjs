// Times the full five-place count for a 300-ballot, 40-entry poll. Run: npm run bench
import { build } from "esbuild";
const out = await build({ entryPoints: ["src/tally.ts"], bundle: true, write: false, format: "esm" });
const { sequentialPlacements } = await import("data:text/javascript," + encodeURIComponent(out.outputFiles[0].text));
let s = 12345;
const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const ids = Array.from({ length: 40 }, (_, i) => i + 1);
const ballots = Array.from({ length: 300 }, () => { const p = [...ids]; return Array.from({ length: 5 }, () => p.splice(Math.floor(rnd() * p.length), 1)[0]); });
sequentialPlacements(ballots, ids, 5, 0);
const t0 = performance.now();
for (let i = 0; i < 50; i++) sequentialPlacements(ballots, ids, 5, i);
console.log(`300 ballots x 40 entries, 5 places: ${((performance.now() - t0) / 50).toFixed(2)} ms each`);
