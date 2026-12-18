import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".git") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

describe("hosted entry", () => {
  it("starts from the first Fastify module, and that module listens", () => {
    const fastifyModules = sourceFiles(".")
      .filter((file) => /from ["']fastify["']/.test(readFileSync(file, "utf8")))
      .sort();
    expect(fastifyModules[0]?.replaceAll("\\", "/")).toBe("src/app.ts");
    const entry = readFileSync("src/app.ts", "utf8");
    expect(entry).toContain(".listen(");
    expect(entry).toContain('host: listenHost');
  });
});
