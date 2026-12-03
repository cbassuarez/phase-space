// Focused checks for the hook, generated WASM, and restored native boundary.
// React scheduling, the hook import, and native command responses are controlled;
// this does not mount React, execute native Rust, or verify a packaged app.
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import vm from "node:vm";

const web = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), ".."));
const sourcePath = resolve(process.argv[3] || join(web, "src/hooks/usePhaseWasmEngine.ts"));
const output = process.argv[4] && resolve(process.argv[4]);
const artifacts = resolve(process.argv[5] || join(web, "src/wasm"));
const appRequire = createRequire(join(web, "package.json"));
const ts = appRequire("typescript");
const source = readFileSync(sourcePath, "utf8");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const results = [];
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = () => new Promise((done) => setImmediate(done));

function harness(load) {
  let current, cursor;
  const owners = new Map();
  const errors = [];
  const react = {
    useState(initial) {
      const owner = current, index = cursor++;
      if (!(index in owner.state)) owner.state[index] = initial;
      return [owner.state[index], (value) => {
        owner.state[index] = value;
        owner.updates++;
      }];
    },
    useMemo: (factory) => factory(),
    useEffect(effect) { current.effect = effect; },
  };
  const cache = new Map();
  let replacements = 0;
  function compile(filename, hook = false) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const text = hook ? source : readFileSync(filename, "utf8");
    const { outputText } = ts.transpileModule(text, {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      transformers: hook ? { before: [(context) => {
        const visit = (node) => {
          if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            assert.equal(node.arguments[0].text, "../wasm/phasewasm");
            replacements++;
            return context.factory.createCallExpression(context.factory.createIdentifier("controlledModuleImport"), undefined, []);
          }
          return ts.visitEachChild(node, visit, context);
        };
        return (node) => ts.visitNode(node, visit);
      }] } : undefined,
    });
    const require = (name) => {
      if (name === "react") return react;
      if (!name.startsWith(".")) return appRequire(name);
      const base = resolve(dirname(filename), name);
      const path = [base, base + ".ts", base + ".tsx"].find(existsSync);
      assert(path, `Resolve ${name}`);
      return compile(path);
    };
    const wrapped = new vm.Script(`(function(require,module,exports,controlledModuleImport,console){${outputText}\n})`, { filename });
    wrapped.runInThisContext()(require, module, module.exports, load, { error: (error) => errors.push(String(error)) });
    return module.exports;
  }
  // Keep the virtual hook at its app-relative location for ordinary imports.
  const hook = compile(join(web, "src/hooks/usePhaseWasmEngine.ts"), true);
  assert.equal(replacements, 1, "Only the actual dynamic import is substituted");
  function render(name) {
    current = owners.get(name);
    cursor = 0;
    return hook.usePhaseWasmEngine();
  }
  return {
    mount(name) {
      owners.set(name, { state: [], updates: 0, effect: null });
      render(name);
      const owner = owners.get(name);
      owner.cleanup = owner.effect();
      return owner;
    },
    render,
    errors,
  };
}

function fakeModule(gate = Promise.resolve()) {
  const counts = { imports: 0, initializations: 0, constructors: 0, frees: 0 };
  const module = {
    default: async () => { counts.initializations++; await gate; },
    WasmEngine: class {
      constructor() { counts.constructors++; }
      integrate_scene_value() { return []; }
      validate_attractor() { return {}; }
      free() { counts.frees++; }
    },
  };
  return { counts, load: async () => { counts.imports++; return module; } };
}

{
  const gate = deferred(), fake = fakeModule(gate.promise), h = harness(fake.load);
  const cancelled = h.mount("cancelled");
  cancelled.cleanup();
  gate.resolve();
  await settle();
  assert.deepEqual(fake.counts, { imports: 1, initializations: 1, constructors: 0, frees: 0 });
  assert.equal(cancelled.updates, 0);
  results.push({ name: "cancel-before-readiness", ...fake.counts, stateUpdates: cancelled.updates });
}

{
  const gate = deferred(), fake = fakeModule(gate.promise), h = harness(fake.load);
  const abandoned = h.mount("strict-first");
  abandoned.cleanup();
  const current = h.mount("strict-second");
  gate.resolve();
  await settle();
  assert.equal(h.render("strict-second").ready, true);
  assert.equal(abandoned.updates, 0);
  assert.deepEqual(fake.counts, { imports: 1, initializations: 1, constructors: 1, frees: 0 });
  current.cleanup();
  current.cleanup();
  assert.equal(fake.counts.frees, 1);
  results.push({ name: "strict-effect-overlap-and-idempotent-cleanup", ...fake.counts });
}

