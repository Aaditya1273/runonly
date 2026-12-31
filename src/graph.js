/**
 * graph.js — file-level dependency graph for JS/TS, Python and Go repos.
 *
 * Walks the checkout, reads every import, builds the reverse graph
 * (file -> files that import it), and marks test files and "global" files
 * (lockfiles, CI config) whose change means every test can be affected.
 * Ported from gtm-data/rts_measure.py, the script behind the 11-repo floor
 * measurement, so the action reports the numbers that measurement promised.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const JS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
const PY = [".py"];
const GO = ".go"; // Go is package-level: every file in a directory depends on its non-test siblings
const SKIP = /(^|\/)(node_modules|\.git|dist|build|out|\.next|coverage|vendor|__pycache__|\.venv|venv|target)(\/|$)/;
const TEST = /(^|\/)(tests?|__tests__|spec|e2e|integration)(\/|$)|\.(test|spec|e2e)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.py$|(^|\/)conftest\.py$|_test\.go$/;
const GLOBAL = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|requirements[^/]*\.txt|pyproject\.toml|setup\.(py|cfg)|tsconfig[^/]*\.json|vitest\.config\.[^/]+|jest\.config\.[^/]+|pytest\.ini|tox\.ini|\.github\/workflows\/.*|Dockerfile[^/]*|turbo\.json|nx\.json|babel\.config\.[^/]+|\.eslintrc[^/]*|\.env[^/]*|go\.mod|go\.sum|go\.work(\.sum)?)$/;
const IMP_JS = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const IMP_PY_FROM = /^\s*from\s+(\.+)?([\w.]*)\s+import\s+\(?([^\n)]*)/gm;
const IMP_PY = /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm;
const IMP_GO = /^import\s*(?:\(([^)]*)\)|(?:\w+\s+|\.\s+|_\s+)?"([^"]+)")/gm;

const isJs = (p) => JS.some((e) => p.endsWith(e));
const isGo = (p) => p.endsWith(GO) && !/(^|\/)testdata\//.test(p);
const isCode = (p) => isJs(p) || p.endsWith(".py") || isGo(p);

function walk(root) {
  const files = [];
  const pkgmap = new Map(); // workspace package name -> dir
  const pkgdirs = new Set();
  const gomods = []; // [module path, dir], longest path first
  const pyroots = new Set([""]); // dirs a Python import path can start from: the repo, package manifests, src-style dirs
  (function rec(dir) {
    const rel = path.relative(root, dir).split(path.sep).join("/");
    if (rel && SKIP.test(rel + "/")) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (ents.some((e) => e.name === "package.json")) {
      pkgdirs.add(rel);
      try {
        const n = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).name;
        if (n) pkgmap.set(n, rel);
      } catch { /* unreadable manifest: still a package dir */ }
    }
    if (ents.some((e) => e.name === "pyproject.toml" || e.name === "setup.py" || e.name === "setup.cfg")) pyroots.add(rel);
    if (ents.some((e) => e.name === "go.mod")) {
      const m = /^module\s+(\S+)/m.exec(fs.readFileSync(path.join(dir, "go.mod"), "utf8"));
      if (m) gomods.push([m[1], rel]);
    }
    for (const e of ents) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) rec(path.join(dir, e.name));
      else if (isCode(p)) files.push(p);
    }
  })(root);
  gomods.sort((a, b) => b[0].length - a[0].length);
  return { files, pkgmap, pkgdirs, gomods, pyroots };
}

