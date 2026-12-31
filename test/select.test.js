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

test("enforce mode: no parity claim, time saved from testcase times, data line round-trips", () => {
  const { cases } = require("../src/junit");
  const { parseDataLine } = require("../src/record");
  const g = buildGraph(fixture());
  const sel = select(g, ["packages/core/src/math.ts"]);
  const xml = `<testsuites><testsuite name="packages/core/src/math.test.ts" time="2"><testcase name="a" time="1.5"/><testcase name="b" time="0.5"><failure/></testcase></testsuite><testsuite name="py/tests/test_calc.py"><testcase name="c" time="4"/></testsuite></testsuites>`;
  const all = cases(xml);
  assert.deepStrictEqual(all.map((c) => [c.failed, c.time]), [[false, 1.5], [true, 0.5], [false, 4]]);
  const shadow = buildRecord({ changed: ["packages/core/src/math.ts"], sel, total: 5, seconds: { total: 6, selected: 2 }, failed: ["packages/core/src/math.test.ts"], reports: ["junit.xml"] });
  assert.strictEqual(shadow.seconds_saved, 4);
  assert.match(comment(shadow), /Test time saved \| 4.0 s of 6.0 s/);
  const enf = buildRecord({ changed: ["packages/core/src/math.ts"], sel, total: 5, run: "enforce", seconds: { total: 2, selected: 2 }, failed: ["py/tests/test_calc.py"], reports: ["junit.xml"] });
  assert.deepStrictEqual(enf.missed, [], "enforce mode cannot claim a miss: the skipped files never ran");
  assert.strictEqual(enf.seconds_saved, null);
  const body = comment(enf);
  assert.match(body, /enforce mode/); assert.match(body, /\| Ran \| \*\*2\*\*/); assert.doesNotMatch(body, /Parity/);
  const d = parseDataLine(body);
  assert.deepStrictEqual([d.run, d.mode, d.sel, d.total, d.sec, d.failed, d.missed, d.digest], ["enforce", "select", 2, 5, 2, 1, 0, enf.digest.slice(0, 16)]);
  assert.strictEqual(parseDataLine("no data here"), null);
  const { testArgs } = require("../src/main");
  assert.strictEqual(testArgs(["a/b_test.go", "a/c_test.go", "d/e_test.go", "x.test.ts"]), "./a ./d x.test.ts", "go test takes package directories");
  assert.strictEqual(testArgs(["src/a.test.ts"]), "src/a.test.ts");
});

