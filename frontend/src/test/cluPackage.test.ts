// @vitest-environment node
import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

it("pins the registry artifact and imports its explicit CSS only at the entry boundary", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const manifest = JSON.parse(readFileSync(join(root, "frontend/package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const clu = "@shaobangzhu/clu-ui";
  const lockedDependency = lock.packages.frontend?.dependencies?.[clu];
  const lockedClu = lock.packages[`node_modules/${clu}`];
  const candidateSri = process.env.QEP_CLU_CANDIDATE_SRI;

  if (candidateSri === undefined) {
    const publishedVersion = "0.1.0-rc.2";
    expect(manifest.dependencies[clu], "frontend/package.json CLU dependency").toBe(publishedVersion);
    expect(lockedDependency, "frontend lockfile CLU dependency").toBe(publishedVersion);
    expect(lockedClu).toMatchObject({
      version: publishedVersion,
      resolved: "https://registry.npmjs.org/@shaobangzhu/clu-ui/-/clu-ui-0.1.0-rc.2.tgz",
      integrity: "sha512-hUiMBqXdzu6OUtRZoLN8PqV3ekp2yAz3y5QCtgo4KzYmKYJSWCI+cjuZf0ciyhzcWEpF2I3uhvq+VtigDX7doA=="
    });
  } else {
    // A 64-byte digest ends with two data bits and four zero padding bits in base64.
    expect(candidateSri, "QEP_CLU_CANDIDATE_SRI must be a canonical SHA-512 SRI")
      .toMatch(/^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/);

    const archive = "qep-clu-candidate.tgz";
    const dependency = `file:../${archive}`;
    expect(manifest.dependencies[clu], "frontend/package.json CLU dependency").toBe(dependency);
    expect(lockedDependency, "frontend lockfile CLU dependency").toBe(dependency);
    expect(lockedClu, "locked CLU candidate source and integrity").toMatchObject({
      resolved: `file:${archive}`,
      integrity: candidateSri
    });

    const digest = createHash("sha512").update(readFileSync(join(root, archive))).digest("base64");
    expect(`sha512-${digest}`, "CLU candidate archive integrity").toBe(candidateSri);
  }

  const imports: string[] = [];
  function inspect(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) inspect(path);
      else if (/\.(?:tsx?|css)$/.test(entry.name) && !entry.name.includes(".test.")) {
        const matches = readFileSync(path, "utf8").match(/(?:import\s*["']|@import\s*["'])@shaobangzhu\/clu-ui\/styles\.css["']/g) ?? [];
        imports.push(...matches.map(() => path));
      }
    }
  }
  inspect(join(root, "frontend/src"));
  expect(imports).toEqual([join(root, "frontend/src/main.tsx")]);
  const require = createRequire(import.meta.url);
  expect(require.resolve("@shaobangzhu/clu-ui/styles.css")).toMatch(/dist\/styles\.css$/);
});
