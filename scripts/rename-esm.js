/* The package ships both CommonJS and ESM builds so it works with `require`
 * and `import` alike. TypeScript emits both as .js, so the ESM output is
 * renamed to .mjs and moved alongside, which is what package.json exports
 * point at. */
const fs = require("fs");
const path = require("path");
const src = path.join(__dirname, "..", "dist-esm");
const dest = path.join(__dirname, "..", "dist");
if (!fs.existsSync(src)) { console.error("dist-esm missing; run tsc first"); process.exit(1); }
for (const file of fs.readdirSync(src)) {
  if (!file.endsWith(".js")) continue;
  let code = fs.readFileSync(path.join(src, file), "utf8");
  // Rewrite relative imports so they point at the .mjs siblings.
  code = code.replace(/from "\.\/([\w-]+)\.js"/g, 'from "./$1.mjs"');
  fs.writeFileSync(path.join(dest, file.replace(/\.js$/, ".mjs")), code);
}
fs.rmSync(src, { recursive: true, force: true });
console.log("ESM build written to dist/*.mjs");
