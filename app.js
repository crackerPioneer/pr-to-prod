"use strict";

const el = id => document.getElementById(id);
const local = document.documentElement.hasAttribute("data-watch");
let zh = navigator.language.startsWith("zh");
let data, source = local ? "watch" : "demo", problem = "", tab = "all";
const expanded = new Set();
let view = "global", stats = false;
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
  document.documentElement.dataset.view = view;
  el("command").placeholder = t("/global   /ci   /release   /stats   /find <query>","/global 总览   /ci   /release 发布   /stats 统计   /find 搜索");
  el("command").setAttribute("aria-label",t("Dashboard command","看板命令"));
  document.documentElement.lang = zh ? "zh-CN" : "en";
  el("lang").textContent = t("中文","English");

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
  const tabs = [
    ["global",t("Global progress","全局进度"),t("Global stats","全局统计")],
    ["ci",t("CI progress","CI 进度"),t("CI stats","CI 统计")],
    ["release",t("Release progress","发布进度"),t("Release stats","发布统计")]
  ];
  el("tabs").innerHTML = tabs.map(([key,progress,metric]) => [progress,metric].map((title,i) =>
    '<button data-view="'+key+'" data-stats="'+i+'" aria-pressed="'+(key===view && Boolean(i)===stats)+'">'+title+'</button>'
  ).join("")).join("");
  const prs = data.pullRequests;
  const colors = ["light","cyan","violet","green","red"];
  el("filters").innerHTML = options().map(([key,label,test],i) =>
    '<button data-tab="'+key+'" aria-pressed="'+(key===tab)+'">'+label+' <b class="'+colors[i]+'">'+
    prs.filter(test).length+'</b></button>').join("") +
    (tab==="active" ? '<button data-tab="all" aria-pressed="true">'+t("In progress ×","进行中 ×")+'</button>' : "") +
    '<span class="median">'+t("Merge → deploy P50","合并 → 上线 P50")+'<b class="green">'+elapsed(Model.median(prs))+'</b></span>';
  el("search").placeholder = t("Search PR or author","搜索 PR 或作者");
  el("search").setAttribute("aria-label",el("search").placeholder);
  const sort = el("sort").value || "updated";
  el("sort").setAttribute("aria-label",t("Sort by","排序方式"));
  el("sort").innerHTML = '<option value="updated">'+t("Latest first","最近更新")+'</option><option value="slow">'+
    t("Longest deploy","耗时最长")+'</option>';
  el("sort").value = sort;
  el("sort").hidden = stats;
  renderRows();
}

function detail(p) {
  const steps = [[t("Opened","创建"),p.createdAt],[t("Merged","合并"),p.mergedAt],
    [t("Deployed","上线"),p.deployment.deployedAt]];
  const c = p.checks;
  const link = source === "demo" ? "" : '<a class="textlink" target="_blank" rel="noopener noreferrer" href="https://github.com/'+
    data.repository+'/pull/'+p.number+'">'+t("View PR on GitHub ↗","在 GitHub 查看 ↗")+'</a>';
  return '<tr class="detail"><td colspan="7"><code>'+esc(p.branch || "—")+' · '+
    t("Merge SHA ","合并提交 ")+esc(p.mergeSha || "—")+'</code><div class="track">'+
    steps.map(([label,date])=>'<div class="'+(date?"done":"")+'"><strong>'+label+'</strong>'+when(date)+'</div>').join("")+
    '</div><div class="group"><span class="muted">'+c.passed+t(" passed, skipped or neutral · "," 通过、跳过或中立 · ")+c.failed+
    t(" failed · "," 失败 · ")+c.pending+t(" pending"," 等待中")+'</span>'+link+'</div></td></tr>';
}

// Each symbol represents an observed stage, independent of elapsed time.
function signal(p) {
  const ci = {PASSING:"cyan",FAILING:"red",PENDING:"cyan partial",UNKNOWN:"off"};
  const dep = {DEPLOYED:"violet",FAILED:"red",PENDING:"violet partial"};
  const colors = [ci[p.checks.state], open(p) ? "off" : "amber",
    dep[p.deployment.state] || "off", deployed(p) ? "green" : "off"];
  return '<span aria-hidden="true" class="signal">' + colors.map(c=>'<i class="'+c+'"></i>').join("") + '</span>';
}

