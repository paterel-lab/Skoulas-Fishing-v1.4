// Μετατρέπει το src/index.html (που φορτώνει βιβλιοθήκες από το ίντερνετ)
// σε πλήρως τοπική εφαρμογή στον φάκελο www/ για το APK:
//  - React, Leaflet, γραμματοσειρά Inter: αντιγράφονται τοπικά
//  - Tailwind: παράγεται έτοιμο CSS (ίδια έκδοση 3.4.17 με το CDN)
//  - JSX: μεταγλωττίζεται από πριν (χωρίς Babel στο κινητό = γρηγορότερο άνοιγμα)
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import * as esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const NM = path.join(ROOT, "node_modules");
const OUT = path.join(ROOT, "www");
const VENDOR = path.join(OUT, "vendor");

const src = fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8");

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(VENDOR, "leaflet"), { recursive: true });
fs.mkdirSync(path.join(VENDOR, "inter/files"), { recursive: true });

const copy = (from, to) => { fs.cpSync(path.join(NM, from), path.join(VENDOR, to), { recursive: true }); };

// 1) Κώδικας εφαρμογής: JSX -> JavaScript
const m = src.match(/<script type="text\/babel">([\s\S]*?)<\/script>/);
if (!m) throw new Error("Δεν βρέθηκε το <script type=\"text/babel\"> στο src/index.html");
const compiled = esbuild.transformSync(m[1], { loader: "jsx", target: "es2019" });
fs.writeFileSync(path.join(OUT, "app.js"), compiled.code);

// 2) React 18 (ίδια έκδοση με το CDN)
copy("react/umd/react.production.min.js", "react.production.min.js");
copy("react-dom/umd/react-dom.production.min.js", "react-dom.production.min.js");

// 3) Leaflet
copy("leaflet/dist/leaflet.js", "leaflet/leaflet.js");
copy("leaflet/dist/leaflet.css", "leaflet/leaflet.css");
copy("leaflet/dist/images", "leaflet/images");

// 4) Γραμματοσειρά Inter (βάρη 400–800, με ελληνικά)
let fontCss = "";
for (const w of [400, 500, 600, 700, 800]) {
  const cssPath = path.join(NM, "@fontsource/inter", `${w}.css`);
  if (!fs.existsSync(cssPath)) { console.warn("⚠ Λείπει", cssPath); continue; }
  const css = fs.readFileSync(cssPath, "utf8");
  for (const [, rel] of css.matchAll(/url\(\.\/files\/([^)]+)\)/g)) {
    const f = path.join(NM, "@fontsource/inter/files", rel);
    if (fs.existsSync(f)) fs.copyFileSync(f, path.join(VENDOR, "inter/files", rel));
  }
  fontCss += css + "\n";
}
fs.writeFileSync(path.join(VENDOR, "inter/inter.css"), fontCss);

// 5) Tailwind CSS
execFileSync(process.execPath, [
  path.join(NM, "tailwindcss/lib/cli.js"),
  "-c", path.join(ROOT, "tailwind.config.js"),
  "-i", path.join(ROOT, "scripts/tw-input.css"),
  "-o", path.join(VENDOR, "tailwind.css"),
  "--minify"
], { stdio: "inherit", cwd: ROOT });

// 6) Native plugins (κουμπί Πίσω, αποθήκευση/κοινοποίηση backup)
await esbuild.build({
  stdin: {
    contents: "import { App } from '@capacitor/app'; import { Filesystem } from '@capacitor/filesystem'; import { Share } from '@capacitor/share'; window.CapPlugins = { App, Filesystem, Share };",
    resolveDir: ROOT
  },
  bundle: true, format: "iife", target: "es2019", minify: true,
  outfile: path.join(VENDOR, "cap-plugins.js")
});

// 7) index.html χωρίς εξαρτήσεις από το ίντερνετ
const localHead = [
  '<link rel="stylesheet" href="vendor/inter/inter.css" />',
  '<link rel="stylesheet" href="vendor/tailwind.css" />',
  '<link rel="stylesheet" href="vendor/leaflet/leaflet.css" />',
  '<script src="vendor/leaflet/leaflet.js"></script>',
  '<script src="vendor/react.production.min.js"></script>',
  '<script src="vendor/react-dom.production.min.js"></script>',
  '<script src="vendor/cap-plugins.js"></script>'
].map(l => "  " + l).join("\n");

let html = src
  .replace(/^\s*<link rel="manifest"[^>]*>\s*\n/m, "")
  .replace(/^\s*<link rel="preconnect"[^>]*>\s*\n/gm, "")
  .replace(/^\s*<link[^>]*fonts\.googleapis\.com\/css2[^>]*>\s*\n/m, "")
  .replace(/^\s*<link[^>]*unpkg\.com\/leaflet[^>]*>\s*\n/m, "")
  .replace(/^\s*<script src="https:\/\/[^"]+"[^>]*><\/script>\s*\n/gm, "")
  .replace(/<style>/, localHead + "\n  <style>")
  .replace(m[0], '<script src="app.js"></script>');

if (/https:\/\/(cdn\.tailwindcss|unpkg\.com|fonts\.googleapis)/.test(html)) {
  throw new Error("Έμειναν εξωτερικές βιβλιοθήκες στο www/index.html");
}
fs.writeFileSync(path.join(OUT, "index.html"), html);
console.log("✅ www/ έτοιμο:", fs.readdirSync(OUT).join(", "));
