"use strict";

const el = id => document.getElementById(id);
const local = document.documentElement.hasAttribute("data-watch");
let zh = navigator.language.startsWith("zh");
let data, source = local ? "watch" : "demo", problem = "", tab = "all";
let expanded = new Set();
const t = (en, cn) => zh ? cn : en;
const esc = value => String(value).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
const when = date => date ? new Date(date).toLocaleString(zh ? "zh-CN" : "en-GB", {
  month:"short", day:"numeric", hour:"2-digit", minute:"2-digit", second:"2-digit"
}) : "—";

function elapsed(ms) {
  if (ms === null) return "—";
  if (ms < 60000) return Math.floor(ms/1000) + t("s","秒");
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(minutes / 60);
  return (hours ? hours + t("h ","小时 ") : "") +
    (minutes % 60 || !hours ? minutes % 60 + t("m","分") : "");
}
const deployed = p => p.deployment.state === "DEPLOYED";
const unresolved = p => p.state === "MERGED" && !deployed(p);
const open = p => p.state === "OPEN";
const blocked = p => p.deployment.state === "FAILED" ||
  (open(p) && (p.checks.state === "FAILING" || p.reviewDecision === "CHANGES_REQUESTED"));

function options() {
  return [
    ["all", t("All","全部"), () => true], ["open",t("Open","待合并"),open],
    ["merged",t("Unconfirmed","未确认上线"),unresolved],
    ["deployed",t("Deployed","已上线"),deployed], ["issues",t("Needs attention","需处理"),blocked]
  ];
}

function render() {
  document.documentElement.lang = zh ? "zh-CN" : "en";
  el("lang").textContent = t("中文","English");
  el("label").textContent = t("Release overview","发布概览");
  el("open").textContent = t("Import JSON","导入 JSON");
  el("reset").hidden = source !== "file";
  el("reset").textContent = local ? t("Resume watch","恢复监控") : t("Demo","示例");
  el("mode").textContent = source === "demo" ? t("Demo data","模拟数据") :
    source === "file" ? t("Local snapshot","本地快照") : t("Watch mode","定时监控");
  el("footer").textContent = t("A successful deployment must match the merge SHA and selected environment. Historical evidence does not confirm what is running now.",
    "上线表示目标环境有匹配合并提交的成功部署记录。历史记录不能证明该版本目前仍在运行。");
  el("notice").textContent = [problem, ...(data?.warnings || [])].filter(Boolean).join("\n");
  el("board").hidden = !data;
  if (!data) {
    el("repo").textContent = t("Waiting for GitHub","正在等待 GitHub 数据");
    el("info").textContent = t("Keep the local watcher running.","请保持本地监控进程运行。");
    return;
  }
  el("repo").textContent = data.repository;
  el("info").textContent = data.environment + "   ·   " + t("Snapshot ","快照时间 ") +
    new Date(data.generatedAt).toLocaleString(zh ? "zh-CN" : "en-GB") +
    "   ·   " + t("Local time","当地时间");
  const prs = data.pullRequests;
  const groups = options();
  const counts = groups.map(g => prs.filter(g[2]).length);
  const stats = [
    [t("Pull requests","拉取请求"),prs.length,t("Latest updates","最近更新"),""],
    [t("Open","待合并"),counts[1], prs.filter(p=>open(p)&&blocked(p)).length + t(" blocked by CI or review"," 条 CI 或评审未过"),"note"],
    [t("Deployed","已上线"),counts[3],counts[2]+t(" merged without success"," 条合并后未确认上线"),"good"],
    [t("Median time to deploy","上线耗时中位数"),elapsed(Model.median(prs)),t("Merge to first success","合并至首次成功部署"),""]
  ];
  el("stats").innerHTML = stats.map(([label,value,sub,cls]) =>
    '<div class="stat"><b>'+label+'</b><strong class="'+cls+'">'+value+'</strong><span>'+sub+'</span></div>').join("");
  el("strip").innerHTML = groups.slice(1,4).map(([key],i) => counts[i+1] ?
    '<div class="'+key+'" style="flex:'+counts[i+1]+'"></div>' : "").join("");
  el("filters").innerHTML = groups.map(([key,label],i) =>
    '<button data-tab="'+key+'" aria-pressed="'+(key===tab)+'">'+label+' · '+counts[i]+'</button>').join("");
  el("search").placeholder = t("Search PR or author","搜索 PR 或作者");
  el("search").setAttribute("aria-label",el("search").placeholder);
  const sort = el("sort").value || "updated";
  el("sort").setAttribute("aria-label",t("Sort by","排序方式"));
  el("sort").innerHTML = '<option value="updated">'+t("Latest first","最近更新")+'</option><option value="slow">'+
    t("Longest deploy","耗时最长")+'</option>';
  el("sort").value = sort;
  el("head").innerHTML = "<tr>"+[t("Pull request","拉取请求"),t("Review","评审"),"CI",
    t("Deployment","部署"),t("Merge → deploy","合并至部署")].map(x=>"<th>"+x+"</th>").join("")+"</tr>";
  renderRows();
}

