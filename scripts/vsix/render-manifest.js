// render-manifest.js: fill scripts/vsix/extension.vsixmanifest from the extension's package.json (XML-escaped).
// Usage: node render-manifest.js <template> <package.json>   (writes the manifest to stdout)
const fs = require('fs');
const [tpl, pkgPath] = process.argv.slice(2);
if (!tpl || !pkgPath) { console.error('usage: render-manifest.js <template> <package.json>'); process.exit(2); }
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const vals = {
  NAME: pkg.name, VERSION: pkg.version, PUBLISHER: pkg.publisher, DISPLAYNAME: pkg.displayName || pkg.name,
  DESCRIPTION: pkg.description || '', CATEGORIES: (pkg.categories || []).join(','), ENGINE: (pkg.engines || {}).vscode || '',
  ICON: pkg.icon, TAGS: (pkg.keywords || []).join(','),
  REPOSITORY: (pkg.repository || {}).url, BUGS: (pkg.bugs || {}).url, HOMEPAGE: pkg.homepage,
};
if (!pkg.icon) { console.error('package.json has no "icon" (the Extensions list and Marketplace image)'); process.exit(1); }
for (const k of ['REPOSITORY', 'BUGS', 'HOMEPAGE']) if (!vals[k]) { console.error(`package.json has no ${k.toLowerCase()} address (the links on the Marketplace page)`); process.exit(1); }
let out = fs.readFileSync(tpl, 'utf8');
for (const k of Object.keys(vals)) out = out.split('@@' + k + '@@').join(esc(vals[k]));
if (/@@[A-Z]+@@/.test(out)) { console.error('unfilled placeholder in manifest'); process.exit(1); }
process.stdout.write(out);
