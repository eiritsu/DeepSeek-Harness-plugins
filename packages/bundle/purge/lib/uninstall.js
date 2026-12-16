import fs, { promises as fsp } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "./core.js";
import * as hostctl from "./host.js";
import { clearDrillGrant } from "./drill-grant.js";

const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const PURGE_PKG_NAMES = ["@deepseek-ai/dsh-purge", "dsh-purge"];

export function wasApplied(state) {
  if (!state) return false;
  if (state.has_backup) return true;
  return Number(state.patches_applied) > 0;
}

export function shouldDeletePluginTree(dir, dshHome = core.findDshHome()) {
  if (!dir) return false;
  let real;
  try {
    real = fs.realpathSync(dir);
  } catch {
    real = path.resolve(dir);
  }
  const n = real.replace(/[/\\]+/g, "/").toLowerCase();
  if (n.includes("/node_modules/@deepseek-ai/dsh-purge") || n.includes("/node_modules/dsh-purge")) {
    return true;
  }
  let home;
  try {
    home = fs.realpathSync(dshHome);
  } catch {
    home = path.resolve(dshHome);
  }
  const homeN = home.replace(/[/\\]+/g, "/").toLowerCase();
  return n.startsWith(`${homeN}/profiles/`);
}

function isPurgePackageItem(item) {
  if (typeof item === "string") {
    return PURGE_PKG_NAMES.some((n) => item === n || item.startsWith(`${n}@`));
  }
  const id = item && (item.id || item.name);
  return PURGE_PKG_NAMES.includes(id);
}

export function stripPluginFromPackage(pkg) {
  if (!pkg || typeof pkg !== "object") return false;
  let changed = false;
  for (const key of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    if (!pkg[key]) continue;
    for (const pkgName of PURGE_PKG_NAMES) {
      if (Object.prototype.hasOwnProperty.call(pkg[key], pkgName)) {
        delete pkg[key][pkgName];
        changed = true;
      }
    }
  }
  for (const key of ["bundles", "plugins"]) {
    if (!Array.isArray(pkg[key])) continue;
    const next = pkg[key].filter((item) => !isPurgePackageItem(item));
    if (next.length !== pkg[key].length) {
      pkg[key] = next;
      changed = true;
    }
  }
  return changed;
}

