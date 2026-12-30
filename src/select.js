/** select.js — one call: changed files between two commits -> selection. Shared by the action and the CLI. */
"use strict";
const { spawnSync } = require("child_process");
const { buildGraph, select } = require("./graph");

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(r.stderr).trim()}`);
  return r.stdout;
}

/** Files changed from `base` to `head`. Fetches `base` shallowly when the checkout lacks it. */
function changedFiles(root, base, head = "HEAD") {
  try { git(root, ["cat-file", "-e", `${base}^{commit}`]); }
  catch { spawnSync("git", ["fetch", "-q", "--depth=1", "origin", base], { cwd: root }); }
  let out;
  try { out = git(root, ["diff", "--name-only", `${base}...${head}`]); }
  catch { out = git(root, ["diff", "--name-only", base, head]); } // shallow clone: no merge base
  return out.split("\n").map((s) => s.trim()).filter(Boolean);
}

function run(root, base, head) {
  const changed = changedFiles(root, base, head);
  const graph = buildGraph(root);
  return { changed, graph, sel: select(graph, changed) };
}

module.exports = { run, changedFiles, buildGraph, select };
