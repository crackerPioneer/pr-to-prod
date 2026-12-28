const test = require("node:test");
const assert = require("node:assert/strict");
const { validate, demo, duration, median } = require("./model.js");

function deployed(snapshot) {
  return snapshot.pullRequests.find(pr => pr.deployment.state === "DEPLOYED");
}

test("the demo round-trips as a collector snapshot", () => {
  const snapshot = JSON.parse(JSON.stringify(demo()));
  assert.equal(validate(snapshot), snapshot);
  assert.equal(snapshot.repository, "studio/paperplane");
  assert.deepEqual(new Set(snapshot.pullRequests.map(pr => pr.deployment.state)),
    new Set(["NOT_MERGED", "PENDING", "DEPLOYED", "FAILED", "UNKNOWN"]));
  assert.deepEqual(new Set(snapshot.pullRequests.map(pr => pr.checks.state)),
    new Set(["PASSING", "FAILING", "PENDING", "UNKNOWN"]));
  assert.ok(snapshot.pullRequests.some(pr => pr.isDraft));
  assert.equal(median(snapshot.pullRequests), 600000);
});

test("a repository without PRs or with incomplete data is valid", () => {
  const snapshot = demo();
  snapshot.pullRequests = [];
  validate(snapshot);
  assert.equal(median(snapshot.pullRequests), null);

  const pr = deployed(demo());
  Object.assign(pr, {
    author: null, mergeSha: null, mergedAt: null,
    deployment: { state: "UNKNOWN", deployedAt: null, url: null },
    checks: { state: "UNKNOWN", total: 110, passed: 100, failed: 0, pending: 0 }
  });
  snapshot.pullRequests.push(pr);
  snapshot.warnings.push("PR has incomplete check counts.");
  validate(snapshot);
  assert.equal(median(snapshot.pullRequests), null);
});

test("invalid metadata and duplicate PR numbers are rejected", () => {
  for (const input of [null, "{}", [], 1, {}]) {
    assert.throws(() => validate(input), /Invalid/);
  }
  for (const patch of [{ version: 2 }, { repository: "a/.." },
    { repository: "a/b/c" }, { repository: "a/" }, { repository: "a/x?y" },
    { generatedAt: "2026-04-31T00:00:00Z" }, { environment: " " }, { warnings: [{}] },
    { pullRequests: null }, { pullRequests: [null] }]) {
    assert.throws(() => validate({ ...demo(), ...patch }), /Invalid/);
  }
  const snapshot = demo();
  snapshot.pullRequests.push({ ...snapshot.pullRequests[0] });
  assert.throws(() => validate(snapshot), /PR number/);
});

test("unknown statuses, conflicting counts and unsafe URLs are rejected", () => {
  for (const mutate of [
    pr => pr.state = "CLOSED",
    pr => pr.reviewDecision = "APPROVE",
    pr => pr.deployment.state = "LIVE",
    pr => pr.deployment.url = "javascript:alert(1)",
    pr => pr.url = "https://user:pass@example.org/",
    pr => pr.checks.state = "GREEN",
    pr => pr.checks.total++,
    pr => pr.checks.passed--,
    pr => pr.checks.failed = -1,
    pr => pr.checks.pending = 0.5,
    pr => pr.isDraft = "true",
    pr => pr.number = "123"
  ]) {
    const snapshot = demo();
    mutate(deployed(snapshot));
    assert.throws(() => validate(snapshot), /Invalid/);
  }
});

test("open, failed and pending PRs cannot report a deployment time", () => {
  for (const state of ["NOT_MERGED", "PENDING", "FAILED", "UNKNOWN"]) {
    const snapshot = demo();
    const pr = snapshot.pullRequests.find(row => row.deployment.state === state);
    pr.deployment.deployedAt = snapshot.generatedAt;
    assert.equal(duration(pr), null);
    assert.throws(() => validate(snapshot), /Invalid/);
  }
});

test("deployment requires merge evidence and chronological dates", () => {
  for (const mutate of [
    pr => pr.mergeSha = null,
    pr => pr.mergeSha = "   ",
    pr => pr.mergedAt = null,
    pr => pr.deployment.deployedAt = pr.createdAt,
    pr => pr.deployment.deployedAt = "2025-03-01T00:00:00",
    pr => pr.deployment.deployedAt = "2025-02-29T13:00:00Z",
    pr => pr.deployment.deployedAt = null
  ]) {
    const snapshot = demo();
    const pr = deployed(snapshot);
    mutate(pr);
    assert.throws(() => validate(snapshot), /Invalid/);
    assert.equal(duration(pr), null);
  }
  const snapshot = demo();
  deployed(snapshot).deployment.deployedAt = new Date(Date.now() + 60000).toISOString();
  assert.throws(() => validate(snapshot), /deployment date/);
});

test("duration uses milliseconds and median keeps zero but skips unconfirmed rows", () => {
  const rows = [60, 0, 4, 10].map(seconds => {
    const pr = deployed(demo());
    pr.mergedAt = "2025-02-01T00:00:00+01:00";
    pr.deployment.deployedAt = new Date(Date.parse("2025-01-31T23:00:00Z") + seconds * 1000).toISOString();
    return pr;
  });
  assert.equal(duration(rows[1]), 0);
  assert.equal(median(rows), 7000);
  assert.equal(median([...rows.slice(0, 3), demo().pullRequests[0]]), 4000);
});
