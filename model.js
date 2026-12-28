// Snapshot v1. This module handles data only. The view renders imported text as text.
(function () {
  "use strict";

  function check(ok, field) {
    if (!ok) throw new Error("Invalid " + field + ".");
  }

  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const text = value => typeof value === "string" && value.trim().length > 0;
  const optional = value => value === null || text(value);
  const count = value => Number.isSafeInteger(value) && value >= 0;

  // Date.parse alone silently normalizes dates such as April 31.
  function instant(value) {
    if (typeof value !== "string" ||
        !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
      return NaN;
    }
    const date = value.slice(0, 10);
    const midnight = new Date(date + "T00:00:00Z");
    if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(date)) return NaN;
    return Date.parse(value);
  }

  function https(value) {
    if (!text(value) || !value.startsWith("https://")) return false;
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  }

  function validateChecks(checks) {
    check(record(checks), "checks");
    const { state, passed, pending, failed, total } = checks;
    check([passed, pending, failed, total].every(count) && passed + pending + failed <= total,
          "check counts");
    // A rollup can report failures or pending checks outside the first 100 contexts.
    check(state === "FAILING" ||
          (state === "PENDING" && !failed) ||
          (state === "UNKNOWN" && !failed && !pending) ||
          (state === "PASSING" && total > 0 && passed === total), "check state");
  }

  function duration(pr) {
    if (pr?.state !== "MERGED" || !text(pr.mergeSha) || pr.deployment?.state !== "DEPLOYED") {
      return null;
    }
    const elapsed = instant(pr.deployment.deployedAt) - instant(pr.mergedAt);
    return elapsed >= 0 ? elapsed : null;
  }

  function median(prs) {
    const times = prs.map(duration).filter(t => t !== null).sort((a, b) => a - b);
    if (!times.length) return null;
    const i = Math.floor(times.length / 2);
    return times.length % 2 ? times[i] : (times[i - 1] + times[i]) / 2;
  }

  function validatePR(pr, generated, seen) {
    check(record(pr) && count(pr.number) && pr.number > 0 && !seen.has(pr.number), "PR number");
    seen.add(pr.number);
    check(text(pr.title) && https(pr.url) && optional(pr.author) && optional(pr.branch) &&
          optional(pr.headSha) && optional(pr.mergeSha), "PR details");
    check(typeof pr.isDraft === "boolean" && ["OPEN", "MERGED"].includes(pr.state), "PR state");
    check([null, "APPROVED", "REVIEW_REQUIRED", "CHANGES_REQUESTED"].includes(pr.reviewDecision),
          "review decision");
    const created = instant(pr.createdAt);
    const updated = instant(pr.updatedAt);
    check(created <= updated && updated <= generated, "PR dates");
    validateChecks(pr.checks);
    const dep = pr.deployment;
    check(record(dep) && (dep.url === null || https(dep.url)), "deployment details");
    if (pr.state === "OPEN") {
      check(pr.mergedAt === null && pr.mergeSha === null && dep.state === "NOT_MERGED" &&
            dep.deployedAt === null && dep.url === null, "open PR deployment");
      return;
    }
    const merged = instant(pr.mergedAt);
    check(pr.mergedAt === null || (created <= merged && merged <= updated), "merge date");
    check(["UNKNOWN", "PENDING", "FAILED", "DEPLOYED"].includes(dep.state), "deployment state");
    if (dep.state !== "UNKNOWN") {
      check(text(pr.mergeSha) && Number.isFinite(merged), "deployment evidence");
    }
    if (dep.state === "DEPLOYED") {
      check(duration(pr) !== null && instant(dep.deployedAt) <= generated, "deployment date");
    } else {
      check(dep.deployedAt === null, "deployment date");
    }
  }

  function validate(data) {
    check(record(data) && data.version === 1, "snapshot version");
    check(text(data.repository) && /^[\w-]+\/[\w.-]+$/.test(data.repository) &&
          ![".", ".."].includes(data.repository.split("/")[1]), "repository");
    const generated = instant(data.generatedAt);
    check(text(data.environment) && Number.isFinite(generated), "snapshot metadata");
    check(Array.isArray(data.warnings) && data.warnings.every(text), "warnings");
    check(Array.isArray(data.pullRequests) && data.pullRequests.length <= 100, "PR list");
    const seen = new Set();
    for (const pr of data.pullRequests) validatePR(pr, generated, seen);
    return data;
  }

  function demo() {
    const repository = "studio/paperplane";
    const now = Date.now();
    const ago = minutes => new Date(now - minutes * 60000).toISOString();
    // Stable, synthetic commit identifiers. No repository access required.
    const sha = seed => Array.from({ length: 5 }, (_, i) =>
      (Math.imul(seed + i, 2654435761) >>> 0).toString(16).padStart(8, "0")).join("");

    function row(number, title, author, branch, age, updated, opts = {}) {
      const { draft = false, review = "APPROVED", passed = 12, failed = 0, pending = 0,
              deployment = "NOT_MERGED", minutes } = opts;
      const merged = deployment !== "NOT_MERGED";
      const total = passed + failed + pending;
      const state = failed ? "FAILING" : pending ? "PENDING" : total ? "PASSING" : "UNKNOWN";
      return {
        number, title, author, branch, url: "https://github.com/" + repository + "/pull/" + number,
        state: merged ? "MERGED" : "OPEN", isDraft: draft, reviewDecision: review,
        createdAt: ago(age), updatedAt: ago(updated), mergedAt: merged ? ago(updated) : null,
        headSha: sha(number * 10), mergeSha: merged ? sha(number * 10 + 5) : null,
        checks: { state, passed, failed, pending, total },
        deployment: {
          state: deployment, url: null,
          deployedAt: deployment === "DEPLOYED" ? ago(updated - minutes) : null
        }
      };
    }

    return {
      version: 1, repository, environment: "production", generatedAt: ago(0), warnings: [],
      pullRequests: [
        row(428, "Keep comments anchored after a page move", "maya", "fix/comment-anchors", 44, 1,
            { passed: 11, failed: 1 }),
        row(431, "Add keyboard shortcuts for pinned tabs", "theo", "feat/tab-shortcuts", 21, 3,
            { passed: 8, pending: 4 }),
        row(427, "Restore scroll position in shared docs", "jin", "fix/scroll-restore", 83, 5,
            { deployment: "PENDING" }),
        row(429, "Preview changes before sending invites", "nora", "feat/invite-preview", 36, 8,
            { review: "REVIEW_REQUIRED" }),
        row(426, "Retry stalled attachment uploads", "eli", "fix/upload-retry", 162, 14,
            { deployment: "FAILED" }),
        row(430, "Group notifications by workspace", "maya", "feat/group-inbox", 30, 20,
            { draft: true, review: null, passed: 0 }),
        row(425, "Keep filters when switching boards", "jin", "fix/board-filters", 88, 29,
            { deployment: "DEPLOYED", minutes: 7 }),
        row(423, "Show guest access in the share menu", "theo", "feat/guest-label", 241, 47,
            { deployment: "UNKNOWN" }),
        row(424, "Fix duplicate mentions in email digests", "nora", "fix/digest-mentions", 131, 66,
            { deployment: "DEPLOYED", minutes: 11 }),
        row(422, "Open search results in a split view", "eli", "feat/search-pane", 298, 108,
            { deployment: "DEPLOYED", minutes: 9 }),
        row(421, "Preserve table widths on paste", "maya", "fix/table-paste", 331, 173,
            { deployment: "DEPLOYED", minutes: 16 }),
        row(419, "Hide archived projects from autocomplete", "jin", "fix/project-picker", 513, 235,
            { deployment: "DEPLOYED", minutes: 6 }),
        row(420, "Export selected pages as Markdown", "nora", "feat/markdown-export", 419, 307,
            { deployment: "DEPLOYED", minutes: 12 })
      ]
    };
  }

  const Model = { validate, demo, duration, median };
  if (typeof module !== "undefined" && module.exports) module.exports = Model;
  if (typeof window !== "undefined") window.Model = Model;
})();
