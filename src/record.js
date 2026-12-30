/** record.js — the parity record and the PR comment built from a selection and the full run's failures. */
"use strict";
const crypto = require("crypto");

const pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}%` : "n/a");

function buildRecord({ repo, pr, base, head, changed, sel, total, failed, unmatched, reports }) {
  const failedFiles = [...new Set(failed)];
  const missed = sel.mode === "select" ? failedFiles.filter((f) => !sel.selected.includes(f)) : [];
  const rec = {
    version: 1, repo, pr, base, head, at: new Date().toISOString(),
    mode: sel.mode, reason: sel.reason, changed, code: sel.code,
    total_tests: total, selected_count: sel.selected.length, selected: sel.selected,
    zero: sel.zero, unreached: sel.unreached || [],
    reports: reports || [], failed: failedFiles, missed, unmatched: unmatched || [],
  };
  rec.digest = crypto.createHash("sha256").update(JSON.stringify({ ...rec, digest: undefined })).digest("hex");
  return rec;
}

const MARKER = "<!-- agentmd-select -->";

function comment(rec) {
  const L = [MARKER, "### Test selection · shadow mode", ""];
  L.push("| | |", "|---|---|");
  L.push(`| Changed files | ${rec.changed.length} (${rec.code.length} code) |`);
  L.push(`| Test files in repo | ${rec.total_tests} |`);
  if (rec.mode === "full") L.push(`| Would run | **all ${rec.total_tests}** |`);
  else L.push(`| Would run | **${rec.selected_count}** (${pct(rec.selected_count, rec.total_tests)}) |`, `| Would skip | ${pct(rec.total_tests - rec.selected_count, rec.total_tests)} |`);
  L.push("");
  if (rec.mode === "full") L.push(`Full run kept: ${rec.reason.join(", ")} changed. Every test can be affected.`);
  if (rec.mode === "none") L.push("No code changed. No test can be affected.");
  if (rec.zero) L.push(`**No test reaches this change.** ${rec.code.join(", ")}`);
  else if (rec.unreached.length) L.push(`No test reaches: ${rec.unreached.join(", ")}`);
  L.push("");
  if (!rec.reports.length) L.push("No JUnit results found, so parity could not be checked. Add a JUnit reporter (vitest `--reporter=junit`, jest-junit, pytest `--junitxml`).");
  else if (!rec.failed.length && !rec.unmatched.length) L.push(`Full run: no failing test files. Parity holds.`);
  else {
    const inside = rec.failed.length - rec.missed.length;
    L.push(rec.missed.length
      ? `**Parity broken:** ${rec.missed.length} failing test file${rec.missed.length > 1 ? "s" : ""} outside the selection: ${rec.missed.join(", ")}`
      : `Full run: ${rec.failed.length} failing test file${rec.failed.length > 1 ? "s" : ""}, ${inside} of ${rec.failed.length} inside the selection. Parity holds.`);
    // Every test the diff can reach through imports is already in the selection, so a failure outside it is one of two things.
    if (rec.missed.length) L.push("No import path leads from the changed files to these, so either the test is flaky or it depends on something the import graph does not see (dynamic import, fixture, generated code, database state). If the same file also fails on the base branch, it is a flake and parity holds.");
    if (rec.unmatched.length) L.push(`${rec.unmatched.length} failing suite${rec.unmatched.length > 1 ? "s" : ""} could not be mapped to a file: ${rec.unmatched.slice(0, 5).join(", ")}`);
  }
  if (rec.mode === "select" && rec.selected.length) {
    L.push("", `<details><summary>${rec.selected.length} test files the selection would run</summary>`, "", ...rec.selected.map((s) => `- \`${s}\``), "", "</details>");
  }
  L.push("", `Record \`${rec.digest.slice(0, 16)}\` · shadow mode: nothing was skipped in this run.`);
  return L.join("\n");
}

module.exports = { buildRecord, comment, MARKER };
