// Builds dist/ (the static site to host): link page, done page and one
// bundled script with GramJS. Run: npm install && npm run build
import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const nm = path.join(here, "node_modules");
const shim = (f) => path.join(here, "shims", f);
// GramJS's Node-only modules, replaced for the browser.
const alias = {
  crypto: path.join(nm, "telegram/crypto/crypto.js"),
  os: shim("os.js"), util: shim("util.js"), events: shim("events.js"),
  path: path.join(nm, "path-browserify/index.js"),
  fs: shim("empty.js"), net: shim("empty.js"), socks: shim("empty.js"), "node-localstorage": shim("empty.js"), constants: shim("empty.js"),
};
const dist = path.join(here, "dist");
fs.mkdirSync(dist, { recursive: true });
await esbuild.build({
  entryPoints: [path.join(here, "src/link.js")],
  bundle: true, platform: "browser", format: "iife", target: "es2020", minify: true,
  outfile: path.join(dist, "link.js"),
  inject: [shim("buffer-global.js")],
  define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
  plugins: [{ name: "node-shims", setup(b) { b.onResolve({ filter: new RegExp(`^(${Object.keys(alias).join("|")})$`) }, (a) => ({ path: alias[a.path] })); } }],
  legalComments: "linked", logLevel: "warning",
});
for (const f of ["index.html", "done.html", "done.js", "style.css"]) fs.copyFileSync(path.join(here, "src", f), path.join(dist, f));
if (!fs.existsSync(path.join(dist, "config.js"))) fs.copyFileSync(path.join(here, "src/config.example.js"), path.join(dist, "config.js"));
// watch.json is your setting too (the relay address): written once, then left alone.
if (!fs.existsSync(path.join(dist, "watch.json"))) fs.copyFileSync(path.join(here, "src/watch.json"), path.join(dist, "watch.json"));
console.log("built", fs.readdirSync(dist).map((f) => `${f} (${Math.round(fs.statSync(path.join(dist, f)).size / 1024)} KB)`).join(", "));
