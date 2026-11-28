// Ρυθμίσεις του έργου Android μετά το «npx cap add android»:
// δικαιώματα GPS, εικονίδιο, οθόνη έναρξης, σταθερή υπογραφή, αριθμός έκδοσης.
import fs from "fs";
import path from "path";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const APP = path.join(ROOT, "android/app");
const RES = path.join(APP, "src/main/res");
const BG = "#020617";

const edit = (file, fn) => { const p = path.join(ROOT, file); fs.writeFileSync(p, fn(fs.readFileSync(p, "utf8"))); };

// 1) Δικαιώματα τοποθεσίας (για το «Live Θέση & AI 2km»)
edit("android/app/src/main/AndroidManifest.xml", xml => {
  for (const perm of ["ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION"]) {
    if (!xml.includes(perm)) xml = xml.replace("</manifest>", `    <uses-permission android:name="android.permission.${perm}" />\n</manifest>`);
  }
  return xml;
});

// 2) targetSdk 34: η εφαρμογή δεν «χώνεται» κάτω από τη γραμμή κατάστασης στο Android 15
edit("android/variables.gradle", g => g.replace(/targetSdkVersion\s*=\s*\d+/, "targetSdkVersion = 34"));

// 3) Αριθμός έκδοσης = αριθμός build (κάθε νέο APK αναβαθμίζει το προηγούμενο)
const run = Number(process.env.GITHUB_RUN_NUMBER || 1);
// Η έκδοση διαβάζεται από το APP_VERSION του src/index.html (π.χ. "v1.0")
const ver = (fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8").match(/const APP_VERSION = "v?([\d.]+)"/) || [, "1.0"])[1];
if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, `APP_VERSION=v${ver}\n`);
edit("android/app/build.gradle", g => {
  g = g.replace(/versionCode\s+\d+/, `versionCode ${run}`).replace(/versionName\s+"[^"]*"/, `versionName "${ver}"`);
  // Σταθερό κλειδί υπογραφής: οι ενημερώσεις εγκαθίστανται πάνω στην παλιά χωρίς να χαθούν τα δεδομένα
  if (!g.includes("SKOULAS_SIGNING")) g += `
// SKOULAS_SIGNING
android {
    signingConfigs {
        debug {
            storeFile file("../../keystore/skoulas.keystore")
            storePassword "android"
            keyAlias "androiddebugkey"
            keyPassword "android"
        }
    }
}
`;
  return g;
});
const b64 = fs.readFileSync(path.join(ROOT, "keystore/skoulas.keystore.b64"), "utf8").replace(/\s+/g, "");
fs.writeFileSync(path.join(ROOT, "keystore/skoulas.keystore"), Buffer.from(b64, "base64"));

// 4) Εικονίδιο εφαρμογής (από assets/icon.svg)
const svg = fs.readFileSync(path.join(ROOT, "assets/icon.svg"));
const fgSvg = fs.readFileSync(path.join(ROOT, "assets/icon-foreground.svg"));
const sizes = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [d, k] of Object.entries(sizes)) {
  const dir = path.join(RES, `mipmap-${d}`);
  fs.mkdirSync(dir, { recursive: true });
  const s = Math.round(48 * k), f = Math.round(108 * k);
  await sharp(svg).resize(s, s).png().toFile(path.join(dir, "ic_launcher.png"));
  await sharp(svg).resize(s, s).composite([{ input: Buffer.from(`<svg width="${s}" height="${s}"><circle cx="${s / 2}" cy="${s / 2}" r="${s / 2}"/></svg>`), blend: "dest-in" }]).png().toFile(path.join(dir, "ic_launcher_round.png"));
  await sharp(fgSvg).resize(f, f).png().toFile(path.join(dir, "ic_launcher_foreground.png"));
}
fs.mkdirSync(path.join(RES, "mipmap-anydpi-v26"), { recursive: true });
const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
fs.writeFileSync(path.join(RES, "mipmap-anydpi-v26/ic_launcher.xml"), adaptive);
fs.writeFileSync(path.join(RES, "mipmap-anydpi-v26/ic_launcher_round.xml"), adaptive);
fs.mkdirSync(path.join(RES, "values"), { recursive: true });
fs.writeFileSync(path.join(RES, "values/ic_launcher_background.xml"),
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0B1736</color>\n</resources>\n`);

// 5) Οθόνη έναρξης: σκούρο φόντο με το εικονίδιο (αντί για το προεπιλεγμένο λευκό)
const splash = async (w, h, out) => {
  const icon = await sharp(svg).resize(Math.round(Math.min(w, h) * 0.28)).png().toBuffer();
  const png = await sharp({ create: { width: w, height: h, channels: 4, background: BG } }).composite([{ input: icon, gravity: "center" }]).png().toBuffer();
  fs.writeFileSync(out, png);
};
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
const splashes = walk(RES).filter(f => path.basename(f) === "splash.png");
for (const f of splashes) await (f.includes("land") ? splash(1920, 1080, f) : splash(1080, 1920, f));

console.log(`✅ Android ρυθμίστηκε (έκδοση v${ver}, build ${run}, ${splashes.length} οθόνες έναρξης)`);
