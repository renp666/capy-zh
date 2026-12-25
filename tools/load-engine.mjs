// Load core/translator.js in Node without relying on CommonJS/ESM interop.
// The engine is a browser IIFE; in a vm context with a `module` object it
// assigns module.exports and does not auto-boot (no document).
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function engineSource() {
  return fs.readFileSync(path.join(ROOT, "core/translator.js"), "utf8");
}

export function loadEngine() {
  const module = { exports: {} };
  const ctx = vm.createContext({ module, exports: module.exports, console });
  vm.runInContext(engineSource(), ctx, { filename: "core/translator.js" });
  return module.exports;
}
