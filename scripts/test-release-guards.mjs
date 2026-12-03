import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { verifyReleaseVersion, releaseVersion } from "./verify-release-version.mjs";
import { collectAssets, verifyAssets } from "./release-assets.mjs";

const commit = "a".repeat(40), tag = "v1.2.3";
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "phase-release-guard-"));
  const put = (name, value) => { mkdirSync(join(root, name, ".."), { recursive: true }); writeFileSync(join(root, name), typeof value === "string" ? value : JSON.stringify(value)); };
  for (const file of ["package.json", "web/package.json", "src-tauri/tauri.conf.json"]) put(file, { version: "1.2.3" });
  for (const file of ["package-lock.json", "web/package-lock.json"]) put(file, { version: "1.2.3", packages: { "": { version: "1.2.3" } } });
  put("src-tauri/Cargo.toml", '[package]\nname = "phase-space-desktop"\nversion = "1.2.3"\n');
  put("Cargo.lock", '[[package]]\nname = "phase-space-desktop"\nversion = "1.2.3"\n');
  put("docs/media/phase-space-version-badge.svg", "phase-space v1.2.3 • beta");
  put("web/src/version.ts", 'import pkg from "../package.json";\nexport const PHASE_SPACE_VERSION = pkg.version;\n');
  return { root, put, close: () => rmSync(root, { recursive: true, force: true }) };
}
test("all release versions agree; tag, manifest, lock and display mismatches fail", () => {
  const f = fixture();
  try {
    assert.equal(verifyReleaseVersion(f.root, tag).version, "1.2.3");
    assert.throws(() => verifyReleaseVersion(f.root, "v1.2.4"));
    for (const bad of ["main", "v1.2.3;echo nope", "v01.2.3", "v1.2.3-beta", "v1.2.3\n"]) assert.throws(() => releaseVersion(bad));
    for (const file of ["web/package.json", "src-tauri/tauri.conf.json", "package-lock.json", "web/package-lock.json", "src-tauri/Cargo.toml", "Cargo.lock", "docs/media/phase-space-version-badge.svg"]) {
      const before = readFileSync(join(f.root, file), "utf8");
      f.put(file, before.replaceAll("1.2.3", "1.2.2"));
      assert.throws(() => verifyReleaseVersion(f.root, tag), file);
      f.put(file, before);
    }
    f.put("web/src/version.ts", 'export const PHASE_SPACE_VERSION = "1.2.3";');
    assert.throws(() => verifyReleaseVersion(f.root, tag));
  } finally { f.close(); }
});
test("macOS action paths resolve the archive created after artifactPaths output", () => {
  const root = mkdtempSync(join(tmpdir(), "phase-release-macos-"));
  try {
    const app = join(root, "phase-space.app"), dmg = join(root, "phase-space_1.2.3_aarch64.dmg");
    mkdirSync(app); writeFileSync(app + ".tar.gz", "bounded archive fixture"); writeFileSync(dmg, "bounded dmg fixture");
    const result = collectAssets({ platform: "macos", tag, commit, paths: [app, app + ".tar.gz", dmg], out: join(root, "out") });
    assert.equal(result.assets.length, 2);
    assert(result.assets.some((asset) => asset.name.endsWith(".app.tar.gz") && asset.name.includes("1.2.3")));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("publication requires every platform, exact commit, complete formats and unchanged bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "phase-release-assets-")), out = join(root, "out");
  try {
    const bundles = {
      macos: ["phase-space_1.2.3_aarch64.dmg", "phase-space_1.2.3_aarch64.app.tar.gz"],
      windows: ["phase-space_1.2.3_x64_en-US.msi", "phase-space_1.2.3_x64-setup.exe"],
      linux: ["phase-space_1.2.3_amd64.deb", "phase-space_1.2.3_amd64.AppImage"],
    };
    for (const [platform, names] of Object.entries(bundles)) {
      const paths = names.map((name) => { const path = join(root, name); writeFileSync(path, `${platform} bounded fixture`); return path; });
      collectAssets({ platform, tag, commit, paths, out });
      if (platform !== "linux") assert.throws(() => verifyAssets({ tag, commit, directory: out }));
    }
    assert.equal(verifyAssets({ tag, commit, directory: out, checksums: true }).assetCount, 6);
    assert.throws(() => verifyAssets({ tag, commit: "b".repeat(40), directory: out }));
    const file = join(out, bundles.linux[0]), bytes = readFileSync(file);
    writeFileSync(file, Buffer.alloc(bytes.length, 120));
    assert.throws(() => verifyAssets({ tag, commit, directory: out }), /hash mismatch/);
    writeFileSync(file, bytes);
    writeFileSync(join(out, "unexpected.bin"), "wrong input");
    assert.throws(() => verifyAssets({ tag, commit, directory: out }), /Unexpected release file/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
