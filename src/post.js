/** post.js — action exit, after the tests: read the full run's JUnit results, check parity, write the record, comment on the PR. */
"use strict";
const fs = require("fs");
const path = require("path");
const { cases, toFile, findReports } = require("./junit");
const { buildRecord, comment } = require("./record");
const { upsertComment } = require("./github");

async function post(env = process.env, fetchImpl) {
  const file = env.STATE_selection;
  if (!file || !fs.existsSync(file)) return console.log("agentmd-select: no selection from main step, nothing to check");
  const st = JSON.parse(fs.readFileSync(file, "utf8"));
  const root = env.GITHUB_WORKSPACE || process.cwd();
  const fileset = new Set(st.files);
  const reports = findReports(env["INPUT_RESULTS"] && env["INPUT_RESULTS"] !== "auto" ? path.resolve(root, env["INPUT_RESULTS"]) : root);
  const failed = [], unmatched = [];
  const seconds = { total: 0, selected: 0 };
  const selected = new Set(st.sel.selected);
  const fileOf = new Map(); // testcase identity -> file, so a file with many cases is mapped once
  for (const r of reports) for (const c of cases(fs.readFileSync(r, "utf8"))) {
    const key = [c.file, c.suiteFile, c.suite, c.classname].join("\0");
    if (!fileOf.has(key)) fileOf.set(key, toFile(c, fileset, root));
    const m = fileOf.get(key);
    seconds.total += c.time;
    if (m && selected.has(m)) seconds.selected += c.time;
    if (c.failed) (m ? failed : unmatched).push(m || c.suite || c.classname || c.name);
  }
  const rec = buildRecord({ repo: st.repo, pr: st.pr, base: st.base, head: st.head, changed: st.changed, sel: st.sel, total: st.total, run: st.run, seconds, failed, unmatched: [...new Set(unmatched)], reports: reports.map((r) => path.relative(root, r)) });
  fs.writeFileSync(path.join(path.dirname(file), "agentmd-select-record.json"), JSON.stringify(rec, null, 1));
  const body = comment(rec);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, body + "\n");
  const token = env["INPUT_GITHUB-TOKEN"] || env.GITHUB_TOKEN;
  if (st.pr && token && env["INPUT_COMMENT"] !== "false") await upsertComment({ token, repo: st.repo, pr: st.pr, body, fetchImpl });
  const verdict = rec.run === "enforce" ? `ran ${rec.selected_count} of ${rec.total_tests} test files` : rec.missed.length ? `PARITY BROKEN, ${rec.missed.length} failing file(s) outside selection` : "parity holds";
  console.log(`agentmd-select: ${verdict} · ${reports.length} report(s) · record ${rec.digest.slice(0, 16)}`);
  return rec;
}

if (require.main === module) post().catch((e) => { console.error(`agentmd-select: ${e.message}`); process.exit(0); });
module.exports = { post };