{
  const fake = fakeModule(), h = harness(fake.load);
  const a = h.mount("a"), b = h.mount("b");
  await settle();
  assert(h.render("a").ready && h.render("b").ready);
  assert.equal(fake.counts.initializations, 1);
  assert.equal(fake.counts.constructors, 2);
  a.cleanup(); b.cleanup();
  assert.equal(fake.counts.frees, 2);
  results.push({ name: "concurrent-live-owners", ...fake.counts });
}

{
  let attempts = 0;
  const fake = fakeModule();
  const h = harness(async () => {
    if (++attempts === 1) throw new Error("Controlled first import failure");
    return fake.load();
  });
  const failed = h.mount("failed");
  await settle();
  assert.match(h.render("failed").error, /Controlled first import failure/);
  failed.cleanup();
  const recovered = h.mount("recovered");
  await settle();
  assert(h.render("recovered").ready);
  recovered.cleanup();
  assert.equal(attempts, 2);
  assert.equal(fake.counts.frees, 1);
  results.push({ name: "failed-import-can-retry", attempts, ...fake.counts });
}

{
  let attempts = 0;
  const fake = fakeModule();
  const original = await fake.load();
  const h = harness(async () => ({ ...original, default: async () => {
    if (++attempts === 1) throw new Error("Controlled first initialization failure");
    await original.default();
  } }));
  const failed = h.mount("failed");
  await settle();
  assert.match(h.render("failed").error, /Controlled first initialization failure/);
  failed.cleanup();
  const recovered = h.mount("recovered");
  await settle();
  assert(h.render("recovered").ready);
  recovered.cleanup();
  assert.equal(attempts, 2);
  assert.equal(fake.counts.constructors, 1);
  assert.equal(fake.counts.frees, 1);
  results.push({ name: "failed-initialization-can-retry", attempts, ...fake.counts });
}

