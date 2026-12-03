import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export function releaseVersion(tag) {
  assert.equal(typeof tag, "string", "Release tag is required");
  assert(tag === tag.trim() && tag.startsWith("v") && stableVersion.test(tag.slice(1)), "Release tag must be vMAJOR.MINOR.PATCH");
  return tag.slice(1);
}

export function verifyReleaseVersion(root, tag) {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const json = (path) => JSON.parse(read(path));
  const version = json("package.json").version;
  assert(typeof version === "string" && version === version.trim() && stableVersion.test(version), "Application version must be MAJOR.MINOR.PATCH");
  if (tag !== undefined) assert.equal(releaseVersion(tag), version, "Tag and application version differ");
  const entries = {
    "package.json": version,
    "web/package.json": json("web/package.json").version,
    "src-tauri/tauri.conf.json": json("src-tauri/tauri.conf.json").version,
  };
  for (const path of ["package-lock.json", "web/package-lock.json"]) {
    const lock = json(path);
    entries[path] = lock.version;
    entries[`${path} packages root`] = lock.packages?.[""]?.version;
  }
  const cargoPackage = read("src-tauri/Cargo.toml").split(/^\[package\]\s*$/m)[1]?.split(/^\[/m)[0];
  entries["src-tauri/Cargo.toml"] = /^version\s*=\s*"([^"]+)"\s*$/m.exec(cargoPackage || "")?.[1];
  const desktopPackages = read("Cargo.lock").split(/^\[\[package\]\]\s*$/m)
    .filter((block) => /^name\s*=\s*"phase-space-desktop"\s*$/m.test(block));
  assert.equal(desktopPackages.length, 1, "Cargo.lock must contain one desktop package");
  entries["Cargo.lock desktop"] = /^version\s*=\s*"([^"]+)"\s*$/m.exec(desktopPackages[0])?.[1];
  entries["README version badge"] = /phase-space v([0-9]+\.[0-9]+\.[0-9]+)/.exec(read("docs/media/phase-space-version-badge.svg"))?.[1];
  for (const [path, actual] of Object.entries(entries)) assert.equal(actual, version, `Version mismatch: ${path}`);
  const displayed = read("web/src/version.ts");
  assert(/import\s+pkg\s+from\s+["']\.\.\/package\.json["']/.test(displayed)
    && /PHASE_SPACE_VERSION\s*=\s*pkg\.version/.test(displayed), "Displayed version must derive from web/package.json");
  return { version, tag: tag || null, entries };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { root: { type: "string" }, tag: { type: "string" } } });
  const root = resolve(values.root || join(dirname(fileURLToPath(import.meta.url)), ".."));
  console.log(JSON.stringify(verifyReleaseVersion(root, values.tag), null, 2));
}
