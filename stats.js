// Aggregate only validated snapshots. No PR titles, URLs or other imported text enter the markup.
(function (Model) {
  "use strict";

  function command(name, note) {
    return '<div class="cmd">prtoprod ' + name + ' <span class="comment"># ' + note + '</span></div>';
  }

  function table(head, rows) {
    const header = head.map(label => '<th scope="col">' + label + '</th>').join("");
    const body = rows.map(row => "<tr>" + row.map(cell => "<td>" + cell + "</td>").join("") + "</tr>").join("");
    return "<table><thead><tr>" + header + "</tr></thead><tbody>" + body + "</tbody></table>";
  }

  function bar(value, maximum, color) {
    const width = 20;
    const fill = maximum ? Math.round(width * value / maximum) : 0;
    const tiny = value > 0 && !fill;
    return '<span aria-hidden="true" style="white-space:nowrap"><span class="' + color + '">' +
      (tiny ? "▏" : "█".repeat(fill)) + '</span><span class="dim">' +
      "░".repeat(width - (tiny ? 1 : fill)) + "</span></span>";
  }

  function distribution(t, label, groups) {
    const total = groups.reduce((sum, [, n]) => sum + n, 0);
    return table([label, t("Count", "数量"), t("Share", "占比"), t("Distribution", "分布")],
      groups.map(([name, n, color]) => [
        '<span class="' + color + '">' + name + "</span>", n,
        total ? (100 * n / total).toFixed(1) + "%" : "—", bar(n, total, color)
      ]));
  }

  function format(ms) {
    if (ms === null) return "—";
    if (ms > 0 && ms < 1000) return "&lt;1s";
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return seconds + "s";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + "m" + (seconds % 60 ? " " + seconds % 60 + "s" : "");
    return Math.floor(minutes / 60) + "h" + (minutes % 60 ? " " + minutes % 60 + "m" : "");
  }

  // Linearly interpolate the two enclosing ranks, including the even-sample median.
  function percentile(sorted, q) {
    if (!sorted.length) return null;
    const index = (sorted.length - 1) * q;
    const i = Math.floor(index);
    return sorted[i] + (sorted[Math.ceil(index)] - sorted[i]) * (index - i);
  }

  function timings(t, stages) {
    const rows = stages.map(([name, values, color]) => {
      const times = values.filter(ms => Number.isFinite(ms) && ms >= 0).sort((a, b) => a - b);
      return [name, times.length, percentile(times, 0.5), percentile(times, 0.9), percentile(times, 1), color];
    });
    const maximum = Math.max(0, ...rows.map(row => row[4] ?? 0));
    return table([t("Interval", "阶段"), t("PRs", "样本"), "P50", "P90", t("Max", "最长"),
      t("P50 / longest sample", "中位数 / 最长样本")],
      rows.map(([name, n, p50, p90, max, color]) => [
        name, n, format(p50), format(p90), format(max), n ? bar(p50, maximum, color) : "—"
      ]));
  }

  function render(kind, prs, zh) {
    const t = (en, cn) => zh ? cn : en;
    if (!["global", "ci", "release"].includes(kind)) throw new Error("Unknown stats view.");
    const merged = prs.filter(pr => pr.state === "MERGED");
    const sample = kind === "release" ? merged : prs;
    const title = kind + " --stats";
    if (!sample.length) {
      return command(title, kind === "release" ? t("No merged PRs", "没有已合并的 PR")
        : t("No matching PRs", "没有匹配的 PR"));
    }

    if (kind === "ci") {
      const heads = state => prs.filter(pr => pr.checks.state === state).length;
      const sum = key => prs.reduce((acc, pr) => acc + Number(pr.checks[key]), 0);
      const passed = sum("passed"), failed = sum("failed"), pending = sum("pending");
      const total = sum("total");
      return command(title, prs.length + t(" PR heads", " 个 PR 的最新提交")) +
        distribution(t, t("Head CI", "CI 状态"), [
          [t("Passing", "通过"), heads("PASSING"), "green"],
          [t("Failing", "失败"), heads("FAILING"), "red"],
          [t("Pending", "等待中"), heads("PENDING"), "amber"],
          [t("Unknown", "未知"), heads("UNKNOWN"), "dim"]
        ]) +
        command("ci --checks", total + t(" checks reported", " 个检查项")) +
        distribution(t, t("Check result", "检查结果"), [
          [t("Passed / skipped / neutral", "通过、跳过或中立"), passed, "green"],
          [t("Failed", "失败"), failed, "red"],
          [t("Pending", "等待中"), pending, "amber"],
          [t("Unclassified", "未分类"), total - passed - failed - pending, "dim"]
        ]);
    }

    const deploy = [t("Merge → first success", "合并 → 首次成功部署"), merged.map(Model.duration), "violet"];
    if (kind === "release") {
      const count = state => merged.filter(pr => pr.deployment.state === state).length;
      return command(title, merged.length + t(" merged PRs", " 个已合并 PR")) +
        distribution(t, t("Deployment", "部署结果"), [
          [t("Deployed", "已部署"), count("DEPLOYED"), "green"],
          [t("Failed", "失败"), count("FAILED"), "red"],
          [t("Pending", "等待中"), count("PENDING"), "amber"],
          [t("Unconfirmed", "未确认"), count("UNKNOWN"), "dim"]
        ]) + command("release --timing", t("First successful deployment", "首次成功部署")) +
        timings(t, [deploy]);
    }

    const toMerge = merged.map(pr => Date.parse(pr.mergedAt) - Date.parse(pr.createdAt));
    const endToEnd = deploy[1].map((ms, i) => ms === null ? null : toMerge[i] + ms);
    return command(title, t("Completed intervals only", "仅统计已完成的阶段")) +
      timings(t, [
        [t("Open → merge", "创建 → 合并"), toMerge, "cyan"],
        deploy,
        [t("Open → first success", "创建 → 首次成功部署"), endToEnd, "green"]
      ]);
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { render };
  if (typeof window !== "undefined") window.Stats = { render };
})(typeof module !== "undefined" && module.exports ? require("./model.js") : window.Model);
