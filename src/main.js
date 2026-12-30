/** main.js — action entry, before the tests: compute the selection, expose it as outputs, keep it for post.js. */
"use strict";
const fs = require("fs");
const path = require("path");
const { run } = require("./select");
const { event } = require("./github");

function out(name, value, env = process.env) {
  if (!env.GITHUB_OUTPUT) return;
  const d = `ghadelim_${Date.now()}`;
  fs.appendFileSync(env.GITHUB_OUTPUT, `${name}<<${d}\n${value}\n${d}\n`);
}

function main(env = process.env) {
  const root = env.GITHUB_WORKSPACE || process.cwd();
  const ev = event(env);
  const pr = ev.pull_request;
  const base = env["INPUT_BASE"] || (pr && pr.base.sha) || env.GITHUB_BASE_REF && `origin/${env.GITHUB_BASE_REF}` || "origin/main";
  // actions/checkout gives the PR merge commit, so diff base..HEAD; the event's head sha is kept for the record only.
  const { changed, graph, sel } = run(root, base, "HEAD");
  const head = (pr && pr.head.sha) || env.GITHUB_SHA || "HEAD";
  const state = { repo: env.GITHUB_REPOSITORY, pr: pr ? pr.number : null, base, head, changed, total: graph.tests.length, files: graph.files, sel };
  const file = path.join(env.RUNNER_TEMP || require("os").tmpdir(), "agentmd-select.json");
  fs.writeFileSync(file, JSON.stringify(state));
  if (env.GITHUB_STATE) fs.appendFileSync(env.GITHUB_STATE, `selection=${file}\n`);
  out("mode", sel.mode, env); out("count", String(sel.selected.length), env); out("total", String(graph.tests.length), env);
  out("files", sel.selected.join(" "), env);
  const line = sel.mode === "full" ? `full run: ${sel.reason.join(", ")} changed` : `${sel.selected.length} of ${graph.tests.length} test files can be affected by ${changed.length} changed files`;
  console.log(`agentmd-select: ${line}${sel.zero ? " · NO TEST REACHES THIS CHANGE" : ""}`);
  return state;
}

if (require.main === module) { try { main(); } catch (e) { console.error(`agentmd-select: ${e.message}`); process.exit(0); } } // shadow mode never fails the job
module.exports = { main };
