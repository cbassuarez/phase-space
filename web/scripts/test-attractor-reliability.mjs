// Focused regression contracts for import validation and durable library writes.
// Executes actual data modules and AST-extracted application callbacks with
// controlled storage/React sinks. Mounted UI and packaged behavior are separate.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), "../.."));
const output = process.argv[3] && resolve(process.argv[3]);
const appRequire = createRequire(join(root, "web/package.json"));
const ts = appRequire("typescript");
const key = "phase-space.attractors";
const read = (relative) => readFileSync(join(root, relative), "utf8");
const clone = (value) => JSON.parse(JSON.stringify(value));
const sourceFiles = ["web/src/data/customAttractors.ts", "web/src/state/viewerState.tsx", "web/src/components/controls/CustomAttractorModal.tsx"];

function transpile(source, filename) {
  return ts.transpileModule(source, { fileName: filename, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
}

function loadModules(invoke = () => { throw new Error("Unexpected native call"); }) {
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const require = (specifier) => {
      if (specifier === "@tauri-apps/api/core") return { invoke };
      if (!specifier.startsWith(".")) return appRequire(specifier);
      const base = resolve(dirname(filename), specifier);
      for (const extension of [".ts", ".tsx", ".js"]) {
        try { readFileSync(base + extension); return load(base + extension); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      throw new Error(`Cannot resolve ${specifier}`);
    };
    const script = new vm.Script(`(function(require,module,exports){${transpile(readFileSync(filename, "utf8"), filename)}\n})`, { filename });
    script.runInThisContext()(require, module, module.exports);
    return module.exports;
  }
  return {
    api: load(join(root, "web/src/data/customAttractors.ts")),
    desktop: load(join(root, "web/src/utils/desktopRuntime.ts")),
    tauri: load(join(root, "web/src/utils/tauri.ts")),
  };
}
const loadData = () => loadModules().api;

function callback(relative, kind, name, globals) {
  const filename = join(root, relative);
  const parsed = ts.createSourceFile(filename, read(relative), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const matches = [];
  function visit(node) {
    if (kind === "effect" && ts.isCallExpression(node) && node.expression.getText(parsed) === "useEffect"
        && ts.isArrowFunction(node.arguments[0]) && node.arguments[0].getText(parsed).includes(name)) matches.push(node.arguments[0]);
    if (kind === "declaration" && ts.isFunctionDeclaration(node) && node.name?.getText(parsed) === name) matches.push(node);
    const matchesKind = kind === "provider" ? ts.isPropertyAssignment(node) : kind === "modal" || kind === "variable" ? ts.isVariableDeclaration(node) : false;
    if (matchesKind && node.name?.getText(parsed) === name && node.initializer) {
      const initializer = ts.isCallExpression(node.initializer) ? node.initializer.arguments[0] : node.initializer;
      if (initializer && ts.isArrowFunction(initializer)) matches.push(initializer);
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.equal(matches.length, 1, `Find actual ${name} callback`);
  const context = vm.createContext({ ...globals, exports: {} });
  new vm.Script(transpile(`export default ${matches[0].getText(parsed)}`, filename), { filename }).runInContext(context);
  return context.exports.default;
}
const provider = (name, globals) => callback("web/src/state/viewerState.tsx", "provider", name, globals);
const modal = (name, globals) => callback("web/src/components/controls/CustomAttractorModal.tsx", "modal", name, globals);
const variable = (name, globals) => callback("web/src/state/viewerState.tsx", "variable", name, globals);

function storage(initial, failure = null) {
  let raw = initial;
  return {
    failure,
    getItem(storageKey) { assert.equal(storageKey, key); return raw; },
    setItem(storageKey, value) {
      assert.equal(storageKey, key);
      if (this.failure) throw new DOMException("Controlled rejected library write", this.failure);
      raw = String(value);
    },
    durable() { return raw; },
  };
}

const previousStorage = globalThis.localStorage;
const previousWindow = globalThis.window;
const results = [];
try {
  const api = loadData();
  const fixture = {
    schema: 1, id: "local/reliability-control", name: "Reliability control",
    equations: { dx: "y", dy: "-x", dz: "0" }, params: [], seeds: [{ x: [1, 0, 0] }],
    integrator: { dt: 0.01, steps: 1000, discardInitial: 10, maxRadius: 100 },
  };
  assert.equal(api.parseManifest(JSON.stringify(fixture)).name, fixture.name);
  for (const template of api.ATTRACTOR_TEMPLATES) api.parseManifest(api.exportJSON(template));
  const optional = clone(fixture);
  delete optional.integrator.discardInitial;
  delete optional.integrator.maxRadius;
  api.parseManifest(JSON.stringify(optional));

  const malformed = [];
  for (const field of ["schema", "id", "name", "equations", "params", "seeds", "integrator"]) {
    const value = clone(fixture); delete value[field]; malformed.push([`missing ${field}`, JSON.stringify(value)]);
  }
  for (const field of ["dx", "dy", "dz"]) {
    const value = clone(fixture); delete value.equations[field]; malformed.push([`missing equations.${field}`, JSON.stringify(value)]);
  }
  for (const field of ["dt", "steps"]) {
    const value = clone(fixture); delete value.integrator[field]; malformed.push([`missing integrator.${field}`, JSON.stringify(value)]);
  }
  const changes = [
    ["unsupported schema", (v) => { v.schema = 2; }],
    ["null parameters", (v) => { v.params = null; }],
    ["null parameter item", (v) => { v.params = [null]; }],
    ["missing parameter default", (v) => { v.params = [{ name: "b" }]; }],
    ["string parameter default", (v) => { v.params = [{ name: "b", default: "1" }]; }],
    ["nonfinite parameter", (v) => { v.params = [{ name: "b", default: Infinity }]; }],
    ["invalid parameter bounds", (v) => { v.params = [{ name: "b", default: 1, min: 2, max: 1 }]; }],
    ["empty seeds", (v) => { v.seeds = []; }],
    ["missing seed coordinates", (v) => { v.seeds = [{}]; }],
    ["short coordinates", (v) => { v.seeds = [{ x: [1, 0] }]; }],
    ["nonnumeric coordinates", (v) => { v.seeds = [{ x: ["1", 0, 0] }]; }],
    ["null integrator", (v) => { v.integrator = null; }],
    ["zero dt", (v) => { v.integrator.dt = 0; }],
    ["fractional steps", (v) => { v.integrator.steps = 1.5; }],
    ["negative discard", (v) => { v.integrator.discardInitial = -1; }],
    ["nonnumeric radius", (v) => { v.integrator.maxRadius = "100"; }],
    ["invalid optional metadata", (v) => { v.description = {}; }],
  ];
  for (const [label, change] of changes) {
    const value = clone(fixture); change(value); malformed.push([label, JSON.stringify(value)]);
  }
  malformed.push(["overflowing finite JSON number", JSON.stringify(fixture).replace('"dt":0.01', '"dt":1e400')]);
  malformed.push(["invalid JSON syntax", "{"]);
  for (const [label, input] of malformed) {
    assert.throws(() => api.parseManifest(input), undefined, label);
    const previousDraft = clone(fixture), notices = [];
    let draft = previousDraft, importing = true, text = input;
    modal("onImport", {
      importText: input, parseManifest: api.parseManifest,
      setDef(value) { draft = value; }, setImporting(value) { importing = value; },
      setImportText(value) { text = value; }, flash(value) { notices.push(value); },
    })();
    assert.equal(draft, previousDraft, `${label}: previous draft retained`);
    assert.equal(importing, true, `${label}: input remains open`);
    assert.equal(text, input);
    assert.deepEqual(notices, ["Invalid manifest JSON"]);
    assert.equal(api.decodeFromHash("#attractor=" + encodeURIComponent(btoa(input))), null);
  }
  let imported = null;
  const healthyNotices = [];
  modal("onImport", { importText: JSON.stringify(fixture), parseManifest: api.parseManifest,
    setDef(value) { imported = value; }, setImporting() {}, setImportText() {}, flash(value) { healthyNotices.push(value); },
  })();
  assert.equal(imported.name, fixture.name);
  assert.deepEqual(healthyNotices, ["Imported"]);
  assert.equal(api.decodeFromHash(api.encodeToHash(fixture)).name, fixture.name);
  results.push({ check: "import validation", malformedCases: malformed.length, priorDraftRetained: true, completeControlAccepted: true });


  function libraryGetter(modules) {
    return callback("web/src/state/viewerState.tsx", "declaration", "getAttractorLibrary", {
      applicationAttractorLibrary: null,
      createAttractorLibraryStore: modules.api.createAttractorLibraryStore,
      loadUserAttractors: modules.api.loadUserAttractors,
      saveUserAttractors: modules.api.saveUserAttractors,
      parseAttractorLibrary: modules.api.parseAttractorLibrary,
      isTauri: modules.tauri.isTauri,
      readAttractorLibrary: modules.desktop.readAttractorLibrary,
      writeAttractorLibrary: modules.desktop.writeAttractorLibrary,
    });
  }
  function libraryStore(modules, getAttractorLibrary = libraryGetter(modules)) {
    return variable("attractorLibrary", { getAttractorLibrary })();
  }

  function harness(modules, store, draft, initialLibrary = []) {
    const state = [], notices = [], pending = [];
    let editor = draft, library = initialLibrary, active = initialLibrary[0] ?? null, closed = 0;
    const setCustomAttractors = value => {
      assert(Array.isArray(value), "Library persistence must not occur in a React state updater");
      library = value; state.push(["library", clone(value)]);
    };
    const persistAttractorLibrary = variable("persistAttractorLibrary", { attractorLibrary: store, setCustomAttractors });
    const actionGlobals = {
      persistAttractorLibrary,
      upsertAttractorList: modules.api.upsertAttractorList,
      deleteAttractorFromList: modules.api.deleteAttractorFromList,
      setActiveCustomState(value) {
        active = typeof value === "function" ? value(active) : value;
        state.push(["active", active && clone(active)]);
      },
    };
    const save = provider("saveCustomAttractor", actionGlobals);
    const install = provider("installCommunityAttractor", actionGlobals);
    const remove = provider("deleteCustomAttractor", actionGlobals);
    const libraryBusyRef = { current: false };
    const editorGlobals = {
      def: draft, isSaved: initialLibrary.some(item => item.id === draft.id), slugify: modules.api.slugify,
      saveCustomAttractor: save, installCommunityAttractor: install, deleteCustomAttractor: remove,
      libraryBusyRef, setPendingAction(value) { pending.push(value); },
      setDef(value) { editor = value; }, closeAttractorEditor() { closed++; }, flash(value) { notices.push(value); },
    };
    return { state, notices, pending, libraryBusyRef, save, install, remove, setCustomAttractors,
      onSave: modal("onSave", editorGlobals), onInstall: modal("onInstallCommunity", editorGlobals), onDelete: modal("onDelete", editorGlobals),
      editor: () => editor, library: () => library, active: () => active, closed: () => closed,
    };
  }
  async function until(check, label) {
    for (let i = 0; i < 20 && !check(); i++) await new Promise(resolve => setImmediate(resolve));
    assert(check(), label);
  }
  function nativeBridge(raw, options = {}) {
    let disk = raw, readError = options.readError ?? null, readResolve;
    let readGate = options.deferRead ? new Promise(resolve => { readResolve = resolve; }) : null;
    const reads = [], writes = [];
    const invoke = async (command, args) => {
      if (command === "read_attractor_library") {
        reads.push(command);
        if (readGate) await readGate;
        if (readError) throw readError;
        return disk;
      }
      assert.equal(command, "write_attractor_library");
      assert.equal(typeof args.request.libraryJson, "string");
      const write = { json: args.request.libraryJson, settled: false };
      writes.push(write);
      if (!options.manualWrites) { disk = write.json; write.settled = true; return "/audit/attractors.json"; }
      return new Promise((resolve, reject) => {
        write.resolve = () => { disk = write.json; write.settled = true; resolve("/audit/attractors.json"); };
        write.reject = () => { write.settled = true; reject(new Error("Controlled native disk write rejection")); };
      });
    };
    return { invoke, reads, writes, durable: () => disk,
      releaseRead() { readResolve?.(); readGate = null; },
      repairRead(value) { readError = null; disk = value; },
    };
  }

  delete globalThis.window;
  for (const [label, failure, existing] of [
    ["healthy web create", null, false], ["healthy web update", null, true],
    ["rejected web create", "QuotaExceededError", false], ["rejected web update", "QuotaExceededError", true],
    ["denied web storage update", "SecurityError", true],
  ]) {
    const old = { ...clone(fixture), name: "Previously saved revision" };
    const before = existing ? JSON.stringify([old]) : null;
    const backend = storage(before, failure); globalThis.localStorage = backend;
    const modules = loadModules(), store = libraryStore(modules);
    const draft = { ...clone(fixture), name: "Edited revision" };
    const h = harness(modules, store, draft, existing ? [old] : []);
    await h.onSave();
    if (failure) {
      assert.equal(backend.durable(), before);
      assert.equal(h.state.length, 0, label + ": no optimistic state");
      assert.equal(h.editor(), draft);
      assert(!h.notices.includes("Saved to My attractors"));
      assert.match(h.notices[0], /^Save failed/);
      assert.equal(api.parseManifest(api.exportJSON(h.editor())).name, draft.name);
      assert.equal(loadData().loadUserAttractors().length, existing ? 1 : 0);
      backend.failure = null;
      await h.onSave();
    }
    assert.equal(loadData().loadUserAttractors()[0].name, draft.name);
    assert.equal(h.editor().name, draft.name);
    assert.equal(h.notices.at(-1), "Saved to My attractors");
    assert.equal(h.state.length, 2);
    assert.equal(h.libraryBusyRef.current, false);
    results.push({ check: label, noFalseSuccess: true, reloadAndRetry: true });
  }

  for (const operation of ["install", "delete"]) {
    const before = JSON.stringify([fixture]);
    const backend = storage(before, "QuotaExceededError"); globalThis.localStorage = backend;
    const modules = loadModules(), store = libraryStore(modules), h = harness(modules, store, fixture, [fixture]);
    const action = operation === "install" ? () => h.onInstall(fixture) : () => h.onDelete();
    await action();
    assert.equal(backend.durable(), before);
    assert.equal(h.state.length, 0);
    assert.equal(h.editor(), fixture);
    assert.equal(h.closed(), 0);
    assert.match(h.notices[0], operation === "install" ? /^Install failed/ : /^Delete failed/);
    backend.failure = null;
    await action();
    assert.equal(h.state.length, 2);
    assert.equal(loadData().loadUserAttractors().length, operation === "install" ? 1 : 0);
    if (operation === "delete") assert.equal(h.closed(), 1);
    results.push({ check: "web " + operation + " rejection and retry", previousStateRetained: true });
  }

  globalThis.window = { __TAURI_INTERNALS__: {} };
  const diskFixture = { ...clone(fixture), id: "local/disk", name: "Native disk revision" };
  const legacyFixture = { ...clone(fixture), id: "local/legacy", name: "Legacy browser cache" };
  for (const [label, raw, expectedIds] of [
    ["native disk wins over cache", JSON.stringify([diskFixture]), [diskFixture.id]],
    ["native empty library is authoritative", "[]", []],
    ["only missing disk uses legacy cache", null, [legacyFixture.id]],
  ]) {
    globalThis.localStorage = storage(JSON.stringify([legacyFixture]));
    const bridge = nativeBridge(raw), modules = loadModules(bridge.invoke), store = libraryStore(modules);
    assert.deepEqual((await store.load()).map(item => item.id), expectedIds);
    assert.equal(bridge.writes.length, 0);
    results.push({ check: label, expectedIds });
  }

  for (const raw of ["{broken", JSON.stringify([{ equations: { dx: "x" } }])]) {
    globalThis.localStorage = storage(JSON.stringify([legacyFixture]));
    const bridge = nativeBridge(raw), modules = loadModules(bridge.invoke), store = libraryStore(modules);
    await assert.rejects(store.load());
    await assert.rejects(store.update(previous => modules.api.upsertAttractorList(previous, fixture)));
    assert.equal(bridge.writes.length, 0);
    assert.equal(bridge.durable(), raw);
    results.push({ check: "malformed native library blocks overwrite", previousDiskRetained: true });
  }

  {
    globalThis.localStorage = storage(JSON.stringify([legacyFixture]));
    const bridge = nativeBridge(JSON.stringify([diskFixture]), { readError: new Error("Controlled disk read failure") });
    const modules = loadModules(bridge.invoke), store = libraryStore(modules), h = harness(modules, store, fixture);
    await h.onSave();
    assert.equal(bridge.writes.length, 0);
    assert.equal(h.state.length, 0);
    assert.match(h.notices.at(-1), /^Save failed/);
    bridge.repairRead(JSON.stringify([diskFixture]));
    await h.onSave();
    assert.deepEqual(JSON.parse(bridge.durable()).map(item => item.id), [diskFixture.id, fixture.id]);
    results.push({ check: "native read error cannot fall back and erase disk; retry reloads it", passed: true });
  }

  for (const operation of ["save", "install", "delete"]) {
    globalThis.localStorage = storage(JSON.stringify([diskFixture]));
    const before = JSON.stringify([diskFixture]);
    const bridge = nativeBridge(before, { manualWrites: true });
    const modules = loadModules(bridge.invoke), store = libraryStore(modules);
    const draft = operation === "delete" ? diskFixture : fixture;
    const h = harness(modules, store, draft, [diskFixture]);
    const invoke = operation === "save" ? () => h.onSave() : operation === "install" ? () => h.onInstall(draft) : () => h.onDelete();
    const rejected = invoke();
    await until(() => bridge.writes.length === 1, "Native write started");
    assert.equal(h.state.length, 0);
    assert.equal(h.notices.length, 0);
    assert.equal(h.editor(), draft);
    assert.equal(h.closed(), 0);
    assert.equal(bridge.durable(), before);
    assert.equal(h.libraryBusyRef.current, true);
    bridge.writes[0].reject();
    await rejected;
    assert.equal(h.state.length, 0);
    assert.equal(h.editor(), draft);
    assert.equal(h.closed(), 0);
    assert.equal(bridge.durable(), before);
    assert.match(h.notices.at(-1), operation === "save" ? /^Save failed/ : operation === "install" ? /^Install failed/ : /^Delete failed/);
    const retry = invoke();
    await until(() => bridge.writes.length === 2, "Native retry started");
    assert.equal(h.state.length, 0);
    bridge.writes[1].resolve();
    await retry;
    assert.equal(h.state.length, 2);
    assert.equal(h.libraryBusyRef.current, false);
    assert.equal(JSON.parse(bridge.durable()).length, operation === "delete" ? 0 : 2);
    if (operation === "delete") assert.equal(h.closed(), 1);
    else assert.equal(h.notices.at(-1), operation === "save" ? "Saved to My attractors" : "Installed to My attractors");
    results.push({ check: "native " + operation + " waits for commit, rejects honestly, retries", passed: true });
  }

  {
    // A local-cache quota error after the authoritative native commit is not a
    // failed durable save. Cold native reload must still find the committed data.
    globalThis.localStorage = storage(JSON.stringify([legacyFixture]), "QuotaExceededError");
    const bridge = nativeBridge("[]"), modules = loadModules(bridge.invoke), store = libraryStore(modules);
    const h = harness(modules, store, fixture);
    await h.onSave();
    assert.equal(h.notices.at(-1), "Saved to My attractors");
    assert.equal(h.state.length, 2);
    assert.deepEqual((await libraryStore(modules).load()).map(item => item.id), [fixture.id]);
    results.push({ check: "native durable commit survives optional cache failure", passed: true });
  }

  {
    globalThis.localStorage = storage(null);
    const bridge = nativeBridge("[]", { manualWrites: true }), modules = loadModules(bridge.invoke), store = libraryStore(modules);
    const h = harness(modules, store, fixture);
    const second = { ...clone(fixture), id: "local/second", name: "Second concurrent save" };
    const firstSave = h.save(fixture), secondSave = h.save(second);
    await until(() => bridge.writes.length === 1, "First concurrent write starts");
    assert.equal(h.state.length, 0);
    assert.deepEqual(JSON.parse(bridge.writes[0].json).map(item => item.id), [fixture.id]);
    bridge.writes[0].resolve();
    await firstSave;
    await until(() => bridge.writes.length === 2, "Second write waits for first commit");
    assert.deepEqual(JSON.parse(bridge.writes[1].json).map(item => item.id), [fixture.id, second.id]);
    bridge.writes[1].resolve();
    await secondSave;
    assert.deepEqual(h.library().map(item => item.id), [fixture.id, second.id]);
    assert.deepEqual(JSON.parse(bridge.durable()).map(item => item.id), [fixture.id, second.id]);
    assert.equal(bridge.reads.length, 1);
    results.push({ check: "concurrent native edits serialize without lost updates", passed: true });
  }

  {
    globalThis.localStorage = storage(JSON.stringify([legacyFixture]));
    const bridge = nativeBridge(JSON.stringify([diskFixture]), { deferRead: true, manualWrites: true });
    const modules = loadModules(bridge.invoke), store = libraryStore(modules), h = harness(modules, store, fixture);
    const startup = callback("web/src/state/viewerState.tsx", "effect", "attractorLibrary.load()", {
      attractorLibrary: store, setCustomAttractors: h.setCustomAttractors, setProjectStatus(value) { throw new Error(value); },
      decodeFromHash: () => null, window: { location: { hash: "" } }, setActiveCustomState() {},
      fetchCommunityAttractors: () => Promise.resolve([]), setCommunityAttractors() {},
    });
    const cleanup = startup();
    const save = h.save(fixture);
    await until(() => bridge.reads.length === 1, "Startup disk read starts");
    assert.equal(h.state.length, 0);
    assert.equal(bridge.writes.length, 0);
    bridge.releaseRead();
    await until(() => bridge.writes.length === 1, "Early save uses the startup disk data");
    assert.deepEqual(JSON.parse(bridge.writes[0].json).map(item => item.id), [diskFixture.id, fixture.id]);
    bridge.writes[0].resolve();
    await save;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.library().map(item => item.id), [diskFixture.id, fixture.id]);
    cleanup();
    results.push({ check: "pending startup disk load cannot overwrite an early save", passed: true });
  }


  {
    globalThis.localStorage = storage(null);
    const bridge = nativeBridge(JSON.stringify([diskFixture]), { manualWrites: true });
    const modules = loadModules(bridge.invoke), store = libraryStore(modules), h = harness(modules, store, fixture);
    const next = { ...clone(fixture), id: "local/queued-after-failure", name: "Next queued edit" };
    const failedSave = h.save(fixture);
    const rejected = assert.rejects(failedSave, /Controlled native disk write rejection/);
    const queuedSave = h.save(next);
    await until(() => bridge.writes.length === 1, "First write is pending");
    bridge.writes[0].reject();
    await rejected;
    await until(() => bridge.writes.length === 2, "Queued edit continues after rejection");
    assert.deepEqual(JSON.parse(bridge.writes[1].json).map(item => item.id), [diskFixture.id, next.id]);
    bridge.writes[1].resolve();
    await queuedSave;
    assert.deepEqual(h.library().map(item => item.id), [diskFixture.id, next.id]);
    results.push({ check: "a rejected write neither poisons the queue nor leaks its uncommitted draft", passed: true });
  }

  {
    globalThis.localStorage = storage(null);
    const bridge = nativeBridge(JSON.stringify([diskFixture]), { manualWrites: true });
    const modules = loadModules(bridge.invoke), getAttractorLibrary = libraryGetter(modules);
    const oldStore = libraryStore(modules, getAttractorLibrary);
    const oldViewer = harness(modules, oldStore, fixture);
    const oldSave = oldViewer.save(fixture);
    await until(() => bridge.writes.length === 1, "Old viewer has a pending commit");
    // A newly mounted Viewer calls the same lazy module getter. Its startup
    // load and edits must wait on that old commit rather than reread old disk.
    const newStore = libraryStore(modules, getAttractorLibrary);
    assert.equal(newStore, oldStore);
    const next = { ...clone(fixture), id: "local/remounted", name: "New viewer edit" };
    const newViewer = harness(modules, newStore, next);
    const startup = callback("web/src/state/viewerState.tsx", "effect", "attractorLibrary.load()", {
      attractorLibrary: newStore, setCustomAttractors: newViewer.setCustomAttractors,
      setProjectStatus(value) { throw new Error(value); }, decodeFromHash: () => null,
      window: { location: { hash: "" } }, setActiveCustomState() {},
      fetchCommunityAttractors: () => Promise.resolve([]), setCommunityAttractors() {},
    });
    const cleanup = startup();
    const newSave = newViewer.save(next);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(newViewer.state.length, 0);
    assert.equal(bridge.writes.length, 1);
    assert.equal(bridge.reads.length, 1);
    bridge.writes[0].resolve();
    await oldSave;
    await until(() => bridge.writes.length === 2, "Remounted edit waits for prior viewer commit");
    assert.deepEqual(newViewer.library().map(item => item.id), [diskFixture.id, fixture.id]);
    assert.deepEqual(JSON.parse(bridge.writes[1].json).map(item => item.id), [diskFixture.id, fixture.id, next.id]);
    bridge.writes[1].resolve();
    await newSave;
    assert.deepEqual(newViewer.library().map(item => item.id), [diskFixture.id, fixture.id, next.id]);
    assert.deepEqual(JSON.parse(bridge.durable()).map(item => item.id), [diskFixture.id, fixture.id, next.id]);
    cleanup();
    results.push({ check: "viewer remount shares pending commit queue and cannot overwrite it with stale disk data", passed: true });
  }

  {
    const parseProject = callback("web/src/state/viewerState.tsx", "declaration", "parseProject", {
      parseAttractorLibrary: api.parseAttractorLibrary,
    });
    const project = { schema: 1, app: "phase-space", scene: { system: "lorenz" }, customAttractors: [fixture] };
    assert.equal(parseProject(JSON.stringify(project)).customAttractors[0].name, fixture.name);
    for (const library of [null, {}, [{ equations: { dx: "x" } }]]) {
      assert.throws(() => parseProject(JSON.stringify({ ...project, customAttractors: library })));
    }
    const backend = storage(null); globalThis.localStorage = backend;
    delete globalThis.window;
    const modules = loadModules(), store = libraryStore(modules);
    await assert.rejects(store.update(() => [{ equations: { dx: "x" } }]));
    assert.equal(backend.durable(), null);
    results.push({ check: "project and queued mutation validate full definitions before persistence", passed: true });
  }
} finally {
  if (previousStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = previousStorage;
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}
const report = { passed: true, scope: "Actual data module and extracted provider/modal callbacks; controlled browser storage/native invoke replies and React sinks; no mounted UI, native filesystem or webview proof.",
  node: process.version, typescript: ts.version,
  sources: Object.fromEntries(sourceFiles.map((file) => [file, createHash("sha256").update(read(file)).digest("hex")])), results,
};
if (output) { mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(report, null, 2) + "\n"); }
console.log(JSON.stringify(report, null, 2));
