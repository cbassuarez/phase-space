# v1.2.1 verification

The release branch descends from the latest main commit, restores the published
v1.2.0 native workflows, and integrates the appearance and three reliability fixes.
It preserves existing native storage paths and the `.phsp` project format.

Local checks passed:

- TypeScript checking and the production frontend/WASM build.
- 23 data/persistence groups, including 31 malformed imports, rejected writes,
  delayed native replies, retries, cache migration, concurrent changes and Viewer
  remounts while a save is pending. These execute actual modules and application
  callbacks with controlled storage/invoke/state boundaries.
- WASM lifecycle checks: one initialization for concurrent owners, no construction
  after cancellation, independent exactly-once disposal, retry after failed
  initialization and five bounded finite integrations with the generated module.
- Restored native command selection, payload normalization and WASM fallback
  contracts with controlled native responses.
- Three Rust filesystem tests: complete replacement, rejected partial write and
  failed rename. The prior file survives ordinary preparation/commit failures,
  and temporary files are cleaned up. This does not prove power-loss durability
  of a directory entry.
- Four existing Rust expression tests and a native Rayon test integrating four
  built-in systems with 1000 steps each and checking finite results.
- Release-version agreement and artifact guards: missing platforms, changed
  bytes, wrong source commits, mismatched tags/versions and unexpected files fail.
- Both production and isolated-review macOS bundles built successfully and passed
  strict code-signature verification. The production bundle's version is 1.2.1.

The native review build uses identical frontend bytes and save/computation logic,
with separate application identity and temporary default data/project/output
paths to protect existing user files. Those test-path changes are absent from
the release source. The production bundle remains unchanged after review builds.

Native startup also produced a valid `.phsp` autosave. Automated desktop control
could not attach reliably to the review window; direct rendering and project
Save/Open acceptance is being checked separately before publication.

The release workflow repeats fresh-WASM, native-save and numerical tests on
macOS, Windows and Linux. It builds the immutable tag commit, uploads artifacts
privately, verifies all platforms and checksums, verifies downloaded release
bytes, then publishes. Per-platform manifests provide the final commit and hashes.

Reproduce from a checkout with installed Node and Rust dependencies:

```sh
node scripts/verify-release-version.mjs --tag v1.2.1
node --test scripts/test-release-guards.mjs
npm --prefix web run lint
npm --prefix web run build:wasm
npm --prefix web run test:reliability
cargo test -p phasecore --release --locked
cargo test -p phase-space-desktop --release --lib --locked
```

External video/lighting hardware, notarized distribution and unavailable native
renderer/transport backends are outside these passing checks.
