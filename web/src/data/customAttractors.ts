import type { SceneSpec } from "../types";
import { createDefaultCameraProgram } from "../camera/migrate";

// A user-defined attractor is pure data: three derivative equations (math
// strings over x,y,z,t + named params), parameter defaults, seeds, and
// integration settings. Safe to store, export, and share — there is no code.

export interface AttractorParam {
  name: string;
  default: number;
  min?: number;
  max?: number;
}

export interface AttractorDef {
  schema: 1;
  id: string; // "local/<slug>" | "<author>/<slug>"
  name: string;
  author?: string;
  description?: string;
  equations: { dx: string; dy: string; dz: string };
  params: AttractorParam[];
  seeds: { x: [number, number, number] }[];
  integrator: { dt: number; steps: number; discardInitial?: number; maxRadius?: number };
  license?: string;
  version?: number;
  /** Provenance, set by the app — not persisted in shared manifests. */
  source?: "local" | "community" | "template";
}

export const ATTRACTOR_SCHEMA = 1 as const;

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "attractor"
  );
}

export function blankAttractor(): AttractorDef {
  return {
    schema: ATTRACTOR_SCHEMA,
    id: `local/${slugify("untitled")}-${Date.now().toString(36)}`,
    name: "Untitled",
    equations: { dx: "sigma*(y - x)", dy: "x*(rho - z) - y", dz: "x*y - beta*z" },
    params: [
      { name: "sigma", default: 10, min: 0, max: 30 },
      { name: "rho", default: 28, min: 0, max: 60 },
      { name: "beta", default: 2.667, min: 0, max: 8 },
    ],
    seeds: [{ x: [0.1, 0, 0] }, { x: [0.1001, 0, 0] }],
    integrator: { dt: 0.01, steps: 12000, discardInitial: 1000, maxRadius: 1000 },
    source: "local",
  };
}

/** Starter templates shown in the modal — teach the syntax by editing. */
export const ATTRACTOR_TEMPLATES: AttractorDef[] = [
  {
    schema: 1,
    id: "template/lorenz",
    name: "Lorenz",
    description: "The classic butterfly.",
    equations: { dx: "sigma*(y - x)", dy: "x*(rho - z) - y", dz: "x*y - beta*z" },
    params: [
      { name: "sigma", default: 10, min: 0, max: 30 },
      { name: "rho", default: 28, min: 0, max: 60 },
      { name: "beta", default: 2.667, min: 0, max: 8 },
    ],
    seeds: [{ x: [0.1, 0, 0] }, { x: [0.1001, 0, 0] }],
    integrator: { dt: 0.01, steps: 12000, discardInitial: 1000, maxRadius: 1000 },
    source: "template",
  },
  {
    schema: 1,
    id: "template/thomas",
    name: "Thomas (cyclic)",
    description: "Cyclically symmetric, uses sin().",
    equations: { dx: "sin(y) - b*x", dy: "sin(z) - b*y", dz: "sin(x) - b*z" },
    params: [{ name: "b", default: 0.208186, min: 0, max: 0.4 }],
    seeds: [{ x: [1.1, 1.1, -0.01] }],
    integrator: { dt: 0.02, steps: 14000, discardInitial: 1500, maxRadius: 1000 },
    source: "template",
  },
  {
    schema: 1,
    id: "template/halvorsen",
    name: "Halvorsen",
    description: "Cyclically symmetric, quadratic.",
    equations: {
      dx: "-a*x - 4*y - 4*z - y^2",
      dy: "-a*y - 4*z - 4*x - z^2",
      dz: "-a*z - 4*x - 4*y - x^2",
    },
    params: [{ name: "a", default: 1.4, min: 0.5, max: 3 }],
    seeds: [{ x: [-1.48, -1.51, 2.04] }],
    integrator: { dt: 0.005, steps: 10000, discardInitial: 800, maxRadius: 200 },
    source: "template",
  },
  {
    schema: 1,
    id: "template/dadras",
    name: "Dadras",
    description: "Multi-scroll.",
    equations: { dx: "y - a*x + b*y*z", dy: "c*y - x*z + z", dz: "d*x*y - h*z" },
    params: [
      { name: "a", default: 3, min: 1, max: 5 },
      { name: "b", default: 2.7, min: 1, max: 4 },
      { name: "c", default: 1.7, min: 1, max: 3 },
      { name: "d", default: 2, min: 1, max: 4 },
      { name: "h", default: 9, min: 5, max: 12 },
    ],
    seeds: [{ x: [1.1, 2.1, -2] }],
    integrator: { dt: 0.01, steps: 12000, discardInitial: 1000, maxRadius: 1000 },
    source: "template",
  },
];