// The restored desktop path lives in ViewerProvider, not the WASM hook. Execute
// that actual callback and bridge with controlled native command responses; do
// not invent a native WasmEngine owner or claim this executes native Rust.
const viewerPath = join(web, "src/state/viewerState.tsx");
const viewerSource = readFileSync(viewerPath, "utf8");
const viewerAST = ts.createSourceFile(viewerPath, viewerSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function viewerCallback(name, globals, effect = false) {
  const matches = [];
  function visit(node) {
    if (effect && ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        && node.expression.text === "useEffect" && node.arguments[0]?.getText(viewerAST).includes(name)) {
      matches.push(node.arguments[0]);
    } else if (!effect && ts.isVariableDeclaration(node) && node.name.getText(viewerAST) === name
        && node.initializer && ts.isCallExpression(node.initializer)) {
      matches.push(node.initializer.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(viewerAST);
  assert.equal(matches.length, 1, `Find actual viewer callback ${name}`);
  const { outputText } = ts.transpileModule(`export default ${matches[0].getText(viewerAST)}`, {
    fileName: viewerPath,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const context = vm.createContext({ ...globals, exports: {} });
  new vm.Script(outputText, { filename: viewerPath }).runInContext(context);
  return context.exports.default;
}

function desktopModules(invoke, native = true) {
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    });
    const require = (name) => {
      if (name === "@tauri-apps/api/core") return { invoke };
      if (!name.startsWith(".")) return appRequire(name);
      const base = resolve(dirname(filename), name);
      const path = [base, base + ".ts", base + ".tsx"].find(existsSync);
      assert(path, `Resolve native boundary module ${name}`);
      return load(path);
    };
    new vm.Script(`(function(require,module,exports,window){${outputText}\n})`, { filename })
      .runInThisContext()(require, module, module.exports, native ? { __TAURI_INTERNALS__: {} } : undefined);
    return module.exports;
  }
  return { runtime: load(join(web, "src/utils/desktopRuntime.ts")), defaults: load(join(web, "src/data/defaultScenes.ts")) };
}

{
  const capability = { native_compute: { available: true }, rayon_threads: 2 };
  const nativeTrajectories = [[[0, 0, 0], [0.1, 0.2, 0.3]]];
  const commands = [], backends = [];
  let rejectIntegration = false;
  const modules = desktopModules(async (command, args) => {
    commands.push({ command, args });
    if (command === "desktop_runtime_capabilities") return capability;
    assert.equal(command, "integrate_scene_native");
    if (rejectIntegration) throw new Error("Controlled native integration failure");
    return { trajectories: nativeTrajectories, backend: "native", threads: 2, elapsedMs: 1, points: 2 };
  });
  const capabilities = await modules.runtime.getDesktopRuntimeCapabilities();
  const scene = JSON.parse(modules.defaults.getDefaultSceneJSON("lorenz"));
  scene.integrator.steps = 1000;
  scene.integrator.discard_initial = 10;
  scene.view.background = "dim";
  scene.view.render_style = "line";
  scene.camera = { mode: "orbit" };
  const json = JSON.stringify(scene);
  let fallbackCalls = 0;
  const fallback = { integrateScene(input) { fallbackCalls++; assert.equal(input, json); return { scene, trajectories: nativeTrajectories }; } };
  const nativeIntegrate = viewerCallback("integrateScene", {
    runtimeCapabilities: capabilities, integrateSceneNative: modules.runtime.integrateSceneNative,
    api: fallback, setComputeBackend: (value) => backends.push(value),
  });
  const result = await nativeIntegrate(json);
  assert.equal(result.trajectories, nativeTrajectories);
  assert.equal(fallbackCalls, 0);
  assert.equal(result.scene.system, "lorenz");
  assert.match(backends.at(-1), /^native/);
  const nativePayload = commands.find((entry) => entry.command === "integrate_scene_native").args.request.scene;
  assert.equal(nativePayload.camera, undefined);
  assert.equal(nativePayload.view.render_style, "path-trace");
  assert.equal(nativePayload.view.background, "dark");
  rejectIntegration = true;
  await assert.rejects(() => nativeIntegrate(json), /Controlled native integration failure/);
  assert.equal(fallbackCalls, 0, "Native computation errors are reported, not silently relabelled as WASM");
  for (const runtimeCapabilities of [null, { native_compute: { available: false } }]) {
    const integrate = viewerCallback("integrateScene", {
      runtimeCapabilities, integrateSceneNative: modules.runtime.integrateSceneNative,
      api: fallback, setComputeBackend: (value) => backends.push(value),
    });
    assert.equal((await integrate(json)).trajectories, nativeTrajectories);
    assert.equal(backends.at(-1), "wasm");
  }
  assert.equal(fallbackCalls, 2);
  const noEngine = viewerCallback("integrateScene", { runtimeCapabilities: null, api: null });
  await assert.rejects(() => noEngine(json), /No integration engine is ready/);
  const browserModules = desktopModules(() => { throw new Error("Browser must not invoke native"); }, false);
  assert.equal(await browserModules.runtime.getDesktopRuntimeCapabilities(), null);
  results.push({ name: "restored-native-command-bridge-and-WASM-fallback", nativeCommands: commands.map((entry) => entry.command), nativePayloadNormalized: true, nativeFailurePropagates: true, fallbackCalls, browserCapability: null });
}

{
  const gate = deferred(), updates = [], statuses = [];
  let capabilityRequests = 0;
  const globals = {
    isTauri: () => true,
    getDesktopRuntimeCapabilities: () => { capabilityRequests++; return gate.promise; },
    setRuntimeCapabilities: (value) => updates.push(["capability", value]),
    setComputeBackend: (value) => updates.push(["backend", value]),
    setError: (value) => updates.push(["error", value]),
    setProjectStatus: (value) => statuses.push(value), engineError: null,
  };
  const cleanup = viewerCallback("getDesktopRuntimeCapabilities", globals, true)();
  cleanup();
  gate.resolve({ native_compute: { available: true }, rayon_threads: 2 });
  await settle();
  assert.equal(capabilityRequests, 1);
  assert.equal(updates.length, 0);
  assert.equal(statuses.length, 0);
  const nativeUpdates = [], nativeGlobals = { ...globals,
    getDesktopRuntimeCapabilities: async () => ({ native_compute: { available: true }, rayon_threads: 2 }),
    setRuntimeCapabilities: (value) => nativeUpdates.push(["capability", value]),
    setComputeBackend: (value) => nativeUpdates.push(["backend", value]),
    engineError: "Earlier WASM load failure",
    setError: (updater) => assert.equal(updater("Earlier WASM load failure"), null),
  };
  const nativeCleanup = viewerCallback("getDesktopRuntimeCapabilities", nativeGlobals, true)();
  await settle(); nativeCleanup();
  assert.equal(nativeUpdates[0][0], "capability");
  assert.match(nativeUpdates[1][1], /^native/);
  const failedUpdates = [], failures = [];
  const failedCleanup = viewerCallback("getDesktopRuntimeCapabilities", {
    ...globals, getDesktopRuntimeCapabilities: async () => { throw new Error("Controlled native capability failure"); },
    setRuntimeCapabilities: (value) => failedUpdates.push(value), setProjectStatus: (value) => failures.push(value),
  }, true)();
  await settle(); failedCleanup();
  assert.equal(failedUpdates.length, 0);
  assert.match(failures[0], /Controlled native capability failure/);
  // Native commands own no hook-created pointer and need no fake free method;
  // cancelled capability results are ignored while the WASM owner tests above
  // independently require exact disposal of every constructed fallback owner.
  results.push({ name: "native-capability-readiness-failure-and-cancellation", cancelledUpdates: updates.length, nativeClearsPriorWasmError: true, capabilityFailureReported: true, nativePointerOwners: 0 });
}

// Exercise the fixed initializer against the actual generated module, not the
// fake engine used for deterministic cancellation/cleanup counts above.
const artifactPath = join(artifacts, "phasewasm.js");
const wasmPath = join(artifacts, "phasewasm_bg.wasm");
const wasmBytes = readFileSync(wasmPath);
const actual = await import(`${pathToFileURL(artifactPath).href}?lifecycle-regression=actual`);
const instances = [], rawOwners = [];
const realCounts = { imports: 0, initializations: 0, constructors: 0, frees: 0 };
const h = harness(async () => {
  realCounts.imports++;
  return {
    default: async () => {
      realCounts.initializations++;
      instances.push(await actual.default({ module_or_path: wasmBytes }));
    },
    WasmEngine: class extends actual.WasmEngine {
      constructor() { super(); realCounts.constructors++; rawOwners.push(this); }
      free() { realCounts.frees++; super.free(); }
    },
  };
});
const owners = [h.mount("real-a"), h.mount("real-b"), h.mount("real-c")];
for (let i = 0; i < 1000 && !h.render("real-a").ready; i++) await new Promise((done) => setTimeout(done, 5));
assert.equal(realCounts.initializations, 1);
assert.equal(realCounts.imports, 1);
assert.equal(instances.length, 1);
assert.equal(rawOwners.length, 3);
assert(h.render("real-a").ready && h.render("real-b").ready && h.render("real-c").ready);
const integrations = [];
for (const system of ["lorenz", "thomas", "rossler", "aizawa", "thomas"]) {
  const api = h.render("real-a").api;
  const scene = JSON.parse(api.getDefaultScene(system));
  scene.integrator.steps = 5000;
  scene.integrator.discard_initial = 100;
  const result = api.integrateScene(JSON.stringify(scene));
  const points = result.trajectories.reduce((sum, values) => sum + values.length, 0);
  assert(points > 0);
  assert(result.trajectories.every((values) => values.every((point) => point.every(Number.isFinite))));
  integrations.push({ system, points, finite: true });
}
owners.forEach((owner) => { owner.cleanup(); owner.cleanup(); });
assert.equal(realCounts.frees, 3);
results.push({ name: "actual-generated-module-and-bounded-integration", ...realCounts, instances: instances.length, integrations });

const result = {
  passed: true,
  node: process.version,
  sourceSHA256: sha(source),
  generatedJSSHA256: sha(readFileSync(artifactPath)),
  generatedWasmSHA256: sha(wasmBytes),
  restoredNativeSourceSHA256: Object.fromEntries([viewerPath, join(web, "src/utils/desktopRuntime.ts"), join(web, "src/utils/sceneBridge.ts")].map((path) => [path.slice(web.length + 1), sha(readFileSync(path))])),
  scope: "Actual fixed hook, viewer native-integration/capability callbacks and desktop command bridge; controlled React scheduling, dynamic import and native command responses. Actual WASM used for shared initialization, bounded integrations and ordinary disposal. Native boundary tests do not execute Rust or mount React. Not browser, packaged app or forced-GC proof.",
  cases: results,
};
if (output) { mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(result, null, 2) + "\n"); }
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