test("python manifest roots and the package fallback for unreached files", () => {
  const d = fixture();
  const w = (f, t) => { fs.mkdirSync(path.join(d, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
  // dagster-style layout: python_modules/<pkg>/<pkg>/mod.py imported as `pkg.mod` from a sibling package
  w("python_modules/dag/pyproject.toml", "[project]\nname='dag'");
  w("python_modules/dag/dag/core.py", "x = 1");
  w("python_modules/dag/dag_tests/test_core.py", "from dag.core import x");
  // a workspace package whose source no test imports: the package's own tests are the fallback
  w("packages/lonely/package.json", '{"name":"@acme/lonely"}');
  w("packages/lonely/src/helper.ts", "export const h = 1;");
  w("packages/lonely/src/other.ts", "export const o = 2;");
  w("packages/lonely/src/other.test.ts", 'import { o } from "./other";');
  const g = buildGraph(d);
  assert.ok(g.rev.get("python_modules/dag/dag/core.py")?.has("python_modules/dag/dag_tests/test_core.py"), "manifest dir is an import root");
  let sel = select(g, ["python_modules/dag/dag/core.py"]);
  assert.deepStrictEqual([sel.selected, sel.unreached], [["python_modules/dag/dag_tests/test_core.py"], []]);
  w("python_modules/dag/dag/orphan.py", "y = 2"); // no test imports it: the manifest dir is its package, so its tests run
  sel = select(buildGraph(d), ["python_modules/dag/dag/orphan.py"]);
  assert.deepStrictEqual([sel.selected, sel.unreached], [["python_modules/dag/dag_tests/test_core.py"], []], "python package fallback");
  sel = select(g, ["packages/lonely/src/helper.ts"]);
  assert.deepStrictEqual([sel.selected, sel.fallback, sel.unreached, sel.zero], [["packages/lonely/src/other.test.ts"], ["packages/lonely/src/other.test.ts"], [], false], "whole package runs, nothing stays unreached");
  // a root-level orphan plus a changed test file: the orphan stays unreached and enforce mode runs everything
  sel = select(g, ["src/orphan.ts", "packages/core/src/math.test.ts"]);
  assert.deepStrictEqual(sel.unreached, ["src/orphan.ts"]);
  assert.equal(sel.zero, false, "a test file was selected, so not zero: the unreached list is the alarm");
  const { testArgs } = require("../src/main");
  const args = sel.mode === "select" && !sel.zero && !sel.unreached.length ? testArgs(sel.selected) : "";
  assert.equal(args, "", "enforce falls back to the full suite while any code file is unreached");
  const rec = buildRecord({ changed: ["src/orphan.ts", "packages/core/src/math.test.ts"], sel, total: 7, run: "enforce", failed: [], reports: ["j.xml"] });
  assert.match(comment(rec), /\*\*No test reaches:\*\* src\/orphan.ts. The full suite ran, to be safe./);
  const fb = buildRecord({ changed: ["packages/lonely/src/helper.ts"], sel: select(g, ["packages/lonely/src/helper.ts"]), total: 7, failed: [], reports: [] });
  assert.match(comment(fb), /1 test file added because a changed file has no test importing it: the whole package runs/);
});

test("changedFiles: diff between two commits", () => {
  const d = fixture();
  const sh = (c) => execSync(c, { cwd: d, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  sh("git init -q && git add -A && git commit -qm base");
  fs.appendFileSync(path.join(d, "src/orphan.ts"), "\n// x");
  sh("git commit -qam change");
  assert.deepStrictEqual(changedFiles(d, "HEAD~1", "HEAD"), ["src/orphan.ts"]);
});

test("go: package-level graph from go.mod imports, _test.go files, go.sum forces full", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sel-go-"));
  const w = (p, s) => { fs.mkdirSync(path.join(d, path.dirname(p)), { recursive: true }); fs.writeFileSync(path.join(d, p), s); };
  w("go.mod", "module example.com/app\n\ngo 1.22\n");
  w("internal/math/add.go", "package math\n\nfunc Add(a, b int) int { return a + b }\n");
  w("internal/math/mul.go", "package math\n\nfunc Mul(a, b int) int { return a * b }\n");
  w("internal/math/add_test.go", "package math\n\nimport \"testing\"\n\nfunc TestAdd(t *testing.T) {}\n");
  w("cmd/app/main.go", "package main\n\nimport (\n\t\"fmt\"\n\tm \"example.com/app/internal/math\"\n)\n\nfunc main() { fmt.Println(m.Add(1, 2)) }\n");
  w("cmd/app/main_test.go", "package main_test\n\nimport \"testing\"\n\nfunc TestMain(t *testing.T) {}\n");
  w("pkg/other/other_test.go", "package other\n\nimport \"testing\"\n\nfunc TestOther(t *testing.T) {}\n");
  w("pkg/other/testdata/x.go", "package ignored\n");
  const g = buildGraph(d);
  assert.strictEqual(g.tests.length, 3);
  assert.ok(!g.files.includes("pkg/other/testdata/x.go"));
  assert.ok(g.rev.get("internal/math/add.go").has("cmd/app/main.go"));
  let s = select(g, ["internal/math/mul.go"]);
  assert.deepStrictEqual(s.selected.sort(), ["cmd/app/main_test.go", "internal/math/add_test.go"]);
  s = select(g, ["go.sum"]);
  assert.strictEqual(s.mode, "full");
});