/** Build a runnable SceneSpec from a manifest (+ optional live param values). */
export function buildCustomScene(
  def: AttractorDef,
  paramValues?: Record<string, number>
): SceneSpec {
  const params: Record<string, number> = {};
  for (const p of def.params) params[p.name] = paramValues?.[p.name] ?? p.default;

  const camera = createDefaultCameraProgram();
  camera.mode = "chase";

  const scene = {
    id: def.id,
    system: "custom",
    params,
    custom: { equations: { ...def.equations } },
    initial_seeds: def.seeds.map((s, i) => ({ x: s.x, color_index: i })),
    integrator: {
      dt: def.integrator.dt,
      steps: def.integrator.steps,
      discard_initial: def.integrator.discardInitial ?? 0,
      max_radius: def.integrator.maxRadius ?? 1000,
    },
    view: {
      mode: "mode3d",
      plane: null,
      camera: { theta: 0.8, phi: 0.9, r: 25 },
      palette: "prism",
      background: "dark",
      point_size: 1,
      render_style: "line",
    },
    random_seed: 1,
    camera,
  };
  return scene as unknown as SceneSpec;
}

/** The exact payload `validate_attractor` (and the integrator) expect. */
export function validationInput(def: AttractorDef, paramValues?: Record<string, number>) {
  const params: Record<string, number> = {};
  for (const p of def.params) params[p.name] = paramValues?.[p.name] ?? p.default;
  return JSON.stringify({ equations: def.equations, params });
}

// --- local library (localStorage) ------------------------------------------

const STORAGE_KEY = "phase-space.attractors";

export function loadUserAttractors(): AttractorDef[] {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw === null ? [] : parseAttractorLibrary(raw);
}

export function saveUserAttractors(list: AttractorDef[]): void {
  // Callers must not update saved state or confirm success until this succeeds.
  localStorage.setItem(STORAGE_KEY, JSON.stringify(validateAttractorLibrary(list)));
}

/** Validate persisted/project libraries through the same import boundary. */
export function parseAttractorLibrary(json: string): AttractorDef[] {
  return validateAttractorLibrary(JSON.parse(json));
}

function validateAttractorLibrary(value: unknown): AttractorDef[] {
  if (!Array.isArray(value)) throw new Error("Not an attractor library");
  return value.map((def) => parseManifest(JSON.stringify(def)));
}

export interface AttractorLibraryPersistence {
  load: () => AttractorDef[] | Promise<AttractorDef[]>;
  save: (list: AttractorDef[]) => void | Promise<void>;
}

/**
 * One ordered read/modify/commit stream, shared across viewer mounts. A rejected load
 * never becomes an empty library, and a rejected write never advances the
 * committed snapshot. Later queued edits use the last durable revision.
 */
export function createAttractorLibraryStore(persistence: AttractorLibraryPersistence) {
  let committed: AttractorDef[] | null = null;
  let loading: Promise<AttractorDef[]> | null = null;
  let queue: Promise<void> = Promise.resolve();
  const copy = (list: AttractorDef[]) => validateAttractorLibrary(list);

  const ensureLoaded = async (): Promise<AttractorDef[]> => {
    if (committed !== null) return committed;
    if (!loading) {
      loading = Promise.resolve().then(() => persistence.load()).then((list) => {
        committed = copy(list);
        return committed;
      }).catch((error) => {
        loading = null;
        throw error;
      });
    }
    return loading;
  };

  const update = (change: (list: AttractorDef[]) => AttractorDef[]): Promise<AttractorDef[]> => {
    const operation = queue.then(async () => {
      const next = copy(change(copy(await ensureLoaded())));
      await persistence.save(copy(next));
      committed = next;
      return copy(next);
    });
    // A failed edit is returned to its caller without poisoning future retry.
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  };

  return {
    load: (): Promise<AttractorDef[]> => queue.then(async () => copy(await ensureLoaded())),
    update,
  };
}