function readJson(fp) {
  try {
    return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(fp, value) {
  fs.writeFileSync(fp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function pkgMentionsPurge(pkg) {
  if (!pkg) return false;
  for (const pkgName of PURGE_PKG_NAMES) {
    if (pkg.dependencies?.[pkgName] || pkg.devDependencies?.[pkgName]) return true;
  }
  for (const key of ["bundles", "plugins"]) {
    if (!Array.isArray(pkg[key])) continue;
    if (pkg[key].some(isPurgePackageItem)) return true;
  }
  return false;
}

function installedModulePath(profileDir) {
  const candidates = [
    path.join(profileDir, "node_modules", "@deepseek-ai", "dsh-purge"),
    path.join(profileDir, "node_modules", "dsh-purge"),
  ];
  return candidates.find((fp) => fs.existsSync(fp)) || "";
}

export function listInstalledProfiles(dshHome = core.findDshHome()) {
  const root = path.join(dshHome, "profiles");
  if (!fs.existsSync(root)) return [];
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const dir = path.join(root, name);
    const pkgPath = path.join(dir, "package.json");
    const pkg = readJson(pkgPath);
    const modPath = installedModulePath(dir);
    if (!pkgMentionsPurge(pkg) && !modPath) continue;
    const spec =
      pkg?.dependencies?.["@deepseek-ai/dsh-purge"]
      || pkg?.dependencies?.["dsh-purge"]
      || pkg?.devDependencies?.["@deepseek-ai/dsh-purge"]
      || pkg?.devDependencies?.["dsh-purge"]
      || "";
    out.push({ name, dir, spec: String(spec || ""), pkgPath, hasModule: Boolean(modPath), modPath });
  }
  return out;
}

async function unlinkIfExists(fp) {
  try {
    await fsp.unlink(fp);
    return true;
  } catch (e) {
    if (e && e.code === "ENOENT") return false;
    throw e;
  }
}

async function removeOverride(dshHome) {
  const fp = core.findOverrideFile(dshHome);
  const ok = await unlinkIfExists(fp);
  return { path: fp, removed: ok };
}

function collectCleanupDirs(profiles, dshHome) {
  const seen = new Set();
  const cleanup = [];
  const remember = (dir) => {
    if (!dir) return;
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      real = path.resolve(dir);
    }
    const key = real.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    cleanup.push(real);
  };

  for (const p of profiles) {
    for (const nm of [
      path.join(p.dir, "node_modules", "@deepseek-ai", "dsh-purge"),
      path.join(p.dir, "node_modules", "dsh-purge"),
    ]) {
      if (!fs.existsSync(nm)) continue;
      let real;
      try {
        real = fs.realpathSync(nm);
      } catch {
        real = path.resolve(nm);
      }
      if (shouldDeletePluginTree(real, dshHome)) remember(real);
      if (path.resolve(nm).toLowerCase() !== real.toLowerCase()) remember(nm);
    }
  }

  remember(path.join(dshHome, "dsh-purge"));
  if (shouldDeletePluginTree(PLUGIN_ROOT, dshHome)) remember(PLUGIN_ROOT);

  return cleanup;
}

function unregisterProfiles(profiles) {
  const stripped = [];
  const errors = [];
  for (const p of profiles) {
    try {
      const pkg = readJson(p.pkgPath) || {};
      if (stripPluginFromPackage(pkg)) {
        writeJson(p.pkgPath, pkg);
        stripped.push(p.name);
      }
    } catch (e) {
      errors.push({ profile: p.name, error: String(e && e.message ? e.message : e) });
    }
  }
  return { stripped, errors };
}

export async function uninstallPurge() {
  const state = await core.gatherState();
  const applied = wasApplied(state);
  const dshHome = state.dsh_home || core.findDshHome();
  const report = {
    ok: true,
    applied,
    reverted: false,
    needRestart: true,
    patches: null,
    flash: null,
    override: null,
    profiles: [],
    cleanup: [],
    errors: [],
  };

  try {
    if (state.ai_base) {
      report.patches = await core.revertAll(state.ai_base);
      if (applied) report.reverted = true;
    }
  } catch (e) {
    report.errors.push(`revert patches: ${e.message || e}`);
  }
  if (applied && (report.patches?.errors?.length || report.errors.some((e) => /^revert patches:/.test(e)))) {
    report.ok = false;
    report.needRestart = false;
    report.cleanup = [];
    return report;
  }

  try {
    report.flash = core.revertCmdFlash(state.ai_base, dshHome);
  } catch (e) {
    report.errors.push(`revert flash: ${e.message || e}`);
  }

  try {
    report.override = await removeOverride(dshHome);
  } catch (e) {
    report.errors.push(`remove override: ${e.message || e}`);
  }

  const profiles = listInstalledProfiles(dshHome);
  report.profiles = profiles.map((p) => p.name);
  const unreg = unregisterProfiles(profiles);
  report.stripped = unreg.stripped;
  report.errors.push(...unreg.errors.map((x) => `${x.profile}: ${x.error}`));
  if (unreg.errors.length) {
    report.ok = false;
    report.needRestart = false;
    report.cleanup = [];
    report.drillGrantCleared = false;
    return report;
  }

  try {
    report.drillGrantCleared = clearDrillGrant(dshHome);
  } catch (e) {
    report.ok = false;
    report.needRestart = false;
    report.cleanup = [];
    report.errors.push(`clear drill grant: ${e.message || e}`);
    return report;
  }

  report.cleanup = collectCleanupDirs(profiles, dshHome);
  return report;
}

export function scheduleCleanupRestart(opts = {}) {
  hostctl.scheduleCleanupRestart(opts);
}
