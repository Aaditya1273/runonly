"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");
const { buildGraph, select } = require("../src/graph");
const { failures, toFile } = require("../src/junit");
const { buildRecord, comment } = require("../src/record");
const { changedFiles } = require("../src/select");

function fixture() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sel-"));
  const w = (p, s) => { fs.mkdirSync(path.join(d, path.dirname(p)), { recursive: true }); fs.writeFileSync(path.join(d, p), s); };
  w("package.json", '{"name":"root","workspaces":["packages/*"]}');
  w("packages/core/package.json", '{"name":"@acme/core"}');
  w("packages/core/src/index.ts", 'export * from "./math";');
  w("packages/core/src/math.ts", "export const add = (a,b)=>a+b;");
  w("packages/core/src/math.test.ts", 'import { add } from "./math";');
  w("packages/app/package.json", '{"name":"@acme/app"}');
  w("packages/app/src/view.tsx", 'import { add } from "@acme/core";\nimport x from "@/util";');
  w("packages/app/src/util.ts", "export default 1;");
  w("packages/app/__tests__/view.test.tsx", 'const v = require("../src/view");');
  w("packages/app/__tests__/other.test.tsx", 'import x from "@/util";');
  w("src/util.ts", "export default 2;");
  w("src/orphan.ts", "export const lonely = 1;");
  w("py/pkg/__init__.py", "");
  w("py/pkg/calc.py", "def f(): return 1");
  w("py/pkg/helper.py", "from . import calc");
  w("py/tests/test_calc.py", "from pkg import calc");
  w("py/tests/test_helper.py", "import pkg.helper");
  w("node_modules/junk/index.js", "module.exports=1");
  return d;
}

test("graph: reverse imports across relative, workspace, alias and python", () => {
  const g = buildGraph(fixture());
  assert.deepStrictEqual([...g.rev.get("packages/core/src/math.ts")].sort(), ["packages/core/src/index.ts", "packages/core/src/math.test.ts"]);
  assert.ok(g.rev.get("packages/core/src/index.ts").has("packages/app/src/view.tsx"));
  assert.ok(g.rev.get("src/util.ts").has("packages/app/__tests__/other.test.tsx"));
  assert.ok(g.rev.get("py/pkg/calc.py").has("py/pkg/helper.py"));
  assert.ok(g.rev.get("py/pkg/helper.py").has("py/tests/test_helper.py"));
  assert.ok(!g.files.some((f) => f.startsWith("node_modules")));
  assert.strictEqual(g.tests.length, 5);
});

test("select: transitive tests, full on lockfile, none on docs, zero on orphan", () => {
  const g = buildGraph(fixture());
  let s = select(g, ["packages/core/src/math.ts"]);
  assert.strictEqual(s.mode, "select");
  assert.deepStrictEqual(s.selected.sort(), ["packages/app/__tests__/view.test.tsx", "packages/core/src/math.test.ts"]);
  assert.strictEqual(s.zero, false);
  s = select(g, ["py/pkg/calc.py"]);
  assert.deepStrictEqual(s.selected.sort(), ["py/tests/test_calc.py", "py/tests/test_helper.py"]);
  s = select(g, ["README.md", "pnpm-lock.yaml"]);
  assert.strictEqual(s.mode, "full"); assert.strictEqual(s.selected.length, 5);
  s = select(g, ["README.md"]);
  assert.strictEqual(s.mode, "none");
  s = select(g, ["src/orphan.ts"]);
  assert.strictEqual(s.zero, true); assert.deepStrictEqual(s.unreached, ["src/orphan.ts"]);
  s = select(g, ["src/orphan.ts", "src/util.ts"]);
  assert.strictEqual(s.zero, false); assert.deepStrictEqual(s.unreached, ["src/orphan.ts"]);
});

const XML = `<?xml version="1.0"?><testsuites><testsuite name="packages/core/src/math.test.ts" tests="2" failures="1">
<testcase classname="packages/core/src/math.test.ts" name="adds" time="0.001"/>
<testcase classname="packages/core/src/math.test.ts" name="fails"><failure message="x &quot;y&quot;">boom</failure></testcase></testsuite>
<testsuite name="pytest" tests="1"><testcase classname="tests.test_calc" name="test_f"><error>e</error></testcase></testsuite>
<testsuite name="ok"><testcase classname="z" name="n"/></testsuite></testsuites>`;

test("junit: failures map to repo files, vitest and pytest shapes", () => {
  const g = buildGraph(fixture());
  const f = failures(XML);
  assert.strictEqual(f.length, 2);
  assert.strictEqual(toFile(f[0], g.fileset), "packages/core/src/math.test.ts");
  assert.strictEqual(toFile(f[1], g.fileset), "py/tests/test_calc.py");
});

test("junit: bare node --test cases with absolute file paths", () => {
  const g = buildGraph(fixture());
  const xml = `<testsuites><testcase name="a" classname="test" file="/w/packages/core/src/math.test.ts"/><testcase name="b" classname="test" file="/w/packages/core/src/math.test.ts"><failure/></testcase><testsuite name="e" tests="0"/></testsuites>`;
  const f = failures(xml);
  assert.strictEqual(f.length, 1);
  const gt = failures(`<testsuites><testcase name="uses &lt;preset> here" classname="test" file="/w/packages/core/src/math.test.ts"><failure/></testcase></testsuites>`);
  assert.strictEqual(gt[0].file, "/w/packages/core/src/math.test.ts");
  assert.strictEqual(toFile(f[0], g.fileset, "/w"), "packages/core/src/math.test.ts");
  assert.strictEqual(toFile(f[0], g.fileset), "packages/core/src/math.test.ts");
});

test("record + comment: parity holds inside selection, breaks outside", () => {
  const g = buildGraph(fixture());
  const sel = select(g, ["packages/core/src/math.ts"]);
  let rec = buildRecord({ changed: ["packages/core/src/math.ts"], sel, total: 5, failed: ["packages/core/src/math.test.ts"], reports: ["junit.xml"] });
  assert.deepStrictEqual(rec.missed, []);
  assert.match(comment(rec), /Parity holds/);
  assert.match(comment(rec), /Would run \| \*\*2\*\* \(40.0%\)/);
  rec = buildRecord({ changed: ["packages/core/src/math.ts"], sel, total: 5, failed: ["py/tests/test_calc.py"], reports: ["junit.xml"] });
  assert.deepStrictEqual(rec.missed, ["py/tests/test_calc.py"]);
  assert.match(comment(rec), /Parity broken/);
  assert.match(rec.digest, /^[0-9a-f]{64}$/);
  const z = buildRecord({ changed: ["src/orphan.ts"], sel: select(g, ["src/orphan.ts"]), total: 5, failed: [], reports: [] });
  assert.match(comment(z), /No test reaches this change/);
  assert.match(comment(z), /No JUnit results/);
});

test("changedFiles: diff between two commits", () => {
  const d = fixture();
  const sh = (c) => execSync(c, { cwd: d, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  sh("git init -q && git add -A && git commit -qm base");
  fs.appendFileSync(path.join(d, "src/orphan.ts"), "\n// x");
  sh("git commit -qam change");
  assert.deepStrictEqual(changedFiles(d, "HEAD~1", "HEAD"), ["src/orphan.ts"]);
});
