/**
 * exporter.js - 一键导出引擎
 * 1. 导出标准 .json 题库包（方便同学一键导入）
 * 2. 一键导出独立单文件成品 HTML（零依赖、发微信群直接点开就能刷，完全复刻诊断学护眼体验）
 * 3. 下载标准 Excel 多题型导题模板 (.xlsx)
 */
(function (global) {
  function triggerDownload(blob, filename) {
    if (global.AndroidBridge && typeof global.AndroidBridge.saveBase64File === "function") {
      try {
        const reader = new FileReader();
        reader.onloadend = () => {
          if (reader.result) {
            global.AndroidBridge.saveBase64File(
              String(reader.result),
              filename,
              blob.type || "application/octet-stream"
            );
          }
        };
        reader.readAsDataURL(blob);
        return;
      } catch (e) {
        console.warn("AndroidBridge direct download fallback:", e);
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 200);
  }

  function exportFullBackupFile(payload) {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const filename = `暖灯全量数据备份-${stamp}.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    triggerDownload(blob, filename);
    return filename;
  }

  function safeFilename(name) {
    return String(name || "期末冲刺题库").replace(/[\\/:*?"<>|]/g, "_").trim();
  }

  function exportBankJSON(bank) {
    const payload = {
      schemaVersion: "1.0",
      exportedAt: new Date().toISOString(),
      name: bank.name,
      icon: bank.icon || "📘",
      accent: bank.accent || "#2D6A4F",
      desc: bank.desc || "",
      targetDays: bank.targetDays || (bank.plan ? bank.plan.length : 7),
      aiEnhanced: !!bank.aiEnhanced,
      questions: bank.questions || [],
      flashcards: bank.flashcards || [],
      plan: bank.plan || []
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    triggerDownload(blob, safeFilename(bank.name) + "-题库包.json");
  }

  async function downloadExcelTemplate() {
    if (!global.XLSX && global.AppParser && global.AppParser.ensureVendorLib) {
      try {
        await global.AppParser.ensureVendorLib("xlsx");
      } catch (e) {
        alert("Excel 组件加载失败，请检查网络后重试：" + e.message);
        return;
      }
    }
    if (!global.XLSX) {
      alert("Excel 组件未加载，请检查 vendor/xlsx.full.min.js");
      return;
    }
    const rows = [
      ["题型", "章节", "题干", "选项A", "选项B", "选项C", "选项D", "选项E", "答案", "解析", "题眼", "秒选"],
      ["单选题", "第一章 绪论", "肺结核大咯血最危险的并发症是", "休克", "播散", "窒息", "感染", "痉挛", "C", "血块堵住气道致窒息", "大咯血+最危险", "致死第一位永远是窒息"],
      ["多选题", "第二章 查体", "下列属于周围血管征的有", "水冲脉", "枪击音", "毛细血管搏动征", "奇脉", "", "ABC", "奇脉见于心包压塞", "周围血管征", "排除奇脉全选"],
      ["判断题", "第三章 检验", "普通肝素抗凝常规监测 PT/INR。", "", "", "", "", "", "错", "普通肝素监测 APTT", "普通肝素监测", "肝素看APTT，华法林看PT"],
      ["填空题", "第三章 检验", "毛细血管还原血红蛋白超过 ____ g/L 可出现发绀。", "", "", "", "", "", "50", "＞50g/L出现发绀", "发绀阈值", "死记数字 50"],
      ["简答题", "第四章 问诊", "简述主诉书写的基本要求。", "", "", "", "", "", "1.主要症状+持续时间；2.≤20字；3.不用诊断病名。", "", "主诉规范", "症状+时间，≤20字，不写病名"]
    ];
    const ws = global.XLSX.utils.aoa_to_sheet(rows);
    ws["!cols"] = [
      { wch: 10 }, { wch: 16 }, { wch: 36 }, { wch: 16 }, { wch: 16 }, { wch: 16 },
      { wch: 16 }, { wch: 12 }, { wch: 18 }, { wch: 24 }, { wch: 16 }, { wch: 24 }
    ];
    const wb = global.XLSX.utils.book_new();
    global.XLSX.utils.book_append_sheet(wb, ws, "标准导题模板");
    const out = global.XLSX.write(wb, { bookType: "xlsx", type: "array" });
    triggerDownload(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "万能冲刺刷题-标准Excel导题模板.xlsx");
  }

  /**
   * 导出独立单文件成品 HTML（完整内置护眼样式与全部 6 种题型、闪卡、路线、错题雷达）
   */
  function exportStandaloneHTML(bank) {
    const safeData = JSON.stringify({
      id: bank.id || "standalone",
      name: bank.name || "期末冲刺刷题",
      icon: bank.icon || "📘",
      desc: bank.desc || "",
      questions: bank.questions || [],
      flashcards: bank.flashcards || [],
      plan: bank.plan || []
    }).replace(/<\/script>/gi, "<\\/script>");

    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<title>${escapeHtml(bank.name)} · 期末冲刺刷题站</title>
<style>
  :root{--bg:#F5F0E6;--surface:#FFFDF8;--surface-2:#EFE9DC;--border:#E2D9C8;--text:#2C2A25;--muted:#6E6A60;--primary:#2D6A4F;--primary-soft:#E6F2EC;--accent:#B86B27;--accent-soft:#FDF1E5;--ok:#257A4B;--ok-bg:#E7F6EE;--err:#B83A3A;--err-bg:#FCECEC;--warn:#9A5B00;--warn-bg:#FFF5DC;--shadow:0 6px 24px rgba(55,45,25,.06);--fs:17px;}
  [data-theme="green"]{--bg:#E7F0E7;--surface:#F6FBF6;--surface-2:#DCE8DC;--border:#C7D9C7;--text:#223026;--muted:#586E5C;--primary:#24684A;--primary-soft:#D7EDE1;--accent:#A96623;--accent-soft:#F9EFE2;--ok:#1E7545;--ok-bg:#DCF3E5;--err:#B83B3B;--err-bg:#FBE9E9;--warn:#8F5500;--warn-bg:#FDF2D5;}
  [data-theme="dark"]{--bg:#16181D;--surface:#20232B;--surface-2:#2A2E38;--border:#353A47;--text:#E5E3DC;--muted:#9A9CA6;--primary:#52B788;--primary-soft:#1E352B;--accent:#E6A15C;--accent-soft:#362A1E;--ok:#52C48A;--ok-bg:#1B3328;--err:#F07373;--err-bg:#3A2225;--warn:#F2BE5C;--warn-bg:#382E1C;--shadow:0 8px 28px rgba(0,0,0,.35);}
  *{box-sizing:border-box}html,body{margin:0;padding:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;font-size:var(--fs);line-height:1.75;transition:background .2s,color .2s}
  .topbar{position:sticky;top:0;z-index:30;background:var(--surface);border-bottom:1px solid var(--border);padding:10px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  .brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:1rem}
  .badge-rank{font-size:.78rem;font-weight:600;background:var(--primary-soft);color:var(--primary);padding:3px 10px;border-radius:999px}
  .controls{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  .icon-btn{border:1px solid var(--border);background:var(--surface-2);color:var(--text);border-radius:10px;padding:5px 10px;font-size:.82rem;cursor:pointer}
  .icon-btn.active{background:var(--primary);color:#fff;border-color:var(--primary)}
  .wrap{max-width:780px;margin:0 auto;padding:18px 16px 72px}
  .tabs{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:18px}
  .tab{border:1px solid var(--border);background:var(--surface);color:var(--muted);border-radius:14px;padding:10px 6px;font-size:.88rem;font-weight:600;cursor:pointer;text-align:center}
  .tab.active{background:var(--primary);color:#fff;border-color:var(--primary)}
  .filter-bar{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:12px 14px;margin-bottom:16px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .filter-bar select{background:var(--surface-2);color:var(--text);border:1px solid var(--border);border-radius:10px;padding:6px 10px;font-size:.85rem}
  .pill-toggle{border:1px solid var(--border);background:var(--surface-2);color:var(--text);border-radius:999px;padding:5px 12px;font-size:.82rem;cursor:pointer}
  .pill-toggle.on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);font-weight:600}
  .card{background:var(--surface);border:1px solid var(--border);border-radius:20px;padding:24px;box-shadow:var(--shadow)}
  @media(max-width:600px){.card{padding:18px 16px}.tabs{grid-template-columns:repeat(2,1fr)}}
  .q-meta{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:14px;font-size:.82rem;color:var(--muted)}
  .tag-group{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
  .tag{background:var(--surface-2);color:var(--text);padding:2px 9px;border-radius:8px;font-weight:600;font-size:.78rem}
  .tag.primary{background:var(--primary-soft);color:var(--primary)}.tag.multi{background:var(--accent-soft);color:var(--accent)}.tag.warn{background:var(--warn-bg);color:var(--warn)}
  .progress-line{height:6px;border-radius:999px;background:var(--surface-2);overflow:hidden;margin-bottom:18px}
  .progress-fill{height:100%;background:var(--primary);border-radius:999px;transition:width .25s}
  .shared-box{background:var(--surface-2);border-left:4px solid var(--primary);border-radius:10px;padding:12px 15px;margin-bottom:16px;font-size:.92rem;white-space:pre-line}
  .stem{font-size:1.08rem;font-weight:600;margin:0 0 18px;white-space:pre-line}
  .opts{display:flex;flex-direction:column;gap:11px}
  .opts.judge-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
  .opt{display:flex;align-items:flex-start;gap:12px;text-align:left;width:100%;padding:13px 16px;border-radius:14px;border:1.5px solid var(--border);background:var(--surface);color:var(--text);font-size:.98rem;line-height:1.6;cursor:pointer}
  .opt.multi-box .opt-key{border-radius:8px}
  .opt.selected{border-color:var(--primary);background:var(--primary-soft)}
  .opt-key{flex-shrink:0;width:28px;height:28px;border-radius:50%;background:var(--surface-2);display:inline-flex;align-items:center;justify-content:center;font-weight:700;font-size:.85rem}
  .opt.correct{border-color:var(--ok);background:var(--ok-bg)}.opt.correct .opt-key{background:var(--ok);color:#fff}
  .opt.wrong{border-color:var(--err);background:var(--err-bg)}.opt.wrong .opt-key{background:var(--err);color:#fff}
  .opt.missed{border-style:dashed;border-color:var(--warn);background:var(--warn-bg)}
  .input-box,.text-area{width:100%;padding:11px 14px;border-radius:12px;border:1.5px solid var(--border);background:var(--surface);color:var(--text);font-size:.96rem;font-family:inherit}
  .explain-box{margin-top:18px;border-radius:14px;padding:15px 18px;background:var(--surface-2);border:1px solid var(--border)}
  .exp-head{font-weight:700;margin-bottom:8px}.exp-head.ok{color:var(--ok)}.exp-head.err{color:var(--err)}
  .exp-row{margin:6px 0;font-size:.94rem;white-space:pre-line}.exp-label{font-weight:700;color:var(--primary);margin-right:6px}
  .warn-banner{margin-top:10px;padding:10px 12px;border-radius:10px;background:var(--warn-bg);color:var(--warn);font-size:.88rem;font-weight:600}
  .actions{margin-top:18px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
  .btn{border:1px solid var(--border);background:var(--surface-2);color:var(--text);border-radius:12px;padding:9px 16px;font-size:.9rem;font-weight:600;cursor:pointer}
  .btn.primary{background:var(--primary);color:#fff;border-color:var(--primary)}
  .btn.ok{background:var(--ok);color:#fff;border-color:var(--ok)}.btn.err{background:var(--err);color:#fff;border-color:var(--err)}
  .btn.star-on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent)}
  .jump-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(38px,1fr));gap:6px;margin-top:14px;max-height:220px;overflow-y:auto;padding-top:10px;border-top:1px solid var(--border)}
  .j-dot{border:1px solid var(--border);background:var(--surface);color:var(--muted);border-radius:8px;padding:5px 0;font-size:.78rem;text-align:center;cursor:pointer}
  .j-dot.cur{border:2px solid var(--primary);color:var(--primary);font-weight:700}.j-dot.ok{background:var(--ok-bg);color:var(--ok);border-color:var(--ok)}.j-dot.err{background:var(--err-bg);color:var(--err);border-color:var(--err)}
  .flashcard{min-height:260px;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;cursor:pointer;padding:32px 24px;position:relative}
  .fc-front{font-size:1.22rem;font-weight:700}.fc-back{font-size:1rem;text-align:left;white-space:pre-line;width:100%;background:var(--surface-2);padding:16px 18px;border-radius:14px;border-left:4px solid var(--primary)}
  .day-list{display:flex;flex-direction:column;gap:12px}.day-card{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:16px 18px;display:flex;flex-direction:column;gap:8px}
  .day-top{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.day-title{font-weight:700}.day-tips{margin:0;padding-left:18px;font-size:.88rem;color:var(--muted)}
  .stats-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:16px}@media(max-width:600px){.stats-grid{grid-template-columns:repeat(2,1fr)}}
  .stat-box{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:14px 12px;text-align:center}.stat-num{font-size:1.35rem;font-weight:800;color:var(--primary)}.stat-lbl{font-size:.78rem;color:var(--muted)}
  .chap-row{display:flex;align-items:center;gap:10px;margin:9px 0;font-size:.88rem}.chap-name{width:130px;flex-shrink:0;font-weight:600}.chap-bar{flex:1;height:10px;background:var(--surface-2);border-radius:999px;overflow:hidden}.chap-bar>div{height:100%;background:var(--primary)}.chap-stat{width:92px;text-align:right;font-size:.8rem;color:var(--muted)}
  .toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:var(--text);color:var(--surface);padding:9px 18px;border-radius:999px;font-size:.86rem;font-weight:600;opacity:0;pointer-events:none;transition:opacity .2s;z-index:99}.toast.show{opacity:1}
</style>
</head>
<body>
<div class="topbar">
  <div class="brand"><span>${escapeHtml(bank.icon || "📘")} ${escapeHtml(bank.name)}</span><span class="badge-rank" id="rankBadge">冲刺中</span></div>
  <div class="controls">
    <button class="icon-btn" id="thWarm" onclick="setTheme('warm')">📜 暖纸</button>
    <button class="icon-btn" id="thGreen" onclick="setTheme('green')">🌿 柔绿</button>
    <button class="icon-btn" id="thDark" onclick="setTheme('dark')">🌙 夜间</button>
    <button class="icon-btn" onclick="stepFont(-1)">A-</button>
    <button class="icon-btn" onclick="stepFont(1)">A+</button>
  </div>
</div>
<div class="wrap">
  <div class="tabs">
    <button class="tab active" id="tabQuiz" onclick="switchTab('quiz')">📝 刷题冲刺</button>
    <button class="tab" id="tabCards" onclick="switchTab('cards')">⚡ 题眼闪卡</button>
    <button class="tab" id="tabPlan" onclick="switchTab('plan')">📅 冲刺路线</button>
    <button class="tab" id="tabWrong" onclick="switchTab('wrong')">📕 错题统计</button>
  </div>
  <div id="viewQuiz">
    <div class="filter-bar">
      <select id="fDay" onchange="applyFilter()"><option value="all">📅 全部天数</option></select>
      <select id="fChap" onchange="applyFilter()"><option value="all">📚 全部章节</option></select>
      <select id="fType" onchange="applyFilter()"><option value="all">🎯 全部题型</option></select>
      <select id="fState" onchange="applyFilter()"><option value="all">全部状态</option><option value="todo">仅看未做</option><option value="wrong">仅看错题</option><option value="star">仅看收藏</option></select>
      <button class="pill-toggle" id="btnRecite" onclick="toggleRecite()">👁️ 背题</button>
      <button class="pill-toggle" id="btnShuffle" onclick="toggleShuffle()">🔀 乱序</button>
      <button class="pill-toggle" id="btnDedup" onclick="toggleDedup()">✨ 去重</button>
    </div>
    <div id="quizHost"></div>
  </div>
  <div id="viewCards" style="display:none"><div id="fcHost"></div></div>
  <div id="viewPlan" style="display:none"><div class="day-list" id="planHost"></div></div>
  <div id="viewWrong" style="display:none">
    <div class="stats-grid" id="statsGrid"></div>
    <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px"><strong>📊 各章节掌握雷达</strong><div><button class="btn primary" onclick="jumpWrong()">🔥 只刷错题</button> <button class="btn" onclick="startMock()">🎲 随机50题</button></div></div><div id="chapStats"></div></div>
  </div>
</div>
<div class="toast" id="toast"></div>
<script>
const APP_DATA = ${safeData};
const STORE_KEY = "standalone_sprint_" + (APP_DATA.id || "bank");
const QS = APP_DATA.questions || [], FCS = APP_DATA.flashcards || [], PLAN = APP_DATA.plan || [];
let state = (function(){try{const r=localStorage.getItem(STORE_KEY);if(r)return JSON.parse(r);}catch(e){}return{theme:"warm",fs:17,answers:{},wrongSet:{},stars:{},fcKnown:{},streak:0};})();
let filtered=[...QS],curIdx=0,recite=false,shuffle=false,dedup=false,showJump=false,multiDraft=new Set(),subReveal=false,fcIdx=0,fcFlip=false;
const esc=s=>String(s||"").replace(/[&<>"]/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m]));
const save=()=>{try{localStorage.setItem(STORE_KEY,JSON.stringify(state));}catch(e){}updateHead();};
const toast=m=>{const e=document.getElementById("toast");e.textContent=m;e.classList.add("show");clearTimeout(window._t);window._t=setTimeout(()=>e.classList.remove("show"),1800);};
function setTheme(t){state.theme=t;document.documentElement.setAttribute("data-theme",t==="warm"?"":t);["Warm","Green","Dark"].forEach(x=>document.getElementById("th"+x).classList.toggle("active",t===x.toLowerCase()));save();}
function stepFont(d){const sz=[15,17,19,21];let i=sz.indexOf(state.fs);if(i<0)i=1;state.fs=sz[Math.max(0,Math.min(sz.length-1,i+d))];document.documentElement.style.setProperty("--fs",state.fs+"px");save();}
function updateHead(){const ok=Object.values(state.answers).filter(x=>x.correct).length;document.getElementById("rankBadge").textContent=\`已对 \${ok}/\${QS.length}\`+(state.streak>=3?\` · 🔥\${state.streak}连击\`:"");}
function initFilters(){
  const fD=document.getElementById("fDay");[...new Set(QS.map(q=>q.day))].sort((a,b)=>a-b).forEach(d=>{const o=document.createElement("option");o.value=d;o.textContent=\`Day \${d} (\${QS.filter(q=>q.day===d).length}题)\`;fD.appendChild(o);});
  const fC=document.getElementById("fChap");[...new Set(QS.map(q=>q.chapter))].forEach(c=>{const o=document.createElement("option");o.value=c;o.textContent=\`\${c} (\${QS.filter(q=>q.chapter===c).length}题)\`;fC.appendChild(o);});
  const fT=document.getElementById("fType");[...new Set(QS.map(q=>q.typeLabel||q.type))].forEach(t=>{const o=document.createElement("option");o.value=t;o.textContent=t;fT.appendChild(o);});
}
function applyFilter(limit){
  const d=document.getElementById("fDay").value,c=document.getElementById("fChap").value,t=document.getElementById("fType").value,st=document.getElementById("fState").value;
  filtered=QS.filter(q=>(d==="all"||String(q.day)===d)&&(c==="all"||q.chapter===c)&&(t==="all"||(q.typeLabel||q.type)===t)&&(!dedup||!q.dup)&&(st==="all"||(st==="todo"&&!state.answers[q.id])||(st==="wrong"&&state.wrongSet[q.id])||(st==="star"&&state.stars[q.id])));
  if(shuffle)filtered=[...filtered].sort(()=>Math.random()-.5);
  if(limit)filtered=filtered.slice(0,limit);
  curIdx=0;multiDraft.clear();subReveal=false;renderQuiz();
}
function toggleRecite(){recite=!recite;document.getElementById("btnRecite").classList.toggle("on",recite);renderQuiz();}
function toggleShuffle(){shuffle=!shuffle;document.getElementById("btnShuffle").classList.toggle("on",shuffle);applyFilter();}
function toggleDedup(){dedup=!dedup;document.getElementById("btnDedup").classList.toggle("on",dedup);applyFilter();}
function renderQuiz(){
  const host=document.getElementById("quizHost");
  if(!filtered.length){host.innerHTML='<div class="card" style="text-align:center;padding:36px">🎉 当前筛选条件下没有题目了！</div>';return;}
  const q=filtered[curIdx],rec=state.answers[q.id],rev=recite||!!rec||subReveal,pct=Math.round(((curIdx+1)/filtered.length)*100);
  let body="";
  if(q.type==="blank"||q.type==="short"){
    body=\`<textarea class="text-area" id="subInp" rows="\${q.type==='blank'?2:4}" placeholder="\${q.type==='blank'?'输入填空答案（多空用分号隔开），也可直接点查看答案...':'可先在脑中或此处列出采分要点，再对照参考答案自评...'}">\${esc(rec?.userText||"")}</textarea>
    <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
      \${!rev?'<button class="btn primary" onclick="subReveal=true;renderQuiz()">👀 查看参考答案</button>':""}
      \${rev&&!rec?'<button class="btn ok" onclick="rateSub(true)">✅ 我答对了（掌握）</button><button class="btn err" onclick="rateSub(false)">❌ 没背熟（入错题）</button>':""}
    </div>\`;
  } else {
    const isM=q.type==="multi",isJ=q.type==="judge",ansSet=new Set(String(q.ans||"").split("")),chSet=new Set(String(rec?.choice||"").split(""));
    body=\`<div class="opts \${isJ?'judge-grid':''}">\`+q.opts.map((o,i)=>{
      const L=String.fromCharCode(65+i);let cls="opt"+(isM?" multi-box":"");
      if(rev){if(ansSet.has(L)){cls+=" correct";if(isM&&rec&&!chSet.has(L))cls+=" missed";}else if(chSet.has(L))cls+=" wrong";}
      else if(isM&&multiDraft.has(L))cls+=" selected";
      return \`<button class="\${cls}" onclick="pick('\${L}')"><span class="opt-key">\${L}</span><span>\${esc(o.replace(/^[A-Z][\\.．、\\)\\）]\\s*/i,''))}</span></button>\`;
    }).join("")+\`</div>\`;
    if(isM&&!rev)body+=\`<div style="margin-top:12px;display:flex;gap:8px"><button class="btn primary" onclick="submitMulti()">✅ 提交多选（已选：\${[...multiDraft].sort().join("")||"无"}）</button><button class="btn" onclick="multiDraft.clear();renderQuiz()">清空</button></div>\`;
  }
  const exp=rev?\`<div class="explain-box"><div class="exp-head \${rec?(rec.correct?'ok':'err'):''}">\${rec?(rec.correct?'✅ 已掌握':'❌ 已加入错题本'):'📖 参考答案'}：\${esc(q.ans)}</div>\${q.cue?\`<div class="exp-row"><span class="exp-label">🎯 题眼</span>\${esc(q.cue)}</div>\`:""}\${q.tip?\`<div class="exp-row"><span class="exp-label">💡 秒选</span>\${esc(q.tip)}</div>\`:""}\${q.origExp?\`<div class="exp-row" style="color:var(--muted)"><span class="exp-label">📎 原解析</span>\${esc(q.origExp)}</div>\`:""}\${q.warn?\`<div class="warn-banner">\${esc(q.warn)}</div>\`:""}</div>\`:"";
  const jmp=showJump?\`<div class="jump-grid">\`+filtered.map((it,idx)=>{const a=state.answers[it.id];return \`<div class="j-dot \${idx===curIdx?'cur':''} \${a?(a.correct?'ok':'err'):''}" onclick="curIdx=\${idx};multiDraft.clear();subReveal=false;renderQuiz()">\${it.num}</div>\`;}).join("")+\`</div>\`:"";
  host.innerHTML=\`<div class="card"><div class="q-meta"><div class="tag-group"><span class="tag primary">Q\${q.num}</span><span class="tag \${q.type==='multi'?'multi':''}">\${esc(q.typeLabel||q.type)}</span><span class="tag">Day \${q.day} · \${esc(q.chapter)}</span></div><div>\${curIdx+1} / \${filtered.length}</div></div><div class="progress-line"><div class="progress-fill" style="width:\${pct}%"></div></div>\${q.shared?\`<div class="shared-box">\${esc(q.shared)}</div>\`:""}<h2 class="stem">\${esc(q.stem)}</h2>\${body}\${exp}<div class="actions"><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn \${state.stars[q.id]?'star-on':''}" onclick="toggleStar('\${q.id}')">\${state.stars[q.id]?'⭐ 已收藏':'☆ 标难'}</button>\${rec?\`<button class="btn" onclick="delete state.answers['\${q.id}'];subReveal=false;save();renderQuiz()">↺ 重做</button>\`:""}<button class="btn" onclick="showJump=!showJump;renderQuiz()"># 题卡</button></div><div style="display:flex;gap:8px"><button class="btn" onclick="move(-1)" \${curIdx===0?'disabled':''}>← 上一题</button><button class="btn primary" onclick="move(1)">下一题 →</button></div></div>\${jmp}</div>\`;
}
function pick(L){const q=filtered[curIdx];if(recite||state.answers[q.id])return;if(q.type==="multi"){multiDraft.has(L)?multiDraft.delete(L):multiDraft.add(L);renderQuiz();return;}const ok=L===q.ans;state.answers[q.id]={choice:L,correct:ok};if(ok){state.streak=(state.streak||0)+1;delete state.wrongSet[q.id];}else{state.streak=0;state.wrongSet[q.id]=true;}save();renderQuiz();}
function submitMulti(){const q=filtered[curIdx];if(!multiDraft.size){toast("请至少选一项");return;}const ch=[...multiDraft].sort().join(""),ok=ch===q.ans;state.answers[q.id]={choice:ch,correct:ok};if(ok){state.streak=(state.streak||0)+1;delete state.wrongSet[q.id];}else{state.streak=0;state.wrongSet[q.id]=true;}multiDraft.clear();save();renderQuiz();}
function rateSub(ok){const q=filtered[curIdx],t=document.getElementById("subInp")?.value||"";state.answers[q.id]={choice:ok?"掌握":"未熟",userText:t,correct:ok};if(ok){state.streak=(state.streak||0)+1;delete state.wrongSet[q.id];}else{state.streak=0;state.wrongSet[q.id]=true;}save();renderQuiz();}
function toggleStar(id){state.stars[id]?delete state.stars[id]:state.stars[id]=true;save();renderQuiz();}
function move(d){const n=curIdx+d;if(n>=0&&n<filtered.length){curIdx=n;multiDraft.clear();subReveal=false;renderQuiz();window.scrollTo({top:0,behavior:"smooth"});}}
function renderCards(){const h=document.getElementById("fcHost");if(!FCS.length){h.innerHTML='<div class="card" style="text-align:center;padding:36px">本题库暂无闪卡</div>';return;}const c=FCS[fcIdx];h.innerHTML=\`<div class="card flashcard" onclick="fcFlip=!fcFlip;renderCards()"><div style="font-size:.82rem;color:var(--muted);margin-bottom:10px">\${esc(c.cat)} · \${fcIdx+1}/\${FCS.length}</div>\${fcFlip?\`<div style="font-weight:600;margin-bottom:10px">\${esc(c.front)}</div><div class="fc-back">\${esc(c.back)}</div>\`:\`<div class="fc-front">\${esc(c.front)}</div>\`}</div><div class="actions"><button class="btn" onclick="if(fcIdx>0){fcIdx--;fcFlip=false;renderCards()}">← 上一张</button><button class="btn primary" onclick="state.fcKnown[\${fcIdx}]=true;save();if(fcIdx<FCS.length-1){fcIdx++;fcFlip=false;}renderCards()">✅ 记住了</button><button class="btn" onclick="if(fcIdx<FCS.length-1){fcIdx++;fcFlip=false;renderCards()}">下一张 →</button></div>\`;}
function renderPlan(){document.getElementById("planHost").innerHTML=PLAN.map(p=>{const qs=QS.filter(q=>q.day===p.day);return \`<div class="day-card"><div class="day-top"><div><div class="day-title">Day \${p.day} · \${esc(p.title)}</div><div style="font-size:.84rem;color:var(--muted)">\${esc(p.focus)}</div></div>\${qs.length?\`<button class="btn primary" onclick="document.getElementById('fDay').value='\${p.day}';switchTab('quiz');applyFilter()">刷今日 \${qs.length} 题 →</button>\`:\`<button class="btn primary" onclick="jumpWrong()">清错题/模考 →</button>\`}</div><ul class="day-tips">\${(p.tips||[]).map(t=>\`<li>\${esc(t)}</li>\`).join("")}</ul></div>\`;}).join("");}
function renderWrong(){const done=Object.keys(state.answers).length,ok=Object.values(state.answers).filter(x=>x.correct).length,w=Object.keys(state.wrongSet).length;document.getElementById("statsGrid").innerHTML=\`<div class="stat-box"><div class="stat-num">\${done}/\${QS.length}</div><div class="stat-lbl">已刷题目</div></div><div class="stat-box"><div class="stat-num">\${done?Math.round(ok/done*100):0}%</div><div class="stat-lbl">正确率</div></div><div class="stat-box"><div class="stat-num" style="color:var(--err)">\${w}</div><div class="stat-lbl">待清错题</div></div><div class="stat-box"><div class="stat-num">\${Object.keys(state.fcKnown).length}/\${FCS.length}</div><div class="stat-lbl">闪卡掌握</div></div>\`;document.getElementById("chapStats").innerHTML=[...new Set(QS.map(q=>q.chapter))].map(c=>{const l=QS.filter(q=>q.chapter===c),o=l.filter(q=>state.answers[q.id]?.correct).length;return \`<div class="chap-row"><span class="chap-name">\${esc(c)}</span><div class="chap-bar"><div style="width:\${Math.round(o/l.length*100)}%"></div></div><span class="chap-stat">对 \${o}/\${l.length}</span></div>\`;}).join("");}
function jumpWrong(){document.getElementById("fDay").value="all";document.getElementById("fChap").value="all";document.getElementById("fType").value="all";document.getElementById("fState").value="wrong";switchTab("quiz");applyFilter();}
function startMock(){shuffle=true;document.getElementById("btnShuffle").classList.add("on");document.getElementById("fDay").value="all";document.getElementById("fChap").value="all";document.getElementById("fState").value="all";switchTab("quiz");applyFilter(50);toast("已开启随机50题模考");}
function switchTab(n){["quiz","cards","plan","wrong"].forEach(k=>{document.getElementById("view"+k[0].toUpperCase()+k.slice(1)).style.display=k===n?"":"none";document.getElementById("tab"+k[0].toUpperCase()+k.slice(1)).classList.toggle("active",k===n);});if(n==="cards")renderCards();if(n==="plan")renderPlan();if(n==="wrong")renderWrong();}
(function(){let sx=0,sy=0;document.addEventListener("touchstart",e=>{if(e.touches.length===1){sx=e.touches[0].clientX;sy=e.touches[0].clientY;}},{passive:true});document.addEventListener("touchend",e=>{if(!e.changedTouches||!e.changedTouches.length)return;const dx=e.changedTouches[0].clientX-sx,dy=e.changedTouches[0].clientY-sy;if(Math.abs(dx)<65||Math.abs(dx)<Math.abs(dy)*1.5)return;if(document.getElementById("viewQuiz").style.display!=="none"){move(dx<0?1:-1);}else if(document.getElementById("viewCards").style.display!=="none"){if(dx<0&&fcIdx<FCS.length-1){fcIdx++;fcFlip=false;renderCards();}else if(dx>0&&fcIdx>0){fcIdx--;fcFlip=false;renderCards();}}},{passive:true});})();
document.documentElement.style.setProperty("--fs",state.fs+"px");setTheme(state.theme||"warm");initFilters();updateHead();applyFilter();
</script>
</body>
</html>`;

    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    triggerDownload(blob, safeFilename(bank.name) + "-独立冲刺站.html");
  }

  function escapeHtml(s) {
    return String(s || "").replace(/[&<>"]/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[m]));
  }

  global.AppExporter = {
    exportBankJSON,
    exportFullBackupFile,
    exportStandaloneHTML,
    downloadExcelTemplate
  };
})(window);
