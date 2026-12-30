import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const src = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const target = join(src, specifier.slice(2));
    const candidates = [target, `${target}.ts`, `${target}.tsx`, join(target, "index.ts")];
    for (const candidate of candidates) {
      try {
        return await nextResolve(pathToFileURL(candidate).href, context);
      } catch {
        // Try the next extension.
      }
    }
  }
  return nextResolve(specifier, context);
}