function buildGraph(root) {
  const { files, pkgmap, pkgdirs, gomods, pyroots } = walk(root);
  const fileset = new Set(files);
  for (const p of files) {
    if (!p.endsWith(".py")) continue;
    const parts = p.split("/");
    for (let i = 0; i < parts.length - 1; i++) {
      if (i === 0 || ["src", "lib", "python", "backend"].includes(parts[i])) pyroots.add(parts.slice(0, i + 1).join("/"));
    }
  }
  const norm = (p) => path.posix.normalize(p).replace(/^(\.\/)+/, "");

  function resolveJs(src, spec) {
    let cands = [];
    if (spec.startsWith(".")) cands = [norm(path.posix.join(path.posix.dirname(src), spec))];
    else {
      for (const [name, dir] of pkgmap) {
        if (spec === name || spec.startsWith(name + "/")) {
          const rest = spec.slice(name.length).replace(/^\/+/, "");
          cands = rest ? [`${dir}/${rest}`, `${dir}/src/${rest}`] : [`${dir}/src/index`, `${dir}/index`];
          break;
        }
      }
      if (!cands.length) {
        const m = /^[@~]\/?(.*)$/.exec(spec);
        if (m) cands = [`src/${m[1]}`, m[1]];
        else {
          const parts = src.split("/");
          for (let i = parts.length - 1; i > 0; i--) {
            const base = parts.slice(0, i).join("/");
            if (pkgdirs.has(base)) { cands.push(`${base}/src/${spec}`, `${base}/${spec}`); break; }
          }
          cands.push(`src/${spec}`, spec);
        }
      }
    }
    for (let b of cands) {
      b = b.replace(/^(\.\/)+/, "");
      if (!fileset.has(b)) b = b.replace(/\.(js|mjs|cjs)$/, "");
      for (const e of ["", ...JS, ...JS.map((x) => "/index" + x)]) {
        const c = (b + e).replace(/^\/+/, "");
        if (fileset.has(c)) return c;
      }
    }
    return null;
  }

  function resolvePy(src, mod, level = 0) {
    if (level) {
      let base = src.includes("/") ? src.slice(0, src.lastIndexOf("/")) : "";
      for (let i = 1; i < level; i++) base = base.includes("/") ? base.slice(0, base.lastIndexOf("/")) : "";
      const p = mod ? (base ? base + "/" : "") + mod.replace(/\./g, "/") : base;
      for (const c of [p + ".py", p + "/__init__.py"]) if (fileset.has(c)) return c;
      return null;
    }
    const rel = mod.replace(/\./g, "/");
    for (const r of pyroots) {
      const p = (r ? r + "/" : "") + rel;
      for (const c of [p + ".py", p + "/__init__.py"]) if (fileset.has(c)) return c;
    }
    return null;
  }

  const godirs = new Map(); // dir -> non-test .go files (the package)
  for (const p of files) if (isGo(p) && !p.endsWith("_test.go")) { const d = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ""; (godirs.get(d) || godirs.set(d, []).get(d)).push(p); }
  function resolveGo(spec) {
    for (const [mod, dir] of gomods) {
      if (spec === mod || spec.startsWith(mod + "/")) {
        const rest = spec.slice(mod.length).replace(/^\/+/, "");
        return godirs.get(dir && rest ? `${dir}/${rest}` : dir || rest) || null;
      }
    }
    return null;
  }

  const rev = new Map(); // file -> Set(files importing it)
  const add = (to, from) => { if (to && to !== from) (rev.get(to) || rev.set(to, new Set()).get(to)).add(from); };
  for (const p of files) {
    let t;
    try { t = fs.readFileSync(path.join(root, p), "utf8"); } catch { continue; }
    if (isJs(p)) {
      for (const m of t.matchAll(IMP_JS)) add(resolveJs(p, m[1] || m[2] || m[3]), p);
    } else if (isGo(p)) {
      const d = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
      for (const f of godirs.get(d) || []) add(f, p); // same package: siblings compile together
      for (const m of t.matchAll(IMP_GO)) {
        const specs = m[2] ? [m[2]] : [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
        for (const s of specs) for (const f of resolveGo(s) || []) add(f, p);
      }
    } else {
      for (const m of t.matchAll(IMP_PY_FROM)) {
        const level = (m[1] || "").length;
        add(resolvePy(p, m[2], level), p);
        for (const name of m[3].split(",").map((x) => x.trim().split(/\s+as\s+/)[0]).filter((x) => /^\w+$/.test(x))) {
          add(resolvePy(p, m[2] ? `${m[2]}.${name}` : name, level), p); // `from pkg import sub` names a module too
        }
      }
      for (const m of t.matchAll(IMP_PY)) for (const mod of m[1].split(/\s*,\s*/)) add(resolvePy(p, mod), p);
    }
  }
  const tests = files.filter((p) => TEST.test(p));
  return { files, fileset, rev, tests, testset: new Set(tests), pkgdirs: [...pkgdirs, ...godirs.keys(), ...pyroots].filter(Boolean) };
}

/** The nearest package directory above `file` (a dir with package.json, or a Go package dir), or null at the repo root. */
function packageOf(graph, file) {
  let d = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  while (d) {
    if (graph.pkgdirs.includes(d)) return d;
    d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "";
  }
  return null;
}

/**
 * Which test files can the changed files break?
 * mode: "full" (a global file changed: run everything), "none" (no code changed:
 * docs only), or "select". zero = code changed and no test reaches it.
 */
function select(graph, changed) {
  const globals = changed.filter((c) => GLOBAL.test(c));
  const code = changed.filter((c) => graph.fileset.has(c));
  if (globals.length) return { mode: "full", reason: globals, selected: graph.tests.slice(), zero: false, code };
  if (!code.length) return { mode: "none", reason: [], selected: [], zero: false, code };
  const seen = new Set(code); const stack = [...code];
  while (stack.length) {
    const x = stack.pop();
    for (const y of graph.rev.get(x) || []) if (!seen.has(y)) { seen.add(y); stack.push(y); }
  }
  let unreached = code.filter((c) => !graph.testset.has(c) && ![...seen].some((s) => graph.testset.has(s) && reaches(graph, c, s)));
  // A source file no test imports: run every test of its package (what turbo/nx would do). Still unreached when it has no package, or the package has no tests.
  const fallback = new Set();
  unreached = unreached.filter((c) => {
    const pkg = packageOf(graph, c);
    const own = pkg ? graph.tests.filter((t) => t.startsWith(pkg + "/")) : [];
    for (const t of own) fallback.add(t);
    return own.length === 0;
  });
  const selected = graph.tests.filter((t) => seen.has(t) || fallback.has(t));
  return { mode: "select", reason: [], selected, zero: selected.length === 0, code, unreached, fallback: [...fallback].filter((t) => !seen.has(t)) };
}

// ponytail: per-file reachability recomputed for the "unreached" list; fine for PR-sized change sets.
function reaches(graph, from, to) {
  const seen = new Set([from]); const stack = [from];
  while (stack.length) {
    const x = stack.pop();
    if (x === to) return true;
    for (const y of graph.rev.get(x) || []) if (!seen.has(y)) { seen.add(y); stack.push(y); }
  }
  return false;
}

module.exports = { buildGraph, select, packageOf, TEST, GLOBAL };