function row(p) {
  const c = p.checks;
  const review = p.isDraft ? t("Draft","草稿") : ({
    APPROVED:t("Approved","已通过"), CHANGES_REQUESTED:t("Changes requested","需修改"),
    REVIEW_REQUIRED:t("Review required","待评审")
  })[p.reviewDecision] || "—";
  const checks = {PASSING:[t("Passed","通过"),"green"],FAILING:[t("Failed","失败"),"red"],
    PENDING:[t("Running","进行中"),"cyan"],UNKNOWN:[t("Unknown","未知"),"dim"]};
  const states = {NOT_MERGED:[t("Not merged","未合并"),"dim"],DEPLOYED:[t("Deployed","已上线"),"green"],
    FAILED:[t("Failed","失败"),"red"],PENDING:[t("Deploying","部署中"),"violet"],
    UNKNOWN:[t("Unconfirmed","未确认"),"amber"]};
  const flag = ([label,cls]) => '<span class="state '+cls+'">'+label+'</span>';
  const shown = expanded.has(p.number);
  const lead = '<tr class="pr" data-id="'+p.number+'"><td class="id">#'+p.number+
    '</td><td><button aria-expanded="'+shown+'" title="'+esc(p.title)+'">'+esc(p.title)+'</button></td>'+
    '<td class="dim">'+esc(p.author || "—")+'</td>';
  let columns;
  if (view === "ci") {
    columns = [esc((p.headSha || "—").slice(0,8)),flag(checks[c.state]),
      c.total ? c.passed+" / "+c.total : "—",review];
  } else if (view==="release" || deployed(p)) {
    columns = ['<span class="violet">'+esc((p.mergeSha || "—").slice(0,8))+'</span>',
      flag(states[p.deployment.state]),when(p.deployment.deployedAt),elapsed(Model.duration(p))];
  } else {
    columns = [review,flag(checks[c.state]),signal(p),flag(states[p.deployment.state])];
  }
  return lead+columns.map(v=>'<td>'+v+'</td>').join("")+'</tr>'+(shown ? detail(p) : "");
}

function block(kind,rows) {
  const cmd = {
    watch:["watch",t("Open or awaiting a successful deployment","待合并或尚未确认上线")],
    live:["live",t("Confirmed deployments","已确认上线")],
    ci:["ci",t("Checks on the latest PR commit","PR 最新提交的检查")],
    release:["release",t("Deployment evidence for merged PRs","已合并 PR 的部署记录")]
  }[kind];
  const headers = {
    watch:[t("Review","评审"),"CI",t("Pipeline","进度"),t("Deployment","部署")],
    ci:["Head SHA","CI",t("Pass¹ / All","通过¹ / 总数"),t("Review","评审")],
    live:["Merge SHA",t("Deployment","部署"),t("Deployed at","上线时间"),t("Elapsed","耗时")]
  };
  const cols = ["PR",t("Title","标题"),t("Author","作者"),...(headers[kind] || headers.live)];
  const sizes = [7,0,10,15,10,15,11];
  return '<div class="cmd">prtoprod '+cmd[0]+' <span class="comment"># '+cmd[1]+' ('+rows.length+')</span></div>'+
    '<div class="scroll"><table><colgroup>'+sizes.map(w=>w?'<col style="width:'+w+'%">':'<col>').join("")+
    '</colgroup><thead><tr>'+cols.map(label=>'<th scope="col">'+label+'</th>').join("")+
    '</tr></thead><tbody>'+rows.map(row).join("")+'</tbody></table></div>';
}