export function upsertAttractorList(list: AttractorDef[], def: AttractorDef): AttractorDef[] {
  const next = [...list];
  const i = list.findIndex((d) => d.id === def.id);
  const clean = { ...def, source: "local" as const };
  if (i >= 0) next[i] = clean;
  else next.push(clean);
  return next;
}

export function deleteAttractorFromList(list: AttractorDef[], id: string): AttractorDef[] {
  return list.filter((d) => d.id !== id);
}

export function upsertUserAttractor(def: AttractorDef): AttractorDef[] {
  const list = upsertAttractorList(loadUserAttractors(), def);
  saveUserAttractors(list);
  return list;
}

export function deleteUserAttractor(id: string): AttractorDef[] {
  const list = deleteAttractorFromList(loadUserAttractors(), id);
  saveUserAttractors(list);
  return list;
}

// --- sharing (export / import / URL) ---------------------------------------

/** Strip provenance/transient fields for a clean shareable manifest. */
export function toManifest(def: AttractorDef): Omit<AttractorDef, "source"> {
  const { source: _source, ...rest } = def;
  return { ...rest, schema: ATTRACTOR_SCHEMA };
}

export function exportJSON(def: AttractorDef): string {
  return JSON.stringify(toManifest(def), null, 2);
}

function validateManifest(value: unknown): asserts value is AttractorDef {
  const object = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === "object" && !Array.isArray(v);
  const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
  const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const integer = (v: unknown): v is number => finite(v) && Number.isSafeInteger(v);
  const check = (valid: boolean, field: string) => {
    if (!valid) throw new Error(`Not an attractor manifest: invalid ${field}`);
  };

  if (!object(value)) throw new Error("Not an attractor manifest");
  check(value.schema === ATTRACTOR_SCHEMA, "schema");
  check(text(value.id), "id");
  check(text(value.name), "name");
  for (const field of ["author", "description", "license"] as const) {
    check(value[field] === undefined || typeof value[field] === "string", field);
  }
  check(value.version === undefined || (integer(value.version) && value.version > 0), "version");

  const equations = value.equations;
  check(object(equations) && ["dx", "dy", "dz"].every((key) => text(equations[key])), "equations");
  check(Array.isArray(value.params), "params");
  if (Array.isArray(value.params)) {
    for (const param of value.params) {
      check(object(param) && text(param.name) && finite(param.default), "parameter");
      if (!object(param)) continue;
      check(param.min === undefined || finite(param.min), "parameter minimum");
      check(param.max === undefined || finite(param.max), "parameter maximum");
      check(!finite(param.min) || !finite(param.max) || param.min <= param.max, "parameter range");
    }
  }
  check(Array.isArray(value.seeds) && value.seeds.length > 0, "seeds");
  if (Array.isArray(value.seeds)) {
    for (const seed of value.seeds) {
      check(object(seed) && Array.isArray(seed.x) && seed.x.length === 3 && seed.x.every(finite), "seed coordinates");
    }
  }
  const integrator = value.integrator;
  check(object(integrator), "integrator");
  if (object(integrator)) {
    check(finite(integrator.dt) && integrator.dt > 0, "dt");
    check(integer(integrator.steps) && integrator.steps > 0, "steps");
    check(integrator.discardInitial === undefined || (integer(integrator.discardInitial) && integrator.discardInitial >= 0), "discardInitial");
    check(integrator.maxRadius === undefined || (finite(integrator.maxRadius) && integrator.maxRadius > 0), "maxRadius");
  }
}

export function parseManifest(json: string): AttractorDef {
  const obj: unknown = JSON.parse(json);
  validateManifest(obj);
  return { ...obj, schema: ATTRACTOR_SCHEMA, source: "local" };
}

export function encodeToHash(def: AttractorDef): string {
  return "#attractor=" + encodeURIComponent(btoa(JSON.stringify(toManifest(def))));
}

export function decodeFromHash(hash: string): AttractorDef | null {
  const m = /[#&]attractor=([^&]+)/.exec(hash);
  if (!m) return null;
  try {
    return parseManifest(atob(decodeURIComponent(m[1])));
  } catch {
    return null;
  }
}
