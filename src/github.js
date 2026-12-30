/** github.js — the little of the GitHub API this action needs: the PR event and one upserted comment. Token goes only to api.github.com. */
"use strict";
const fs = require("fs");
const { MARKER } = require("./record");

function event(env = process.env) {
  try { return JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8")); } catch { return {}; }
}

async function api(token, method, url, body, fetchImpl = globalThis.fetch) {
  const r = await fetchImpl(url, { method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "agentmd-select", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`GitHub ${method} ${url}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

/** Create or update the one selection comment on a PR. */
async function upsertComment({ token, repo, pr, body, fetchImpl }) {
  const base = `https://api.github.com/repos/${repo}/issues/${pr}/comments`;
  for (let page = 1; page <= 5; page++) {
    const list = await api(token, "GET", `${base}?per_page=100&page=${page}`, null, fetchImpl);
    const mine = list.find((c) => typeof c.body === "string" && c.body.startsWith(MARKER));
    if (mine) return api(token, "PATCH", `https://api.github.com/repos/${repo}/issues/comments/${mine.id}`, { body }, fetchImpl);
    if (list.length < 100) break;
  }
  return api(token, "POST", base, { body }, fetchImpl);
}

module.exports = { event, upsertComment };
