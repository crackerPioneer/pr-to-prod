const { test } = require("node:test");
const assert = require("node:assert/strict");
const Model = require("./model.js");
const Stats = require("./stats.js");

const demo = () => Model.demo().pullRequests;
const text = html => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

test("global intervals use separate sample sizes and interpolate percentiles", () => {
  const rows = demo();
  const result = text(Stats.render("global", rows, false));
  assert.match(result, /Open → merge 9 2h 28m/);
  assert.match(result, /Merge → first success 6 10m 14m 16m/);
  assert.match(result, /Open → first success 6 2h 29m/);
  assert.equal(rows.length, 13);
});

test("release counts only merged PRs and keeps zero-second samples", () => {
  const rows = demo();
  const result = text(Stats.render("release", rows, false));
  assert.match(result, /9 merged PRs/);
  assert.match(result, /Deployed 6 66.7%/);
  assert.match(result, /Unconfirmed 1 11.1%/);
  const pr = rows.find(row => row.deployment.state === "DEPLOYED");
  pr.deployment.deployedAt = pr.mergedAt;
  assert.match(text(Stats.render("release", [pr], true)), /首次成功部署 1 0s 0s 0s/);
});

test("missing merge evidence contributes no durations", () => {
  const pr = demo().find(row => row.deployment.state === "UNKNOWN");
  pr.mergedAt = null;
  const result = text(Stats.render("global", [pr], false));
  assert.equal(result.match(/0 — — —/g).length, 3);
});

test("head status and individual check totals have independent denominators", () => {
  const result = text(Stats.render("ci", demo(), false));
  assert.match(result, /Passing 10 76.9%/);
  assert.match(result, /144 checks reported/);
  assert.match(result, /Pending 4 2.8%/);
  const pr = demo()[0];
  pr.checks.total += 3;
  assert.match(text(Stats.render("ci", [pr], true)), /未分类 3 20.0%/);
});

test("empty and draft-only samples never divide by zero", () => {
  for (const name of ["ci", "global", "release"]) {
    const empty = Stats.render(name, [], false);
    assert.ok(empty.startsWith('<div class="cmd">prtoprod '));
    assert.match(empty, /No (matching|merged) PRs/);
    const drafts = demo().filter(pr => pr.isDraft);
    assert.doesNotMatch(Stats.render(name, drafts, true), /NaN|Infinity|undefined/);
  }
});

test("untrusted labels never enter the view", () => {
  const rows = demo();
  for (const pr of rows) pr.title = pr.author = pr.branch = "<script>bad()</script>";
  for (const name of ["ci", "global", "release"]) {
    assert.doesNotMatch(Stats.render(name, rows, false), /script|bad\(\)/);
  }
  assert.throws(() => Stats.render("<svg>", rows, false), /Unknown stats view/);
});
