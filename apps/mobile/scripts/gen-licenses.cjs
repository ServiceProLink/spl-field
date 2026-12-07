// Builds src/legal/licenses.json: every production dependency of the phone app (direct and nested) with its version and license.
// Run: node scripts/gen-licenses.cjs   (re-run whenever dependencies change)
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
const seen = new Map();
function readPkg(name, from) {
  try {
    const file = require.resolve(`${name}/package.json`, { paths: [from] });
    return { file, pkg: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {
    // Some packages hide package.json behind "exports": walk up node_modules by hand.
    let dir = from;
    for (;;) {
      const candidate = path.join(dir, "node_modules", name, "package.json");
      if (fs.existsSync(candidate)) return { file: candidate, pkg: JSON.parse(fs.readFileSync(candidate, "utf8")) };
      const up = path.dirname(dir);
      if (up === dir) return null;
      dir = up;
    }
  }
}
function licenseOf(pkg) {
  const l = pkg.license ?? pkg.licenses;
  if (!l) return "See package";
  if (typeof l === "string") return l;
  if (Array.isArray(l)) return l.map((x) => x.type || x).join(" OR ");
  return l.type || "See package";
}
function repoOf(pkg) {
  const r = pkg.repository;
  const url = typeof r === "string" ? r : r?.url;
  return url ? url.replace(/^git\+/, "").replace(/\.git$/, "").replace(/^git:\/\//, "https://").replace(/^ssh:\/\/git@/, "https://") : pkg.homepage || null;
}
function walk(name, from) {
  const found = readPkg(name, from);
  if (!found) return;
  const key = `${found.pkg.name}@${found.pkg.version}`;
  if (seen.has(key)) return;
  seen.set(key, { name: found.pkg.name, version: found.pkg.version, license: licenseOf(found.pkg), url: repoOf(found.pkg) });
  for (const dep of Object.keys(found.pkg.dependencies ?? {})) walk(dep, path.dirname(found.file));
}
const app = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
for (const dep of Object.keys(app.dependencies ?? {})) if (dep !== "@serviceprolink/shared") walk(dep, root);
const list = [...seen.values()].filter((item) => !item.name.startsWith("@serviceprolink/")).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
fs.writeFileSync(path.join(root, "src/legal/licenses.json"), JSON.stringify(list, null, 1) + "\n");
const counts = {};
for (const item of list) counts[item.license] = (counts[item.license] ?? 0) + 1;
console.log(list.length, "packages", JSON.stringify(counts));
