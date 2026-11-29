// See register.mjs. Resolves relative imports the way the bundler does (`<spec>.ts`,
// `<spec>/index.ts`) and tags .ts files as TypeScript modules (Node strips erasable types natively).
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const isFile = (u) => {
  try {
    const p = fileURLToPath(u);
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
};

export async function resolve(specifier, context, next) {
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL) {
    const base = new URL(specifier, context.parentURL);
    let url = isFile(base.href) ? base.href : null;
    if (!url) for (const cand of [`${base.href}.ts`, `${base.href}/index.ts`, `${base.href}.mjs`]) if (isFile(cand)) url = cand;
    if (url) return url.endsWith(".ts") ? { url, format: "module-typescript", shortCircuit: true } : next(url, context);
  }
  const r = await next(specifier, context);
  return r.url.endsWith(".ts") ? { ...r, format: "module-typescript" } : r;
}
