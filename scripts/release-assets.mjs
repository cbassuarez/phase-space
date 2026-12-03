import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants, copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { releaseVersion } from "./verify-release-version.mjs";

const platforms = ["macos", "windows", "linux"];
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const safeName = (name) => typeof name === "string" && name.length > 0 && !/[^A-Za-z0-9._+-]/.test(name) && name !== "." && name !== "..";
function identity(tag, commit) {
  const version = releaseVersion(tag);
  assert(typeof commit === "string" && commit.length === 40 && /^[a-f0-9]{40}$/.test(commit), "Expected a full commit SHA");
  return version;
}
function formats(platform, assets) {
  const names = assets.map((asset) => asset.name);
  const required = { macos: [".dmg", ".app.tar.gz"], windows: [".msi", "-setup.exe"], linux: [".deb", ".AppImage"] }[platform];
  for (const suffix of required) assert(names.some((name) => name.endsWith(suffix)), `${platform}: missing ${suffix} bundle`);
}

export function collectAssets({ platform, tag, commit, paths, out }) {
  assert(platforms.includes(platform), "Unknown release platform");
  const version = identity(tag, commit);
  assert(Array.isArray(paths) && paths.length > 0, "Tauri did not return artifacts");
  mkdirSync(out, { recursive: true });
  const seen = new Set(), assets = [];
  for (const candidate of paths) {
    assert.equal(typeof candidate, "string");
    let source = resolve(candidate);
    // tauri-action's JSON output precedes its .app -> .app.tar.gz conversion.
    if (source.endsWith(".app") && statSync(source).isDirectory()) source += ".tar.gz";
    source = realpathSync(source);
    if (seen.has(source)) continue;
    seen.add(source);
    const info = statSync(source);
    assert(info.isFile() && info.size > 0, `Not a nonempty bundle: ${source}`);
    let name = basename(source);
    if (platform === "macos" && name === "phase-space.app.tar.gz") {
      const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x64" : null;
      assert(arch, "Unsupported macOS release architecture");
      name = `phase-space_${version}_${arch}.app.tar.gz`;
    }
    assert(safeName(name) && name.includes(version) && /\.(dmg|gz|sig|msi|exe|zip|deb|rpm|AppImage)$/.test(name), `Unexpected artifact name: ${name}`);
    const target = join(out, name);
    copyFileSync(source, target, constants.COPYFILE_EXCL);
    assets.push({ name, bytes: info.size, sha256: sha(target) });
  }
  formats(platform, assets);
  const manifest = { schema: 1, platform, architecture: process.arch, tag, version, commit, assets: assets.sort((a, b) => a.name.localeCompare(b.name)) };
  writeFileSync(join(out, `release-${platform}.json`), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  return manifest;
}

export function verifyAssets({ tag, commit, directory, checksums = false }) {
  const version = identity(tag, commit), expected = new Set();
  const manifests = [];
  for (const platform of platforms) {
    const file = `release-${platform}.json`;
    const manifest = JSON.parse(readFileSync(join(directory, file), "utf8"));
    assert.equal(manifest.schema, 1); assert.equal(manifest.platform, platform);
    assert.equal(manifest.tag, tag); assert.equal(manifest.version, version); assert.equal(manifest.commit, commit);
    assert(Array.isArray(manifest.assets) && manifest.assets.length > 0, `Missing ${platform} assets`);
    expected.add(file);
    for (const asset of manifest.assets) {
      assert(safeName(asset.name) && asset.name.includes(version), "Invalid asset filename/version");
      assert(!expected.has(asset.name), `Duplicate asset: ${asset.name}`);
      assert(Number.isSafeInteger(asset.bytes) && asset.bytes > 0 && asset.sha256?.length === 64 && /^[a-f0-9]{64}$/.test(asset.sha256), "Invalid asset metadata");
      const path = join(directory, asset.name), info = statSync(path);
      assert(info.isFile() && info.size === asset.bytes, `Asset size mismatch: ${asset.name}`);
      assert.equal(sha(path), asset.sha256, `Asset hash mismatch: ${asset.name}`);
      expected.add(asset.name);
    }
    formats(platform, manifest.assets);
    manifests.push(manifest);
  }
  for (const name of readdirSync(directory)) assert(name === "SHA256SUMS" || expected.has(name), `Unexpected release file: ${name}`);
  if (checksums) writeFileSync(join(directory, "SHA256SUMS"), [...expected].sort().map((name) => `${sha(join(directory, name))}  ${name}\n`).join(""));
  return { tag, version, commit, platforms: manifests.map((m) => m.platform), assetCount: expected.size - platforms.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { platform: { type: "string" }, tag: { type: "string" }, commit: { type: "string" }, directory: { type: "string" }, out: { type: "string" }, checksums: { type: "boolean" } } });
  assert.equal(positionals.length, 1);
  const result = positionals[0] === "collect"
    ? collectAssets({ platform: values.platform, tag: values.tag, commit: values.commit, paths: JSON.parse(process.env.TAURI_ARTIFACT_PATHS || "null"), out: resolve(values.out) })
    : (assert.equal(positionals[0], "verify"), verifyAssets({ tag: values.tag, commit: values.commit, directory: resolve(values.directory), checksums: values.checksums }));
  console.log(JSON.stringify(result, null, 2));
}
