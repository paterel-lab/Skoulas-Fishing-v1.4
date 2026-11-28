// Skoulas RC9 (Android): κουμπί «Πίσω» και αποθήκευση αρχείων (Backup / CSV) μέσω κοινοποίησης.
// Συσκευάζεται με esbuild (scripts/build.mjs) μαζί με τα Capacitor plugins.
import { App } from '@capacitor/app';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';

const native = Capacitor.isNativePlatform();

// 1) Λήψεις: ο browser του κινητού (WebView) δεν «κατεβάζει» αρχεία από <a download>.
//    Τα γράφουμε στην προσωρινή μνήμη της εφαρμογής και ανοίγουμε την κοινοποίηση (Drive, Αρχεία, email…).
async function shareBlobLink(a) {
  const name = (a.getAttribute('download') || 'skoulas-export').replace(/[\\/:*?"<>|]+/g, '_');
  const buf = await fetch(a.href).then(r => r.arrayBuffer());
  let bin = ''; const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  const res = await Filesystem.writeFile({ path: name, data: btoa(bin), directory: Directory.Cache });
  await Share.share({ title: name, files: [res.uri], dialogTitle: 'Αποθήκευση ' + name });
}
if (native) {
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.hasAttribute('download') && /^(blob|data):/.test(this.href)) {
      shareBlobLink(this).catch(e => { if (!/cancel/i.test(String(e && e.message))) alert('Αποτυχία αποθήκευσης αρχείου: ' + (e && e.message || e)); });
      return;
    }
    return origClick.call(this);
  };
}

// 2) Κουμπί «Πίσω»: κλείνει ανοιχτό παράθυρο → επιστρέφει στην αρχική → βγαίνει από την εφαρμογή
function openModal() {
  return [...document.querySelectorAll('.fixed.inset-0')].find(el => !el.classList.contains('hidden') && el.offsetParent !== null && getComputedStyle(el).display !== 'none');
}
if (native) {
  App.addListener('backButton', () => {
    const m = openModal();
    if (m) {
      const close = [...m.querySelectorAll('button')].find(b => /^(✕|×|x|Κλείσιμο|Άκυρο|Ακύρωση)$/i.test(b.textContent.trim()) || /close|κλείσ/i.test(b.getAttribute('aria-label') || b.title || ''));
      if (close) close.click(); else m.classList.add('hidden');
      return;
    }
    const det = [...document.querySelectorAll('details[open]')].find(d => d.id === 'td-more');
    if (det) { det.open = false; return; }
    const page = document.documentElement.dataset.oceanPage;
    const current = document.querySelector('[data-dock][aria-current="true"]')?.dataset.dock || page;
    if (current && current !== 'home' && typeof window.marineNavigate === 'function') { window.marineNavigate('home'); return; }
    App.exitApp();
  });
}
