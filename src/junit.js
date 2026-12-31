/** junit.js — failing test files from JUnit XML (vitest, jest-junit, pytest). No XML dependency: attribute regexes are enough for this shape. */
"use strict";
const fs = require("fs");
const path = require("path");

const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">") : null; };

/** Returns [{ suite, suiteFile, classname, file, name, time, failed }] for every testcase, inside a testsuite or bare (node --test). */
function cases(xml) {
  const out = []; const stack = [];
  const A = String.raw`((?:[^>"]|"[^"]*")*?)`; // attributes: a literal ">" is legal inside a quoted value
  const re = new RegExp(String.raw`<testsuite\b${A}>|<\/testsuite>|<testcase\b${A}(\/>|>([\s\S]*?)<\/testcase>)`, "g");
  for (const m of xml.matchAll(re)) {
    if (m[0].startsWith("<testsuite")) { if (!m[1].trim().endsWith("/")) stack.push({ name: attr(m[1], "name"), file: attr(m[1], "file") }); }
    else if (m[0] === "</testsuite>") stack.pop();
    else {
      const s = stack[stack.length - 1] || {};
      out.push({ suite: s.name, suiteFile: s.file, classname: attr(m[2], "classname"), file: attr(m[2], "file"), name: attr(m[2], "name"),
        time: Number(attr(m[2], "time")) || 0, failed: Boolean(m[4] && /<(failure|error)\b/.test(m[4])) });
    }
  }
  return out;
}

/** Map a failure to a repo-relative file in `fileset`, or null. */
function toFile(f, fileset, root) {
  const cands = [f.file, f.suiteFile, f.suite, f.classname].filter(Boolean);
  for (let c of cands) {
    c = c.replace(/\\/g, "/");
    if (root && c.startsWith(root.replace(/\\/g, "/") + "/")) c = c.slice(root.length + 1);
    c = c.replace(/^(\.\/)+/, "");
    if (fileset.has(c)) return c;
    const rel = [...fileset].find((p) => c.endsWith("/" + p) || c.startsWith(p + " ") || c.startsWith(p + "::"));
    if (rel) return rel;
    if (/^[\w.]+$/.test(c) && c.includes(".")) { // pytest dotted module path
      const p = c.replace(/\./g, "/") + ".py";
      if (fileset.has(p)) return p;
      const hit = [...fileset].find((x) => x.endsWith("/" + p) || x === p);
      if (hit) return hit;
    }
  }
  return null;
}

/** Find JUnit XML files under `dir` (or the file itself). */
function findReports(target) {
  const out = [];
  const st = fs.existsSync(target) && fs.statSync(target);
  if (!st) return out;
  if (st.isFile()) return [target];
  (function rec(d, depth) {
    if (depth > 6) return;
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name === "node_modules" || e.name === ".git" || e.name === "dist" || e.name === ".venv") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) rec(p, depth + 1);
      else if (e.name.endsWith(".xml") && fs.statSync(p).size < 50e6) {
        const head = fs.readFileSync(p, "utf8").slice(0, 4000);
        if (/<testsuites?\b/.test(head)) out.push(p);
      }
    }
  })(target, 0);
  return out;
}

const failures = (xml) => cases(xml).filter((c) => c.failed);

module.exports = { cases, failures, toFile, findReports };
