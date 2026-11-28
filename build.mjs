// Φτιάχνει τον φάκελο www/ της εφαρμογής Android από το RC9.2:
//  - το HTML του RC9.2 ΑΜΕΤΑΒΛΗΤΟ (ως index.html), με 2 γραμμές στην αρχή που φορτώνουν
//    τον «server του κινητού» (mobile-api.js) και τα κουμπιά Android (mobile-native.js)
//  - τοπικά αρχεία (Leaflet, εικονίδια, φωτογραφίες ειδών), ακτογραμμή Κρήτης, αρχικά δεδομένα (seed.json)
import fs from "fs";
import path from "path";
import * as esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const WEB = path.join(ROOT, "web"), OUT = path.join(ROOT, "www");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

for (const f of ["mobile-api.js", "seed.json", "crete_coast_osm.json"]) fs.copyFileSync(path.join(WEB, f), path.join(OUT, f));
fs.cpSync(path.join(WEB, "assets"), path.join(OUT, "assets"), { recursive: true });

await esbuild.build({
  entryPoints: [path.join(WEB, "mobile-native.src.js")], bundle: true, format: "iife", target: "es2019", minify: true,
  outfile: path.join(OUT, "mobile-native.js")
});

let html = fs.readFileSync(path.join(WEB, "skoulas_fishing_v2_5_trends.html"), "utf8");
if (!/<head>/.test(html)) throw new Error("Δεν βρέθηκε <head> στο HTML του RC9");
html = html.replace("<head>", '<head>\n<script src="mobile-api.js"></script>\n<script src="mobile-native.js"></script>');
fs.writeFileSync(path.join(OUT, "index.html"), html);

for (const need of ["assets/leaflet.js", "assets/leaflet.css", "assets/lucide.js"]) {
  if (!fs.existsSync(path.join(OUT, need))) throw new Error("Λείπει το " + need);
}
console.log("✅ www/ έτοιμο:", fs.readdirSync(OUT).join(", "));
