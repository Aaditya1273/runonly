/** record.js — the parity record and the PR comment built from a selection and the full run's results. */
"use strict";
const crypto = require("crypto");

const pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}%` : "n/a");
const dur = (s) => (s >= 90 ? `${(s / 60).toFixed(1)} min` : `${s.toFixed(1)} s`);

/**
 * `run` is the mode the action ran in: "shadow" (everything ran, the selection is compared against the full run)
 * or "enforce" (only the selection ran). `seconds` is testcase time from the JUnit reports: total, and inside the selection.
 */
function buildRecord({ repo, pr, base, head, changed, sel, total, run = "shadow", seconds, failed, unmatched, reports }) {
  const failedFiles = [...new Set(failed)];
  const missed = run === "shadow" && sel.mode === "select" ? failedFiles.filter((f) => !sel.selected.includes(f)) : [];
  const sec = { total: 0, selected: 0, ...(seconds || {}) };
  const rec = {
    version: 2, repo, pr, base, head, at: new Date().toISOString(), run,
    mode: sel.mode, reason: sel.reason, changed, code: sel.code,
    total_tests: total, selected_count: sel.selected.length, selected: sel.selected,
    zero: sel.zero, unreached: sel.unreached || [], fallback: sel.fallback || [],
    reports: reports || [], failed: failedFiles, missed, unmatched: unmatched || [],
    seconds_total: +sec.total.toFixed(3), seconds_selected: +sec.selected.toFixed(3),
    // shadow: the time the skipped files took in this very run. enforce: only the selection ran, so the saving comes from the shadow baseline.
    seconds_saved: run === "shadow" && sel.mode === "select" ? +(sec.total - sec.selected).toFixed(3) : null,
  };
  rec.digest = crypto.createHash("sha256").update(JSON.stringify({ ...rec, digest: undefined })).digest("hex");
  return rec;
}

const MARKER = "<!-- agentmd-select -->";
const DATA = "agentmd-select-data";

/** The compact line the app reads from the comment: no server call from the action, the PR comment is the record. */
function dataLine(rec) {
  const d = { v: 2, run: rec.run, mode: rec.mode, pr: rec.pr, head: rec.head, sel: rec.selected_count, total: rec.total_tests,
    sec: rec.seconds_total, sel_sec: rec.seconds_selected, failed: rec.failed.length, missed: rec.missed.length, zero: Boolean(rec.zero), reports: rec.reports.length, digest: rec.digest.slice(0, 16) };
  return `<!-- ${DATA} ${JSON.stringify(d)} -->`;
}

function comment(rec) {
  const enforce = rec.run === "enforce";
  const L = [MARKER, dataLine(rec), `### Test selection · ${enforce ? "enforce" : "shadow"} mode`, ""];
  L.push("| | |", "|---|---|");
  L.push(`| Changed files | ${rec.changed.length} (${rec.code.length} code) |`);
  L.push(`| Test files in repo | ${rec.total_tests} |`);
  const ran = enforce ? "Ran" : "Would run", skipped = enforce ? "Skipped" : "Would skip";
  if (rec.mode === "full") L.push(`| ${ran} | **all ${rec.total_tests}** |`);
  else if (rec.mode === "none") L.push(`| ${ran} | **0** |`);
  else L.push(`| ${ran} | **${rec.selected_count}** (${pct(rec.selected_count, rec.total_tests)}) |`, `| ${skipped} | ${pct(rec.total_tests - rec.selected_count, rec.total_tests)} |`);
  if (rec.reports.length && rec.seconds_total > 0) {
    if (!enforce && rec.mode === "select") L.push(`| Test time saved | ${dur(rec.seconds_saved)} of ${dur(rec.seconds_total)} |`);
    else L.push(`| Test time | ${dur(rec.seconds_total)} |`);
  }
  L.push("");
  if (rec.mode === "full") L.push(`Full run kept: ${rec.reason.join(", ")} changed. Every test can be affected.`);
  if (rec.mode === "none") L.push(enforce ? "No code changed. No test can be affected, so the test step was skipped." : "No code changed. No test can be affected.");
  if (rec.zero) L.push(`**No test reaches this change.** ${rec.code.join(", ")}${enforce ? " The full suite ran, to be safe." : ""}`);
  else if (rec.unreached.length) L.push(`**No test reaches:** ${rec.unreached.join(", ")}.${enforce ? " The full suite ran, to be safe." : " In enforce mode the full suite runs for this."}`);
  if (rec.fallback.length) L.push(`${rec.fallback.length} test file${rec.fallback.length > 1 ? "s" : ""} added because a changed file has no test importing it: the whole package runs.`);
  L.push("");
  if (!rec.reports.length) L.push("No JUnit results found, so parity could not be checked. Add a JUnit reporter (vitest `--reporter=junit`, jest-junit, pytest `--junitxml`).");
  else if (enforce) L.push(rec.failed.length ? `${rec.failed.length} failing test file${rec.failed.length > 1 ? "s" : ""}: ${rec.failed.join(", ")}` : "No failing test files.");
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
    L.push("", `<details><summary>${rec.selected.length} test files ${enforce ? "that ran" : "the selection would run"}</summary>`, "", ...rec.selected.map((s) => `- \`${s}\``), "", "</details>");
  }
  L.push("", `Record \`${rec.digest.slice(0, 16)}\` · ${enforce ? `enforce mode: ${Math.max(0, rec.total_tests - rec.selected_count)} test files were not run.` : "shadow mode: nothing was skipped in this run."}`);
  return L.join("\n");
}

/** Parse the data line back out of a comment body (used by the app). null when absent or malformed. */
function parseDataLine(body) {
  const m = new RegExp(`<!-- ${DATA} (\\{.*?\\}) -->`).exec(body || "");
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

module.exports = { buildRecord, comment, dataLine, parseDataLine, MARKER, DATA };
