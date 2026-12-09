// The camera's text reader (components/camera-scan.tsx) runs Tesseract on the
// phone. Its engine and English model are served from this site, never a CDN:
// the page's policy allows nothing else, and the picture never leaves the
// phone anyway. Copied from node_modules on every install, so the ~15 MB of
// binaries stay out of git (public/ocr is ignored).
import { mkdirSync, copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const pkg = (name) => dirname(require.resolve(`${name}/package.json`));
const out = join(process.cwd(), "public", "ocr");
mkdirSync(out, { recursive: true });

const files = [
  [join(pkg("tesseract.js"), "dist", "worker.min.js"), "worker.min.js"],
  ...["lstm", "simd-lstm", "relaxedsimd-lstm"].map((v) => [join(pkg("tesseract.js-core"), `tesseract-core-${v}.wasm.js`), `tesseract-core-${v}.wasm.js`]),
  [join(pkg("@tesseract.js-data/eng"), "4.0.0_best_int", "eng.traineddata.gz"), "eng.traineddata.gz"],
];
for (const [from, name] of files) copyFileSync(from, join(out, name));
console.log(`copy-ocr: ${files.length} files to public/ocr`);