function detail(p) {
  const steps = [[t("Opened","创建"),p.createdAt],[t("Merged","合并"),p.mergedAt],
    [t("Deployed","上线"),p.deployment.deployedAt]];
  const c = p.checks;
  const link = source === "demo" ? "" : '<a class="textlink" target="_blank" rel="noopener noreferrer" href="https://github.com/'+
    data.repository+'/pull/'+p.number+'">'+t("View PR on GitHub ↗","在 GitHub 查看 ↗")+'</a>';
  return '<tr class="detail"><td colspan="5"><code>'+esc(p.branch || "—")+' · '+
    t("Merge SHA ","合并提交 ")+esc(p.mergeSha || "—")+'</code><div class="track">'+
    steps.map(([label,date])=>'<div class="'+(date?"done":"")+'"><strong>'+label+'</strong>'+when(date)+'</div>').join("")+
    '</div><div class="group"><span class="muted">'+c.passed+t(" passed, skipped or neutral · "," 通过、跳过或中立 · ")+c.failed+
    t(" failed · "," 失败 · ")+c.pending+t(" pending"," 等待中")+'</span>'+link+'</div></td></tr>';
}

function row(p) {
  const tag = ([label,cls]) => '<span class="tag '+cls+'">'+label+'</span>';
  const review = p.isDraft ? t("Draft","草稿") : ({
    APPROVED:t("Approved","已通过"), CHANGES_REQUESTED:t("Changes requested","需修改"),
    REVIEW_REQUIRED:t("Review required","待评审")
  })[p.reviewDecision] || "—";
  const checks = {PASSING:[t("Passed","通过"),"good"],FAILING:[t("Failed","失败"),"bad"],
    PENDING:[t("Running","进行中"),"wait"],UNKNOWN:[t("Unknown","未知"),""]};
  const states = {NOT_MERGED:[t("Not merged","未合并"),""],DEPLOYED:[t("Deployed","已上线"),"good"],
    FAILED:[t("Failed","失败"),"bad"],PENDING:[t("In progress","部署中"),"note"],
    UNKNOWN:[t("Unconfirmed","未确认"),"wait"]};
  const shown = expanded.has(p.number);
  return '<tr class="pr" data-id="'+p.number+'" aria-expanded="'+shown+'"><td class="title">'+
    '<button class="textlink" aria-expanded="'+shown+'">'+esc(p.title)+'</button><div class="muted">'+
    (shown?"▾ ":"▸ ")+"#"+p.number+" · "+esc(p.author || "—")+" · "+when(p.updatedAt)+'</div></td><td>'+
    review+'</td><td>'+tag(checks[p.checks.state])+'</td><td>'+tag(states[p.deployment.state])+
    '</td><td>'+elapsed(Model.duration(p))+'</td></tr>'+(shown ? detail(p) : "");
}

function renderRows() {
  const search = el("search").value.trim().toLowerCase();
  const filter = options().find(([key]) => key === tab)[2];
  const rows = data.pullRequests.filter(p => filter(p) &&
    ["#"+p.number, p.title, p.author, p.branch, p.mergeSha].join(" ").toLowerCase().includes(search));
  rows.sort(el("sort").value === "slow" ?
    (a,b) => (Model.duration(b) ?? -1)-(Model.duration(a) ?? -1) :
    (a,b) => Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
  el("rows").innerHTML = rows.map(row).join("");
  el("empty").hidden = !!rows.length;
  el("empty").textContent = t("No matching pull requests.","没有符合条件的 PR。");
}

el("filters").onclick = e => {
  if (e.target.dataset.tab) {
    tab = e.target.dataset.tab;
    for (const button of el("filters").children) button.setAttribute("aria-pressed",button === e.target);
    renderRows();
  }
};
el("rows").onclick = e => {
  const tr = e.target.closest(".pr");
  if (!tr) return;
  const n = Number(tr.dataset.id);
  if (expanded.has(n)) expanded.delete(n); else expanded.add(n);
  renderRows();
  if (!e.detail) el("rows").querySelector('[data-id="'+n+'"] button').focus();
};
el("lang").onclick = () => { zh = !zh; render(); };
el("search").oninput = el("sort").onchange = renderRows;
el("open").onclick = () => el("file").click();

function changeSource(mode, snapshot) {
  source = mode;
  data = snapshot;
  tab = "all";
  expanded.clear();
  el("search").value = "";
  el("sort").value = "updated";
  problem = "";
  render();
}

el("file").onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = "";
  try {
    if (file.size > 5 * 1024 * 1024) throw Error(t("File exceeds 5 MiB.","文件超过 5 MiB。"));
    changeSource("file",Model.validate(JSON.parse(await file.text())));
  } catch (err) {
    problem = t("Import failed. ","导入失败。") + err.message;
    render();
  }
};

let timer;
async function poll() {
  clearTimeout(timer);
  if (source !== "watch") return;
  try {
    const response = await fetch("/snapshot.json", {cache:"no-store"});
    const next = await response.json();
    if (source !== "watch") return;
    if (!response.ok) throw Error(next.error || "Snapshot unavailable.");
    Model.validate(next);
    if (problem || next.generatedAt !== data?.generatedAt ||
        JSON.stringify(next.warnings) !== JSON.stringify(data?.warnings)) {
      problem = "";
      data = next;
      render();
    }
  } catch (err) {
    if (source !== "watch") return;
    problem = t("Local watcher · ","本地监控 · ") + err.message;
    render();
  }
  timer = setTimeout(poll, data ? 15000 : 4000);
}
el("reset").onclick = () => {
  if (local) { changeSource("watch",null); poll(); }
  else changeSource("demo",Model.demo());
};
el("reset").click();