function renderRows() {
  if (!data) return;
  const query = el("search").value.trim().toLowerCase();
  const filter = tab === "active" ? p=>!deployed(p) : options().find(([key]) => key === tab)[2];
  const rows = data.pullRequests.filter(p => filter(p) &&
    ["#"+p.number, p.title, p.author, p.branch, p.headSha, p.mergeSha].join(" ").toLowerCase().includes(query));
  rows.sort(el("sort").value === "slow" ?
    (a,b) => (Model.duration(b) ?? -1)-(Model.duration(a) ?? -1) :
    (a,b) => Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
  let html = "";
  if (stats) html = '<div class="stats">'+Stats.render(view,rows,zh)+'</div>';
  else if (view === "global") {
    const active = rows.filter(p=>!deployed(p)), live = rows.filter(deployed);
    if (active.length) html += block("watch",active);
    if (live.length) html += block("live",live);
    if (active.length) html += '<div class="key">'+t("Pipeline","进度")+' &nbsp; <span class="cyan">■ CI</span>  <span class="amber">■ '+
      t("Merge","合并")+'</span>  <span class="violet">■ '+t("Deploy","部署")+'</span>  <span class="green">■ '+
      t("Live","已上线")+'</span>  <span class="red">■ '+t("Failure","失败")+'</span></div>';
  } else {
    const set = view === "release" ? rows.filter(p=>!open(p)) : rows;
    if (set.length) {
      html = block(view,set);
      if (view === "ci") html += '<div class="key">'+t("¹ Includes skipped and neutral checks.","¹ 包含跳过或中立的检查。")+'</div>';
    }
  }
  if (!html) html = '<div class="empty">'+t("No matching PRs in this view. Try /clear.","当前视图无匹配项。输入 /clear 清除筛选。")+'</div>';
  el("output").innerHTML = html + '<div class="end" aria-hidden="true">$ <i class="cursor"></i></div>';
}

function selectView(next,showStats) {
  view = next;
  stats = showStats;
  tab = "all";
  render();
}
el("tabs").onclick = e => {
  const b=e.target.closest("button");
  if (b) selectView(b.dataset.view, b.dataset.stats === "1");
};
el("filters").onclick = e => {
  const b=e.target.closest("button");
  if (!b) return;
  tab=b.dataset.tab;
  if (view==="release" && tab==="open") view="global";
  render();
};
el("output").onclick = e => {
  const tr = e.target.closest(".pr");
  if (!tr) return;
  const n = Number(tr.dataset.id);
  if (expanded.has(n)) expanded.delete(n); else expanded.add(n);
  renderRows();
  if (!e.detail) el("output").querySelector('[data-id="'+n+'"] button').focus();
};

// A local dashboard prompt. Commands only change the view or open the file picker.
function execute(value) {
  const [name,...rest] = value.trim().replace(/^\/?(?:prtoprod\s+)?/i,"").split(/\s+/);
  const out=el("feedback");
  out.textContent="";
  switch(name.toLowerCase()) {
    case "ci": case "release": case "global":
      return selectView(name.toLowerCase(),rest.includes("--stats"));
    case "stats": return selectView(view,!stats);
    case "lang": return el("lang").click();
    case "import": return el("open").click();
    case "watch":
      view="global"; stats=false; tab="active";
      el("search").value="";
      return render();
    case "clear": case "status": case "live": case "issues":
      tab=({live:"deployed",issues:"issues"})[name.toLowerCase()] || "all";
      view="global";stats=false;
      el("search").value="";
      el("sort").value="updated";
      expanded.clear();
      return render();
    case "find":
      el("search").value=rest.join(" ");
      renderRows();
      if(!rest.length) el("search").focus();
      return;
    case "help": case "":
      out.textContent=t("Views   /global   /ci   /release   /stats\nFilter  /find <PR, author or SHA>   /live   /issues   /clear\nTools   /lang   /import   ·   Esc closes help",
        "页面   /global 总览   /ci 持续集成   /release 发布   /stats 切换统计\n筛选   /find <PR、作者或 SHA>   /live 已上线   /issues 异常   /clear 清除\n工具   /lang 切换语言   /import 导入   ·   Esc 关闭帮助");
      return;
    default: out.textContent=t("Unknown command. Try /help.","未知命令。输入 /help 查看帮助。");
  }
}
el("prompt").onsubmit=e=>{e.preventDefault();execute(el("command").value);el("command").value="";};
el("help").onclick=()=>{if(el("feedback").textContent)el("feedback").textContent="";else execute("/help");};
document.addEventListener("keydown",e=>{
  if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
  if (e.key==="Escape") {
    el("feedback").textContent="";
    el("command").value="";
  } else if (e.key==="/" && !e.target.matches("input,select,textarea")) {
    e.preventDefault();el("command").focus();el("command").value="/";
  }
});
el("lang").onclick = () => { zh = !zh; render(); };
el("search").oninput = el("sort").onchange = renderRows;
el("open").onclick = () => el("file").click();

function changeSource(mode, snapshot) {
  source = mode;
  data = snapshot;
  tab = "all";
  expanded.clear();
  el("feedback").textContent = "";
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
