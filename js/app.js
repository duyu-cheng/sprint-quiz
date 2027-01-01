/**
 * app.js - 万能期末冲刺刷题站 主控制器
 * 涵盖：多科目首页看板、6大题型刷题工作台、题眼闪卡、N天冲刺路线、错题雷达、
 *       万能文件/文本导题向导、BYOK AI 批量/单题增强 & 零 Key 提示词接力。
 */
(function (global) {
  const Store = global.AppStore;
  const Parser = global.AppParser;
  const AI = global.AppAI;
  const Exporter = global.AppExporter;
  const CloudSync = global.AppSync;

  const APP_WEB_VERSION = "4.24";
  const APP_WEB_VERSION_CODE = 64;
  const DEFAULT_APK_URL = "https://nuandeng.top/apk";
  const REMOTE_OTA_MANIFESTS = [
    "https://api.nuandeng.top/ota/ota-manifest.json",
    "https://edgeone.gh-proxy.com/https://raw.githubusercontent.com/duyu-cheng/sprint-quiz/main/ota-manifest.json",
    "https://gh-proxy.com/https://raw.githubusercontent.com/duyu-cheng/sprint-quiz/main/ota-manifest.json",
    "https://ghproxy.net/https://raw.githubusercontent.com/duyu-cheng/sprint-quiz/main/ota-manifest.json",
    "https://duyu-cheng.github.io/sprint-quiz/ota-manifest.json",
    "https://fastly.jsdelivr.net/gh/duyu-cheng/sprint-quiz@main/ota-manifest.json",
    "https://cdn.jsdelivr.net/gh/duyu-cheng/sprint-quiz@main/ota-manifest.json",
    "https://gcore.jsdelivr.net/gh/duyu-cheng/sprint-quiz@main/ota-manifest.json"
  ];
  let pendingBackupPayload = null;
  let otaPendingInfo = null; // { version, changelog } when OTA downloaded and waiting reload
  let syncCodeVisible = false;

  let prefs = Store.getPrefs();
  let banks = [];
  let currentBank = null;
  let progress = null;

  // 刷题视图状态
  let filtered = [];
  let curIdx = 0;
  let reciteMode = false;
  let shuffleMode = false;
  let dedupMode = false;
  let showJump = false;
  let jumpFilter = "all"; // all | todo | wrong | star
  let wrongSessionMode = false;
  let wrongSessionDone = {}; // { [qId]: true } 本轮错题重做中已重新作答的题
  let wrongPrevChoice = {};  // { [qId]: "A" } 进入错题重做前上次的误选记录
  let wrongTagFilter = "";   // "" | "__untagged__" | 错因标签名（如 "蒙对" / "概念混淆"）
  let noteSheetState = { qId: null, imgs: [] };
  const PRESET_WRONG_TAGS = ["知识点不会", "概念混淆", "粗心看错", "思路偏差", "蒙错"];
  let multiDraft = new Set();
  let subReveal = false;
  let lastAiGrade = null; // { qId, result }
  let loadingSingleAI = false;

  // v3.2 黄金组合：4格秒懂 AI 精讲 + 变式自测 + 多轮问 AI 老师
  let tipFreqMap = {};
  let killerDraftMap = {}; // { [qId]: draftObj }
  let variantMap = {};     // { [qId]: { loading, data, picked } }
  let tutorState = { qId: null, messages: [], loading: false };

  // v4.0 原生 4-Tab 壳状态 + 题库方案 1 公共库缓存
  let mainTab = "home"; // home | banks | cards | me
  let quizReturnTarget = "shell"; // shell | hub
  let publicCatalogCache = null; // { version, categories, banks: [...] }
  let publicBankCat = "all"; // all | 大学期末 | 河北专升本
  let publicBankSub = "all"; // all | 专业课 | 公共课 ...
  let actionBankId = null;

  // 闪卡状态
  let fcFiltered = [];
  let fcIdx = 0;
  let fcFlipped = false;
  let fcOnlyTodo = false;

  // 导入状态
  let importAppendMode = false;
  let pendingParse = null;
  let aiAbortController = null;

  // v2.0 移动端与 PWA 状态
  let activeTabName = "quiz";
  let mobileFiltersOpen = false;
  let deferredInstallPrompt = null;
  const PWA_DISMISS_KEY = "sqs_pwa_dismiss_v2";

  // v2.1 修题编辑器与题目管理状态
  let editingQId = null; // null 表示新增
  let eqOptDrafts = [];  // ["选项1", "选项2", ...]
  let eqAnsDraft = "";   // "C" / "ACD" / "A" / "B" / text
  let mqFilter = "all";  // all | noans | nocue | warn | dup

  function esc(s) {
    return String(s || "").replace(/[&<>"]/g, (m) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
    }[m]));
  }

  function formatRichText(s) {
    return esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }

  function rebuildTipFreqMap() {
    tipFreqMap = {};
    if (!currentBank || !Array.isArray(currentBank.questions)) return;
    currentBank.questions.forEach((q) => {
      const t = String(q.tip || "").trim();
      if (t.length > 8) tipFreqMap[t] = (tipFreqMap[t] || 0) + 1;
    });
  }

  function isRedeemActive(cfg) {
    const c = cfg || Store.getAIConfig();
    return !!(c && c.mode === "redeem" && String(c.redeemCode || "").trim().length >= 8);
  }

  function hasAIConfigured() {
    const cfg = Store.getAIConfig();
    if (isRedeemActive(cfg)) return true;
    return !!(cfg.mode === "byok" && (cfg.apiKey || cfg.preset === "ollama"));
  }

  function toast(msg, duration) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => el.classList.remove("show"), duration || 2200);
  }

  function copyText(txt, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => toast(okMsg || "✅ 已复制到剪贴板"));
    } else {
      const ta = document.createElement("textarea");
      ta.value = txt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      toast(okMsg || "✅ 已复制到剪贴板");
    }
  }

  // ========= 主题 & 字号 =========
  function setTheme(t) {
    prefs.theme = t;
    document.documentElement.setAttribute("data-theme", t === "warm" ? "" : t);
    ["Warm", "Green", "Dark"].forEach((x) => {
      const low = x.toLowerCase();
      ["th", "shTh", "meTh"].forEach((pre) => {
        const el = document.getElementById(pre + x);
        if (el) el.classList.toggle("active", t === low);
      });
    });
    const themeNames = { warm: "暖纸", green: "柔绿", dark: "夜间" };
    const hBtn = document.getElementById("homeThemeBtn");
    if (hBtn) hBtn.textContent = themeNames[t] || "暖纸";
    const rBtn = document.getElementById("railThemeBtn");
    if (rBtn) rBtn.textContent = themeNames[t] || "暖纸";
    const metaTheme = document.getElementById("metaThemeColor");
    if (metaTheme) {
      const colorMap = { warm: "#F5F0E6", green: "#E7F0E7", dark: "#16181D" };
      metaTheme.setAttribute("content", colorMap[t] || "#F5F0E6");
    }
    Store.savePrefs(prefs);
  }

  function cycleTheme() {
    const order = ["warm", "green", "dark"];
    const next = order[(order.indexOf(prefs.theme || "warm") + 1) % order.length];
    setTheme(next);
    const labels = { warm: "暖纸护眼", green: "柔绿护眼", dark: "夜间深色" };
    toast("已切换：" + labels[next]);
  }

  function setExactFont(px) {
    prefs.fs = px;
    document.documentElement.style.setProperty("--fs", px + "px");
    Store.savePrefs(prefs);
    toast("字号已调为 " + px + "px");
  }

  function stepFont(d) {
    const sizes = [15, 17, 19, 21];
    let idx = sizes.indexOf(prefs.fs);
    if (idx < 0) idx = 1;
    idx = Math.max(0, Math.min(sizes.length - 1, idx + d));
    prefs.fs = sizes[idx];
    document.documentElement.style.setProperty("--fs", prefs.fs + "px");
    Store.savePrefs(prefs);
    toast("字号已调为 " + prefs.fs + "px");
  }

  function refreshAITopBadge() {
    const cfg = Store.getAIConfig();
    const redeemOn = isRedeemActive(cfg);
    const byokOn = !redeemOn && cfg.mode === "byok" && (!!cfg.apiKey || cfg.preset === "ollama");
    const ready = redeemOn || byokOn;
    const meta = cfg.redeemMeta || null;
    const btn = document.getElementById("btnAICfgTop");
    if (btn) {
      if (redeemOn) {
        const leftTxt = meta && meta.quotaLeft !== undefined ? `剩 ${meta.quotaLeft} 点` : "已激活";
        btn.textContent = `⚡ ${leftTxt}`;
        btn.title = `当前使用 8 位 AI 兑换码（${meta?.planLabel || "AI 能量码"}）`;
      } else {
        btn.textContent = byokOn ? "🤖 AI 已就绪" : "🤖 AI 配置";
        btn.title = byokOn ? `当前模型：${cfg.model}` : "点击输入 8 位兑换码或配置 API Key";
      }
    }
    const meAI = document.getElementById("meAIStatus");
    if (meAI) {
      if (redeemOn) {
        if (meta && meta.quotaLeft !== undefined) {
          meAI.textContent = meta.quotaLeft > 0 ? `⚡ 剩 ${meta.quotaLeft} 点` : "🎁 点数已用完";
        } else {
          meAI.textContent = "🎁 兑换码已激活";
        }
      } else if (byokOn) {
        meAI.textContent = `已就绪 · ${cfg.model}`;
      } else {
        meAI.textContent = "未配置";
      }
    }
  }

  // ========= v4.0 原生 4-Tab 主壳（首页 / 题库 / 闪卡 / 我的） =========
  function closeSheet(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove("open");
  }

  function getActiveBank() {
    if (!banks.length) return null;
    if (prefs.activeBankId) {
      const hit = banks.find((b) => b.id === prefs.activeBankId);
      if (hit) return hit;
    }
    return banks[0];
  }

  function setActiveBankId(id) {
    prefs.activeBankId = id;
    Store.savePrefs(prefs);
  }

  function updateGreetingAndCountdown() {
    const h = new Date().getHours();
    const greet = h < 6 ? "夜深了，冲刺中" : h < 11 ? "早上好，冲刺中" : h < 14 ? "中午好，冲刺中" : h < 18 ? "下午好，冲刺中" : "晚上好，冲刺中";
    const gEl = document.getElementById("homeGreeting");
    if (gEl) gEl.textContent = greet;

    const cTxt = document.getElementById("homeCountdownTxt");
    const meVal = document.getElementById("meExamDateVal");
    const dStr = prefs.examDate || "";
    if (!dStr) {
      if (cTxt) cTxt.textContent = "设置期末考试倒计时 ✎";
      if (meVal) meVal.textContent = "未设置";
      return;
    }
    const target = new Date(dStr + "T00:00:00");
    const now = new Date();
    const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diff = Math.ceil((target - today0) / 86400000);
    if (diff > 0) {
      if (cTxt) cTxt.textContent = `距期末考还剩 ${diff} 天 ✎`;
      if (meVal) meVal.textContent = `剩 ${diff} 天 (${dStr})`;
    } else if (diff === 0) {
      if (cTxt) cTxt.textContent = "就是今天 · 稳稳拿高分！";
      if (meVal) meVal.textContent = "今天考试";
    } else {
      if (cTxt) cTxt.textContent = "考试已过 · 点击重设日期 ✎";
      if (meVal) meVal.textContent = dStr;
    }
  }

  function openExamDateSheet() {
    const inp = document.getElementById("examDateInput");
    if (inp) {
      if (prefs.examDate) {
        inp.value = prefs.examDate;
      } else {
        const d = new Date(Date.now() + 14 * 86400000);
        inp.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      }
    }
    document.getElementById("sheetExamDate")?.classList.add("open");
  }

  function setQuickExamDays(days) {
    const d = new Date(Date.now() + days * 86400000);
    const str = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const inp = document.getElementById("examDateInput");
    if (inp) inp.value = str;
    prefs.examDate = str;
    Store.savePrefs(prefs);
    updateGreetingAndCountdown();
    closeSheet("sheetExamDate");
    toast(`已设为 ${days} 天后考试`);
  }

  function saveExamDate() {
    const val = document.getElementById("examDateInput")?.value || "";
    prefs.examDate = val;
    Store.savePrefs(prefs);
    updateGreetingAndCountdown();
    closeSheet("sheetExamDate");
    toast(val ? "已保存考试倒计时" : "已清除倒计时");
  }

  function clearExamDate() {
    prefs.examDate = "";
    Store.savePrefs(prefs);
    updateGreetingAndCountdown();
    closeSheet("sheetExamDate");
    toast("已清除倒计时");
  }

  let _catalogRefreshStarted = false;
  function updatePublicCatalogBadges(catalog) {
    const ownedMap = new Map(banks.map((b) => [b.id, b]));
    const ownedIds = new Set(ownedMap.keys());
    const unclaimed = (catalog.banks || []).filter((x) => !ownedIds.has(x.id));
    const pubBtn = document.getElementById("btnOpenPublicLib");
    if (pubBtn) pubBtn.textContent = unclaimed.length ? `公共库 (${unclaimed.length})` : "公共库";
    const pubStrip = document.getElementById("homePublicStrip");
    const pubStripTxt = document.getElementById("homePublicStripTxt");
    if (pubStrip) {
      if (unclaimed.length > 0) {
        pubStrip.style.display = "";
        if (pubStripTxt) pubStripTxt.textContent = `公共题库还有 ${unclaimed.length} 科热门期末题可按需领取`;
      } else {
        pubStrip.style.display = "none";
      }
    }
    const pubEl = document.getElementById("mePubCnt");
    if (pubEl) pubEl.textContent = unclaimed.length ? `还有 ${unclaimed.length} 科可领` : "已全部领取";
  }

  async function ensurePublicCatalog() {
    if (!publicCatalogCache) {
      publicCatalogCache = Store.getCachedPublicCatalog();
    }
    // 后台静默刷新最新公共题库清单，绝不阻塞首屏渲染
    if (!_catalogRefreshStarted) {
      _catalogRefreshStarted = true;
      Store.fetchPublicCatalog().then((fresh) => {
        if (fresh && Array.isArray(fresh.banks)) {
          publicCatalogCache = fresh;
          updatePublicCatalogBadges(fresh);
        }
      }).catch(() => {});
    }
    return publicCatalogCache;
  }

  async function switchMainTab(name) {
    mainTab = name || "home";
    document.body.classList.remove("in-pure-quiz");
    document.getElementById("viewHome").style.display = "";
    document.getElementById("viewHub").style.display = "none";
    document.getElementById("viewQuizPure").style.display = "none";
    const subTop = document.getElementById("subTopbar");
    if (subTop) subTop.style.display = "none";

    const map = { home: "Home", banks: "Banks", cards: "Cards", me: "Me" };
    Object.entries(map).forEach(([k, suf]) => {
      const p = document.getElementById("tab" + suf);
      const b = document.getElementById("bnav" + suf);
      if (p) p.style.display = (k === mainTab ? "" : "none");
      if (b) b.classList.toggle("active", k === mainTab);
    });

    if (mainTab === "home") await renderHome();
    else if (mainTab === "banks") await renderBanksTab();
    else if (mainTab === "cards") await renderCardsTab();
    else if (mainTab === "me") await renderMeTab();
    window.scrollTo({ top: 0 });
  }

  async function goHome() {
    await switchMainTab("home");
  }

  async function exitHub() {
    await switchMainTab(mainTab || "home");
  }

  async function renderHome() {
    banks = await Store.listBanks();
    const apkBtn = document.getElementById("homeApkBtn");
    if (apkBtn) {
      const isStandalone = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || !!window.navigator.standalone;
      apkBtn.style.display = (!isOfflineApkHost() && !isStandalone) ? "" : "none";
    }
    updateGreetingAndCountdown();
    const active = getActiveBank();
    const heroHost = document.getElementById("homeHeroHost");
    const tileGrid = document.getElementById("homeTileGrid");
    const pubStrip = document.getElementById("homePublicStrip");
    const pubStripTxt = document.getElementById("homePublicStripTxt");

    const catalog = await ensurePublicCatalog();
    const ownedMap = new Map(banks.map((b) => [b.id, b]));
    const ownedIds = new Set(ownedMap.keys());
    const unclaimed = (catalog.banks || []).filter((x) => !ownedIds.has(x.id));
    const pubBtn = document.getElementById("btnOpenPublicLib");
    if (pubBtn) pubBtn.textContent = unclaimed.length ? `公共库 (${unclaimed.length})` : "公共库";

    if (pubStrip) {
      if (unclaimed.length > 0) {
        pubStrip.style.display = "";
        if (pubStripTxt) pubStripTxt.textContent = `公共题库还有 ${unclaimed.length} 科热门期末题可按需领取`;
      } else {
        pubStrip.style.display = "none";
      }
    }

    if (!active) {
      heroHost.innerHTML = `<section class="home-hero-card" style="text-align:center;padding:24px 18px">
        <div style="font-size:2rem;line-height:1">📚</div>
        <div style="font-size:1.05rem;font-weight:800;color:var(--text)">导入你的第一份期末题库</div>
        <div style="font-size:0.82rem;color:var(--muted);line-height:1.6">支持 Word(.docx) / PDF / Excel / TXT / JSON，秒变护眼刷题本 + AI 秒懂精讲；也可从公共库按需领取。</div>
        <div class="home-btn-pair" style="grid-template-columns:1fr 1fr;margin-top:4px">
          <button class="home-big-btn primary" onclick="App.openImportModal()">+ 导入我的题库</button>
          <button class="home-big-btn" onclick="App.openPublicBanksSheet()">公共题库 (${(catalog.banks || []).length})</button>
        </div>
      </section>`;
      tileGrid.innerHTML = "";
      return;
    }

    const prog = await Store.getProgress(active.id);
    const total = (active.questions || []).length;
    const fcCnt = (active.flashcards || []).length;
    const done = Object.keys(prog.answers || {}).length;
    const ok = Object.values(prog.answers || {}).filter((x) => x.correct).length;
    const wrong = Object.keys(prog.wrongSet || {}).length;
    const stars = Object.keys(prog.stars || {}).length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const acc = done ? Math.round((ok / done) * 100) : 0;
    const todayCnt = Store.getTodayCount();
    const planDays = (active.plan || []).length || 7;
    // 估算当前处于第几天
    let curDay = 1;
    for (const p of (active.plan || [])) {
      const dayQs = (active.questions || []).filter((q) => q.day === p.day);
      if (dayQs.length && dayQs.some((q) => !prog.answers[q.id])) { curDay = p.day; break; }
      if (dayQs.length) curDay = p.day;
    }

    heroHost.innerHTML = `<section class="home-hero-card">
      <div class="home-card-head">
        <span class="home-card-title">今日学习状态</span>
        <span class="home-card-meta">进度 ${pct}% · ${done}/${total}</span>
      </div>
      <button class="cur-bank-bar" onclick="App.openBankPickerSheet()">
        <div style="min-width:0">
          <div class="cur-bank-cap">当前科目 · ${total} 题 · ${fcCnt} 闪卡</div>
          <div class="cur-bank-name">${esc(active.icon || "📘")} ${esc(active.name)}</div>
        </div>
        <span class="cur-bank-chev">›</span>
      </button>
      <div class="home-stat-pair">
        <div class="home-stat-mini">
          <div class="home-stat-lbl">今日已刷</div>
          <div class="home-stat-val">${todayCnt} 题</div>
        </div>
        <div class="home-stat-mini">
          <div class="home-stat-lbl">待清错题</div>
          <div class="home-stat-val ${wrong > 0 ? "warm-accent" : ""}">${wrong} 题</div>
        </div>
      </div>
      <div class="home-btn-pair">
        <button class="home-big-btn primary" onclick="App.homeQuickStart('continue')">▶ 继续刷题</button>
        <button class="home-big-btn" onclick="App.homeQuickStart('mock')">🎲 随机模考</button>
      </div>
    </section>`;

    tileGrid.innerHTML = `
      <button class="home-tile" onclick="App.homeQuickStart('wrong')">
        <div class="home-tile-top">
          <span class="home-tile-ico tone-warm">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><line x1="10" y1="9" x2="16" y2="9"/><line x1="10" y1="13" x2="14" y2="13"/></svg>
          </span>
          <span class="home-tile-num ${wrong > 0 ? "warm-accent" : ""}">${wrong}</span>
        </div>
        <div><div class="home-tile-title">错题本</div><div class="home-tile-sub">温和复盘错题</div></div>
      </button>
      <button class="home-tile" onclick="App.homeQuickStart('star')">
        <div class="home-tile-top">
          <span class="home-tile-ico tone-warm">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
          </span>
          <span class="home-tile-num">${stars}</span>
        </div>
        <div><div class="home-tile-title">收藏夹</div><div class="home-tile-sub">考前必看难题</div></div>
      </button>
      <button class="home-tile" onclick="App.homeQuickStart('plan')">
        <div class="home-tile-top">
          <span class="home-tile-ico tone-pri">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="3"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
          </span>
          <span class="home-tile-num" style="font-size:1.05rem">Day ${curDay}</span>
        </div>
        <div><div class="home-tile-title">冲刺路线</div><div class="home-tile-sub">共 ${planDays} 天拆解</div></div>
      </button>
      <button class="home-tile" onclick="App.homeQuickStart('radar')">
        <div class="home-tile-top">
          <span class="home-tile-ico tone-pri">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
          </span>
          <span class="home-tile-num" style="font-size:1.08rem">${done ? acc + "%" : "—"}</span>
        </div>
        <div><div class="home-tile-title">章节雷达</div><div class="home-tile-sub">按章刷 &amp; 正确率</div></div>
      </button>
    `;
  }

  async function homeQuickStart(action) {
    const active = getActiveBank();
    if (!active) { openImportModal(); return; }
    if (action === "continue") {
      await openBank(active.id, "chapters", { silentHub: true });
      quizReturnTarget = "shell";
      enterPureQuiz({ reset: true });
    } else if (action === "mock") {
      await openBank(active.id, "chapters", { silentHub: true });
      quizReturnTarget = "shell";
      startMock50();
    } else if (action === "wrong") {
      await openBank(active.id, "chapters", { silentHub: true });
      if (!Object.keys(progress.wrongSet || {}).length) {
        toast("太棒了！当前科目还没有错题");
        return;
      }
      quizReturnTarget = "shell";
      enterPureQuiz({ state: "wrong" });
    } else if (action === "star") {
      await openBank(active.id, "chapters", { silentHub: true });
      if (!Object.keys(progress.stars || {}).length) {
        toast("当前科目还没有收藏难题，刷题时点右上角 ☆ 即可收藏");
        return;
      }
      quizReturnTarget = "shell";
      enterPureQuiz({ state: "star" });
    } else if (action === "plan") {
      await openBank(active.id, "plan");
    } else if (action === "radar") {
      await openBank(active.id, "chapters");
    }
  }

  async function renderBanksTab() {
    banks = await Store.listBanks();
    const active = getActiveBank();
    const cap = document.getElementById("myBanksCaption");
    if (cap) cap.textContent = `我的题库（${banks.length}）`;

    const catalog = await ensurePublicCatalog();
    const ownedMap = new Map(banks.map((b) => [b.id, b]));
    const ownedIds = new Set(ownedMap.keys());
    const unclaimedCnt = (catalog.banks || []).filter((x) => !ownedIds.has(x.id)).length;
    const pubBtn = document.getElementById("btnOpenPublicLib");
    if (pubBtn) pubBtn.textContent = unclaimedCnt ? `公共库 (${unclaimedCnt})` : "公共库";

    const grid = document.getElementById("bankGrid");
    if (!banks.length) {
      grid.innerHTML = `<div class="home-hero-card" style="text-align:center;padding:30px 18px">
        <div style="font-size:2.1rem;line-height:1">📥</div>
        <div style="font-weight:800">我的题库还是空的</div>
        <div style="font-size:0.82rem;color:var(--muted)">导入自己的 Word / PDF / Excel 题库，或去右上角「公共库」按需领取。</div>
        <div class="home-btn-pair" style="grid-template-columns:1fr 1fr;margin-top:6px">
          <button class="home-big-btn primary" onclick="App.openImportModal()">+ 导入题库</button>
          <button class="home-big-btn" onclick="App.openPublicBanksSheet()">逛公共库</button>
        </div>
      </div>`;
      return;
    }

    const rows = await Promise.all(banks.map(async (b) => {
      const prog = await Store.getProgress(b.id);
      const total = (b.questions || []).length;
      const done = Object.keys(prog.answers || {}).length;
      const fcCnt = (b.flashcards || []).length;
      const pct = total ? Math.round((done / total) * 100) : 0;
      const isCur = active && active.id === b.id;

      return `<article class="slim-bank-card ${isCur ? "is-active" : ""}">
        <div class="slim-bank-ico">${esc(b.icon || "📘")}</div>
        <div class="slim-bank-info" onclick="App.openBank('${b.id}','chapters')">
          <div class="slim-bank-name">${esc(b.name)}</div>
          <div class="slim-bank-meta">已刷 ${done} / ${total} 题 · ${fcCnt} 闪卡</div>
          <div class="slim-bank-bar"><div style="width:${pct}%"></div></div>
        </div>
        <div class="slim-bank-acts">
          <button class="slim-go-btn" onclick="App.openBankPure('${b.id}')">刷题</button>
          <button class="slim-more-btn" onclick="App.openBankActionsSheet('${b.id}')" title="更多管理操作">⋯</button>
        </div>
      </article>`;
    }));

    grid.innerHTML = rows.join("");
  }

  async function renderCardsTab() {
    banks = await Store.listBanks();
    const active = getActiveBank();
    const emptyEl = document.getElementById("tabCardsEmpty");
    const bodyEl = document.getElementById("tabCardsBody");
    const bankBtn = document.getElementById("tabCardsBankBtn");

    if (!active) {
      if (bankBtn) bankBtn.style.display = "none";
      if (bodyEl) bodyEl.style.display = "none";
      if (emptyEl) {
        emptyEl.style.display = "";
        emptyEl.innerHTML = `<div class="home-hero-card" style="text-align:center;padding:30px 18px">
          <div style="font-size:2rem">⚡</div>
          <div style="font-weight:800">先导入或领取一个题库，即可刷高频闪卡</div>
          <div style="margin-top:8px"><button class="home-big-btn primary" onclick="App.switchMainTab('banks')">去题库看看</button></div>
        </div>`;
      }
      return;
    }

    if (bankBtn) {
      bankBtn.style.display = "";
      bankBtn.textContent = `${active.icon || "📘"} ${active.name.slice(0, 8)}${active.name.length > 8 ? "…" : ""} ▾`;
    }
    if (emptyEl) emptyEl.style.display = "none";
    if (bodyEl) bodyEl.style.display = "";

    currentBank = active;
    progress = await Store.getProgress(active.id);
    initFilters();
    renderFlashcard(true);
  }

  async function renderMeTab() {
    refreshAITopBadge();
    updateGreetingAndCountdown();
    setTheme(prefs.theme || "warm");
    const stSel = document.getElementById("meStyleSel");
    if (stSel) stSel.value = prefs.tutorStyle || "killer";
    const pfBtn = document.getElementById("mePrefetchBtn");
    if (pfBtn) {
      pfBtn.textContent = prefs.autoPrefetch ? "已开启" : "已关闭";
      pfBtn.classList.toggle("primary", !!prefs.autoPrefetch);
    }
    refreshFastSingleAIBadge();
    const catalog = await ensurePublicCatalog();
    const ownedIds = new Set((await Store.listBanks()).map((b) => b.id));
    const unclaimedCnt = (catalog.banks || []).filter((x) => !ownedIds.has(x.id)).length;
    const pubEl = document.getElementById("mePubCnt");
    if (pubEl) pubEl.textContent = unclaimedCnt ? `还有 ${unclaimedCnt} 科可领` : "已全部领取";

    const sum = await Store.getBackupSummary();
    const bkMeta = document.getElementById("meBackupMeta");
    if (bkMeta) bkMeta.textContent = sum.bankCount ? `${sum.bankCount} 科 · ${sum.totalDone} 记录` : "一键备份";
    refreshVersionBadges();
    refreshCloudSyncBadge();
  }

  function getNativeAppInfo() {
    if (global.AndroidBridge && typeof global.AndroidBridge.getAppInfo === "function") {
      try {
        const info = JSON.parse(global.AndroidBridge.getAppInfo());
        if (info && info.isApk) return info;
      } catch (e) {}
    }
    return {
      isApk: isOfflineApkHost(),
      hasOtaEngine: false,
      apkVersionName: isOfflineApkHost() ? "3.0.0" : "",
      apkVersionCode: isOfflineApkHost() ? 30 : 0,
      activeWebVersion: APP_WEB_VERSION,
      activeWebVersionCode: APP_WEB_VERSION_CODE,
      otaActive: false,
      pendingWebVersion: ""
    };
  }

  function refreshVersionBadges() {
    const info = getNativeAppInfo();
    const verEl = document.getElementById("meVersionVal");
    const subEl = document.getElementById("meUpdateSub");
    const footEl = document.getElementById("meFooterNote");
    const banner = document.getElementById("otaReadyBanner");
    const bannerTxt = document.getElementById("otaReadyBannerTxt");

    const pendingVer = (otaPendingInfo && otaPendingInfo.version) || info.pendingWebVersion || "";
    if (banner) {
      if (pendingVer) {
        banner.style.display = "";
        if (bannerTxt) bannerTxt.textContent = `✨ 暖灯 v${pendingVer} 已在后台就绪，点击 0.2 秒切换（题库 100% 保留）`;
      } else {
        banner.style.display = "none";
      }
    }

    if (verEl) {
      if (pendingVer) {
        verEl.textContent = `有新版 v${pendingVer}`;
      } else if (info.isApk) {
        verEl.textContent = `App v${info.apkVersionName} · 内核 v${APP_WEB_VERSION}`;
      } else {
        verEl.textContent = `网页版 v${APP_WEB_VERSION}`;
      }
    }
    if (subEl) {
      if (pendingVer) {
        subEl.textContent = `新内核 v${pendingVer} 已下载完成，点此立即应用，无需重装`;
      } else if (info.isApk && info.hasOtaEngine) {
        subEl.textContent = info.otaActive
          ? "已启用免重装热更新内核，题库与错题自动保留"
          : "支持免重装自动热更新，平时升级不用重装 App";
      } else if (info.isApk) {
        subEl.textContent = "升级至 v3.1.0 后将支持免重装自动热更新";
      } else {
        subEl.textContent = "网页版打开即自动同步最新内核，题库仅存本机";
      }
    }
    if (footEl) {
      footEl.textContent = info.isApk
        ? `暖灯 App v${info.apkVersionName}（内核 v${APP_WEB_VERSION}）· 离线护眼刷题 · 数据仅存本机`
        : `暖灯 v${APP_WEB_VERSION} · 护眼刷题与 AI 精讲 · 数据仅存本机`;
    }
  }

  // ========= v4.9 多设备云同步 UI =========
  function formatSyncRelativeTime(ts) {
    if (!ts) return "尚未同步";
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 60) return "刚刚";
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function maskSyncCode(code) {
    const s = String(code || "");
    if (s.length <= 8) return s;
    return s.slice(0, 7) + "••••" + s.slice(-4);
  }

  function refreshCloudSyncBadge(snap) {
    if (!CloudSync) return;
    const cfg = snap || CloudSync.getConfig();
    const valEl = document.getElementById("meSyncVal");
    const subEl = document.getElementById("meSyncSub");
    const strip = document.getElementById("homeSyncStrip");
    const stripSub = document.getElementById("homeSyncStripSub");
    const stripBadge = document.getElementById("homeSyncStripBadge");
    if (!valEl) return;
    if (!CloudSync.isBound()) {
      valEl.textContent = "未开启";
      valEl.style.color = "";
      if (subEl) subEl.textContent = "手机与平板无缝同步题库、错题与刷题进度";
      if (strip) strip.style.display = "none";
      return;
    }
    if (strip) strip.style.display = "";
    if (CloudSync.isSyncing()) {
      valEl.textContent = "同步中...";
      valEl.style.color = "var(--primary)";
      if (subEl && snap && snap.step) subEl.textContent = snap.step;
      if (stripBadge) stripBadge.textContent = "同步中...";
      return;
    }
    if (cfg.lastError) {
      valEl.textContent = "待重试";
      valEl.style.color = "var(--accent)";
      if (subEl) subEl.textContent = "上次同步未连上云端，不影响离线刷题";
      if (stripSub) stripSub.textContent = "上次同步未连上云端，点此重试";
      if (stripBadge) stripBadge.textContent = "待重试 ›";
      return;
    }
    valEl.textContent = cfg.lastSyncAt ? `已同步 · ${formatSyncRelativeTime(cfg.lastSyncAt)}` : "已绑定";
    valEl.style.color = "var(--primary)";
    const sum = cfg.lastSummary;
    const detailTxt = sum
      ? `${sum.bankCount || 0} 个题库 · ${sum.totalMergedAnswers || 0} 条进度已实时对齐`
      : "已开启专属口令同步，切设备自动合并最新进度";
    if (subEl) subEl.textContent = sum ? `云端已守护 ${sum.bankCount || 0} 个题库 · ${sum.totalMergedAnswers || 0} 条做题记录` : detailTxt;
    if (stripSub) stripSub.textContent = detailTxt;
    if (stripBadge) stripBadge.textContent = cfg.lastSyncAt ? `${formatSyncRelativeTime(cfg.lastSyncAt)} ›` : "去同步 ›";
  }

  function openCloudSyncSheet() {
    if (!CloudSync) { toast("云同步模块未加载"); return; }
    syncCodeVisible = false;
    renderCloudSyncSheet();
    document.getElementById("sheetCloudSync")?.classList.add("open");
  }

  function renderCloudSyncSheet(statusMsg) {
    const body = document.getElementById("cloudSyncSheetBody");
    if (!body || !CloudSync) return;
    const cfg = CloudSync.getConfig();
    const bound = CloudSync.isBound();
    const busy = CloudSync.isSyncing();

    if (!bound) {
      body.innerHTML = `
        <div class="backup-tip-box">
          ✨ <strong>不用注册账号，口令即云空间</strong><br/>
          • <strong>第一台设备（如手机）</strong>：点下方「生成专属同步口令」并首次同步；<br/>
          • <strong>第二台设备（如安卓平板）</strong>：把同一个口令粘贴进来点「绑定并同步」，两台设备立刻打通！<br/>
          • 🔒 你的 AI 接口 Key 仅存本机，绝不上传云端。
        </div>

        <button class="btn primary" style="width:100%" onclick="App.generateNewSyncCodeUI()" ${busy ? "disabled" : ""}>✨ 生成我的专属同步口令（第一台设备）</button>

        <div class="backup-divider"><span>已有口令？绑定第二台设备</span></div>

        <div class="sync-input-row">
          <input type="text" id="syncCodeInput" class="text-input" placeholder="粘贴口令，如 ND-XXXX-XXXX-XXXX" autocomplete="off" />
          <button class="btn primary" onclick="App.bindSyncCodeUI()" ${busy ? "disabled" : ""}>绑定</button>
        </div>
        <div style="font-size:0.76rem;color:var(--muted)">提示：口令不区分大小写，也可以自定义 8 位以上好记的私密口令（字母+数字组合更安全）。</div>
      `;
      return;
    }

    const displayCode = syncCodeVisible ? cfg.syncKey : maskSyncCode(cfg.syncKey);
    const sum = cfg.lastSummary;
    const statusCls = busy ? "" : (cfg.lastError ? "err" : (cfg.lastSyncAt ? "ok" : ""));
    const statusText = busy
      ? `⏳ ${esc(statusMsg || "正在与云端双向合并进度与题库...")}`
      : cfg.lastError
        ? `⚠️ 上次同步异常：${esc(cfg.lastError)}<br/><span style="color:var(--muted)">本地离线刷题完全不受影响，联网后点下方重试即可。</span>`
        : cfg.lastSyncAt
          ? `✅ <strong>最近同步：${formatSyncRelativeTime(cfg.lastSyncAt)}</strong>` +
            (sum ? `<br/>本机与云端已对齐：${sum.bankCount || 0} 个题库 · ${sum.totalMergedAnswers || 0} 条刷题记录` : "")
          : `🔗 口令已绑定，点击下方「立即双向同步」开始首次云同步。`;

    body.innerHTML = `
      <div class="sync-code-box">
        <div style="font-size:0.78rem;color:var(--muted);font-weight:700">我的专属同步口令（请妥善保存，在另一台设备输入相同口令即可同步）</div>
        <div class="sync-code-val">${esc(displayCode)}</div>
        <div class="sync-code-actions">
          <button class="btn sm primary" onclick="App.copySyncCodeUI()">📋 复制口令发给平板</button>
          <button class="btn sm" onclick="App.toggleSyncCodeMask()">${syncCodeVisible ? "🙈 隐藏口令" : "👁️ 显示完整口令"}</button>
        </div>
      </div>

      <div class="sync-status-card ${statusCls}">${statusText}</div>

      <button class="btn primary" style="width:100%" onclick="App.runCloudSyncNow(true)" ${busy ? "disabled" : ""}>${busy ? "⏳ 同步中..." : "☁️ 立即双向同步"}</button>

      <label class="backup-check-row">
        <input type="checkbox" ${cfg.autoSync ? "checked" : ""} onchange="App.toggleAutoSyncUI(this.checked)" />
        <span>开启自动静默同步（打开 App 与刷题后自动合并，免手动点）</span>
      </label>

      <button class="btn sm" style="width:100%;color:var(--muted)" onclick="App.unbindCloudSyncUI()" ${busy ? "disabled" : ""}>🔓 解除本机口令绑定（不删除本机题库）</button>
    `;
  }

  async function generateNewSyncCodeUI() {
    if (!CloudSync) return;
    const code = CloudSync.generateSyncCode();
    CloudSync.saveConfig({ syncKey: code, autoSync: true, lastError: "" });
    syncCodeVisible = true;
    renderCloudSyncSheet("正在首次上传本机题库与进度...");
    await runCloudSyncNow(true);
  }

  async function bindSyncCodeUI() {
    if (!CloudSync) return;
    const inp = document.getElementById("syncCodeInput");
    const code = CloudSync.normalizeSyncCode(inp ? inp.value : "");
    if (code.length < 8) {
      toast("同步口令至少需要 8 位字符（例如 ND-XXXX-XXXX-XXXX）");
      return;
    }
    CloudSync.saveConfig({ syncKey: code, autoSync: true, lastError: "" });
    syncCodeVisible = false;
    renderCloudSyncSheet("正在拉取并合并云端题库与进度...");
    await runCloudSyncNow(true);
  }

  function copySyncCodeUI() {
    if (!CloudSync) return;
    const code = CloudSync.getConfig().syncKey;
    if (!code) return;
    copyText(code, "✅ 已复制同步口令！发到平板暖灯里粘贴绑定即可同步！");
  }

  function toggleSyncCodeMask() {
    syncCodeVisible = !syncCodeVisible;
    renderCloudSyncSheet();
  }

  function toggleAutoSyncUI(enabled) {
    if (!CloudSync) return;
    CloudSync.saveConfig({ autoSync: !!enabled });
    toast(enabled ? "✅ 已开启自动静默同步" : "已关闭自动同步，可随时手动点击同步");
  }

  function unbindCloudSyncUI() {
    if (!CloudSync) return;
    if (!confirm("确定解除本机的同步口令吗？\n\n本机已有的题库和刷题记录不会被删除，随时可以重新输入口令恢复同步。")) return;
    CloudSync.saveConfig({ syncKey: "", lastSyncAt: 0, lastSummary: null, lastError: "" });
    refreshCloudSyncBadge();
    renderCloudSyncSheet();
    toast("已解除同步口令绑定");
  }

  async function refreshUIAfterCloudSync() {
    banks = await Store.listBanks();
    if (currentBank) {
      const refreshed = banks.find((b) => b.id === currentBank.id);
      if (refreshed) {
        currentBank = refreshed;
        progress = await Store.getProgress(currentBank.id);
        rebuildTipFreqMap();
        initFilters();
        updateBankToolbar();
        const inQuiz = document.getElementById("viewQuizPure")?.style.display !== "none";
        if (inQuiz) {
          refreshQuizInPlace();
        } else if (document.getElementById("viewHub")?.style.display !== "none") {
          renderHubChapters();
          renderWrong();
        }
      } else {
        currentBank = null;
        progress = null;
        await goHome();
      }
    }
    const inHomeShell = document.getElementById("viewHome")?.style.display !== "none";
    if (inHomeShell) {
      await switchMainTab(mainTab);
    }
  }

  async function runCloudSyncNow(manual, reason) {
    if (!CloudSync || !CloudSync.isBound()) {
      if (manual) openCloudSyncSheet();
      return;
    }
    try {
      const res = await CloudSync.syncNow({
        reason: reason || (manual ? "manual" : "auto"),
        onProgress: (step) => {
          if (document.getElementById("sheetCloudSync")?.classList.contains("open")) {
            renderCloudSyncSheet(step);
          }
        }
      });
      if (res && res.skipped) return;
      await refreshUIAfterCloudSync();
      refreshCloudSyncBadge();
      if (document.getElementById("sheetCloudSync")?.classList.contains("open")) {
        renderCloudSyncSheet();
      }
      if (manual) {
        const parts = [];
        if (res.downloadedBanks) parts.push(`拉取 ${res.downloadedBanks} 个题库`);
        if (res.uploadedBanks) parts.push(`上传 ${res.uploadedBanks} 个题库`);
        parts.push(`已对齐 ${res.totalMergedAnswers || 0} 条刷题记录`);
        toast(`☁️ 同步完成：${parts.join(" · ")}`, 3200);
      }
    } catch (e) {
      refreshCloudSyncBadge();
      if (document.getElementById("sheetCloudSync")?.classList.contains("open")) {
        renderCloudSyncSheet();
      }
      if (manual) {
        toast("⚠️ " + (e.message || "云同步失败，请稍后重试"), 3600);
      }
    }
  }

  // ========= v4.5 全量数据备份与一键恢复 UI =========
  async function openBackupSheet() {
    pendingBackupPayload = null;
    const prevEl = document.getElementById("backupRestorePreview");
    if (prevEl) { prevEl.style.display = "none"; prevEl.innerHTML = ""; }
    const fileInp = document.getElementById("backupFileInput");
    if (fileInp) fileInp.value = "";
    const chk = document.getElementById("chkBackupApiKey");
    if (chk) chk.checked = false;

    const sum = await Store.getBackupSummary();
    const box = document.getElementById("backupSummaryBox");
    if (box) {
      box.innerHTML = `
        <div style="font-weight:800;font-size:0.88rem">当前本机刷题数据</div>
        <div class="backup-stat-grid">
          <div class="backup-stat-item"><div class="backup-stat-num">${sum.bankCount}</div><div class="backup-stat-lbl">题库</div></div>
          <div class="backup-stat-item"><div class="backup-stat-num">${sum.totalQuestions}</div><div class="backup-stat-lbl">题目</div></div>
          <div class="backup-stat-item"><div class="backup-stat-num">${sum.totalDone}</div><div class="backup-stat-lbl">已刷记录</div></div>
          <div class="backup-stat-item"><div class="backup-stat-num">${sum.totalWrong}</div><div class="backup-stat-lbl">错题</div></div>
        </div>`;
    }
    document.getElementById("sheetDataBackup")?.classList.add("open");
  }

  async function exportFullBackupUI() {
    try {
      const includeApiKey = !!document.getElementById("chkBackupApiKey")?.checked;
      const payload = await Store.exportFullBackup({ includeApiKey });
      const filename = Exporter.exportFullBackupFile(payload);
      const isApk = getNativeAppInfo().isApk;
      toast(
        isApk
          ? `✅ 正在保存到手机「下载」目录：${filename}`
          : `✅ 已导出全量备份：${filename}`,
        3200
      );
    } catch (e) {
      toast("❌ 导出备份失败：" + (e.message || e), 3200);
    }
  }

  function handleBackupFileSelect(file) {
    if (!file) return;
    const prevEl = document.getElementById("backupRestorePreview");
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = Store.parseBackupPayload(String(reader.result || ""));
        pendingBackupPayload = parsed;
        const s = parsed.summary || {};
        const bankCount = Array.isArray(parsed.data?.banks) ? parsed.data.banks.length : (s.bankCount || 0);
        const totalQuestions = s.totalQuestions || (parsed.data?.banks || []).reduce((acc, b) => acc + ((b.questions || []).length), 0);
        const totalDone = s.totalDone || (parsed.data?.progressList || []).reduce((acc, p) => acc + Object.keys(p.answers || {}).length, 0);
        const dt = parsed.exportedAt ? new Date(parsed.exportedAt).toLocaleString("zh-CN", { hour12: false }) : "未知时间";

        if (prevEl) {
          prevEl.style.display = "";
          prevEl.innerHTML = `<div class="backup-restore-card">
            <div style="font-weight:800;color:var(--primary)">✅ 已识别暖灯全量备份</div>
            <div>备份时间：<strong>${esc(dt)}</strong><br/>包含内容：<strong>${bankCount} 个题库</strong> · ${totalQuestions} 题 · ${totalDone} 条刷题进度${parsed.includesApiKey ? " · 含 AI 配置" : ""}</div>
            <div style="display:flex;flex-direction:column;gap:8px;margin-top:2px">
              <button class="btn primary" style="width:100%" onclick="App.confirmRestoreBackup('merge')">✅ 智能合并恢复（推荐，不删本机其他题库）</button>
              <button class="btn sm" style="width:100%" onclick="App.confirmRestoreBackup('replace')">覆盖恢复（完全按此备份还原）</button>
            </div>
          </div>`;
        }
      } catch (e) {
        pendingBackupPayload = null;
        if (prevEl) {
          prevEl.style.display = "";
          prevEl.innerHTML = `<div class="warn-banner">❌ ${esc(e.message || String(e))}</div>`;
        }
      }
    };
    reader.onerror = () => toast("❌ 读取文件失败，请重试");
    reader.readAsText(file, "utf-8");
  }

  async function confirmRestoreBackup(mode) {
    if (!pendingBackupPayload) return;
    if (mode === "replace" && !confirm("覆盖恢复会先清空当前设备里的题库，再完全按备份文件还原，确定继续吗？")) {
      return;
    }
    try {
      const res = await Store.importFullBackup(pendingBackupPayload, mode);
      pendingBackupPayload = null;
      prefs = Store.getPrefs();
      document.documentElement.style.setProperty("--fs", (prefs.fs || 17) + "px");
      setTheme(prefs.theme || "warm");
      refreshAITopBadge();
      closeSheet("sheetDataBackup");
      await switchMainTab(mainTab || "home");
      toast(`🎉 恢复成功！已还原 ${res.banksRestored} 个题库（共 ${res.totalQuestions} 题）与刷题进度`, 3500);
    } catch (e) {
      toast("❌ 恢复失败：" + (e.message || e), 3500);
    }
  }

  // ========= v4.5 热更新 & 覆盖安装防呆检查 =========
  function openUpdateSheet(title, html) {
    const t = document.getElementById("updateSheetTitle");
    const b = document.getElementById("updateSheetBody");
    if (t) t.textContent = title || "🔄 检查更新";
    if (b) b.innerHTML = html || "";
    document.getElementById("sheetUpdateInfo")?.classList.add("open");
  }

  function openApkDownloadUrl(url) {
    const target = url || DEFAULT_APK_URL;
    if (global.AndroidBridge && typeof global.AndroidBridge.openExternalUrl === "function") {
      global.AndroidBridge.openExternalUrl(target);
      return;
    }
    window.open(target, "_blank", "noopener");
  }

  function applyOtaUpdateNow() {
    if (global.AndroidBridge && typeof global.AndroidBridge.applyUpdateNow === "function") {
      toast("✨ 正在切换到最新版暖灯（题库 100% 保留）...", 1800);
      setTimeout(() => global.AndroidBridge.applyUpdateNow(), 180);
      return;
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.getRegistrations().then((regs) => {
        regs.forEach((r) => r.update());
      }).catch(() => {});
    }
    const base = window.location.origin + window.location.pathname;
    window.location.replace(base + "?v=" + Date.now());
  }

  function handleOtaEvent(raw) {
    let ev = raw;
    if (typeof raw === "string") {
      try { ev = JSON.parse(raw); } catch (e) { return; }
    }
    if (!ev || !ev.status) return;
    const manual = !!ev.manual;

    if (ev.status === "checking") {
      if (manual) {
        openUpdateSheet("🔄 检查更新", `<div class="preview-box" style="text-align:center;padding:18px">⏳ 正在连接服务器检查暖灯最新版本...</div>`);
      }
      return;
    }

    if (ev.status === "downloading") {
      if (manual) {
        const pct = Math.max(5, Math.min(100, Number(ev.progress) || 0));
        openUpdateSheet("⬇️ 正在静默热更新", `
          <div style="font-size:0.88rem;font-weight:700">正在下载暖灯新内核 v${esc(ev.version || "")}（${pct}%）</div>
          <div class="update-prog-track"><div class="update-prog-fill" style="width:${pct}%"></div></div>
          <div style="font-size:0.79rem;color:var(--muted)">仅更新轻量的页面脚本，不重装 App，你的题库与错题 100% 原样保留...</div>
        `);
      }
      return;
    }

    if (ev.status === "ready") {
      otaPendingInfo = { version: ev.version || "", changelog: ev.changelog || "" };
      refreshVersionBadges();
      if (manual) {
        openUpdateSheet("✨ 新版本已准备就绪", `
          <div class="backup-tip-box">🎉 暖灯新内核 <strong>v${esc(ev.version || "")}</strong> 已下载并校验通过！无需重装软件，你的全部题库、错题与进度 100% 保留。</div>
          ${ev.changelog ? `<div class="update-changelog"><strong>更新内容：</strong>\n${esc(ev.changelog)}</div>` : ""}
          <button class="btn primary" style="width:100%" onclick="App.applyOtaUpdateNow()">✨ 立即应用新版（0.2 秒热切）</button>
        `);
      } else {
        toast(`✨ 暖灯 v${ev.version || ""} 已在后台下好，下次打开自动升级`, 3200);
      }
      return;
    }

    if (ev.status === "apk_required") {
      const apkUrl = ev.apkDownloadUrl || DEFAULT_APK_URL;
      if (manual) {
        openUpdateSheet(`🚀 发现新版 App v${ev.latestApkVersionName || ""}`, `
          <div class="update-warn-card">
            <strong>⚠️ 覆盖安装防丢提醒（必看）</strong><br/>
            请下载后<strong>直接点击安装覆盖升级，千万不要先卸载旧版！</strong><br/>
            直接覆盖安装会自动保留你导入的所有题库、错题本、闪卡与做题进度。
          </div>
          ${ev.changelog ? `<div class="update-changelog"><strong>新版亮点：</strong>\n${esc(ev.changelog)}</div>` : ""}
          <button class="btn primary" style="width:100%" onclick="App.openApkDownloadUrl('${esc(apkUrl)}')">⬇️ 下载新版 APK（直接覆盖安装）</button>
          <button class="btn sm" style="width:100%" onclick="App.closeSheet('sheetUpdateInfo');App.openBackupSheet()">📦 升级前先导出一份全量备份（更安心）</button>
        `);
      }
      return;
    }

    if (ev.status === "up_to_date") {
      if (manual) {
        const info = getNativeAppInfo();
        openUpdateSheet("✅ 已是最新版本", `
          <div class="backup-tip-box">当前已是最新暖灯 <strong>App v${esc(info.apkVersionName || "")}（内核 v${esc(APP_WEB_VERSION)}）</strong>。<br/>以后发布新功能时，联网打开会自动静默热更新，无需重装软件。</div>
          <button class="btn" style="width:100%" onclick="App.closeSheet('sheetUpdateInfo')">好的</button>
        `);
      }
      return;
    }

    if (ev.status === "error" && manual) {
      openUpdateSheet("⚠️ 暂时无法连上更新服务", `
        <div class="warn-banner">${esc(ev.message || "当前离线或网络波动，不影响本地离线刷题，联网后再试即可。")}</div>
        <button class="btn" style="width:100%" onclick="App.closeSheet('sheetUpdateInfo')">知道了</button>
      `);
    }
  }

  async function fetchRemoteOtaManifest() {
    const urls = isOfflineApkHost()
      ? REMOTE_OTA_MANIFESTS
      : ["ota-manifest.json", ...REMOTE_OTA_MANIFESTS];
    const results = await Promise.allSettled(
      urls.map(async (u) => {
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 6000) : null;
        try {
          const sep = u.includes("?") ? "&" : "?";
          const resp = await fetch(u + sep + "t=" + Date.now(), {
            cache: "no-store",
            signal: ctrl ? ctrl.signal : undefined
          });
          if (!resp.ok) return null;
          const data = await resp.json();
          return data && data.webVersionCode ? data : null;
        } finally {
          if (timer) clearTimeout(timer);
        }
      })
    );
    let best = null;
    let bestScore = -1;
    for (const r of results) {
      if (r.status === "fulfilled" && r.value) {
        const d = r.value;
        const score = Number(d.webVersionCode || 0) * 10000 + Number(d.latestApkVersionCode || 0);
        if (score > bestScore) {
          bestScore = score;
          best = d;
        }
      }
    }
    if (best) return best;
    throw new Error("当前离线或网络超时，请联网后再试");
  }

  async function checkAppUpdate(manual) {
    if (global.AndroidBridge && typeof global.AndroidBridge.checkForUpdate === "function") {
      if (manual) {
        openUpdateSheet("🔄 检查更新", `<div class="preview-box" style="text-align:center;padding:18px">⏳ 正在检查暖灯最新版本...</div>`);
      }
      global.AndroidBridge.checkForUpdate(!!manual);
      return;
    }

    // 网页版或旧版无热更引擎的 APK：直接读线上 ota-manifest.json
    if (manual) {
      openUpdateSheet("🔄 检查更新", `<div class="preview-box" style="text-align:center;padding:18px">⏳ 正在检查最新版本...</div>`);
    }
    try {
      const manifest = await fetchRemoteOtaManifest();
      const info = getNativeAppInfo();
      const needApk = info.isApk && Number(manifest.latestApkVersionCode || 0) > Number(info.apkVersionCode || 0);
      if (needApk) {
        handleOtaEvent({
          status: "apk_required",
          manual: !!manual,
          latestApkVersionName: manifest.latestApkVersionName || "",
          apkDownloadUrl: manifest.apkDownloadUrl || "",
          changelog: manifest.changelog || ""
        });
        return;
      }
      if (Number(manifest.webVersionCode || 0) > APP_WEB_VERSION_CODE) {
        if (manual) {
          openUpdateSheet(`✨ 发现新版本 v${manifest.webVersion}`, `
            <div class="backup-tip-box">线上已发布 <strong>暖灯 v${esc(manifest.webVersion)}</strong>，点击下方立即刷新切换，本机题库与进度 100% 保留。</div>
            ${manifest.changelog ? `<div class="update-changelog"><strong>更新内容：</strong>\n${esc(manifest.changelog)}</div>` : ""}
            <button class="btn primary" style="width:100%" onclick="App.applyOtaUpdateNow()">🔄 立即刷新启用新版</button>
          `);
        }
      } else if (manual) {
        openUpdateSheet("✅ 已是最新版本", `
          <div class="backup-tip-box">当前已是最新暖灯 <strong>v${esc(APP_WEB_VERSION)}</strong>。<br/>提示：你的所有题库与刷题进度均安全保存在本机，也可随时在「备份 / 恢复」导出一份留底。</div>
          <button class="btn" style="width:100%" onclick="App.closeSheet('sheetUpdateInfo')">好的</button>
        `);
      }
    } catch (e) {
      if (manual) {
        handleOtaEvent({ status: "error", manual: true, message: e.message || "检查更新失败" });
      }
    }
  }

  async function openBankPickerSheet() {
    banks = await Store.listBanks();
    const active = getActiveBank();
    const list = document.getElementById("bankPickerList");
    if (!banks.length) {
      openPublicBanksSheet();
      return;
    }
    list.innerHTML = `<div class="action-sheet-list">` + banks.map((b) => {
      const isCur = active && active.id === b.id;
      return `<button class="action-sheet-btn" onclick="App.selectActiveBank('${b.id}')">
        <span>${esc(b.icon || "📘")} ${esc(b.name)} <small style="color:var(--muted);font-weight:600">(${(b.questions || []).length}题)</small></span>
        <span style="color:var(--primary)">${isCur ? "✓ 当前" : "切换"}</span>
      </button>`;
    }).join("") + `</div>`;
    document.getElementById("sheetBankPicker")?.classList.add("open");
  }

  async function selectActiveBank(id) {
    setActiveBankId(id);
    closeSheet("sheetBankPicker");
    if (mainTab === "home") await renderHome();
    else if (mainTab === "cards") await renderCardsTab();
    else if (mainTab === "banks") await renderBanksTab();
    toast("已切换当前科目");
  }

  // 自动洗白微信 / QQ / 学习通 / 网盘自带的超长哈希乱码文件名
  function cleanImportedTitle(rawName) {
    let s = String(rawName || "").trim();
    if (!s) return "";
    // 去掉扩展名
    s = s.replace(/\.(docx?|xlsx?|csv|pdf|txt|md|json|html?)$/i, "");
    // 先去掉 UUID 与超长纯数字时间戳
    s = s.replace(/[_\-\s.]*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "");
    // 去掉学习通/微信/网盘常见长哈希 ID（含点分隔多段 8+ 位 hex 串）
    s = s.replace(/[_\-\s.]*(?:[0-9a-f]{8,}[.\-_]?){2,}[0-9a-f]*/gi, "");
    s = s.replace(/[_\-\s.]*[0-9a-f]{12,}/gi, "");
    s = s.replace(/[_\-\s.]*\d{10,}/g, "");
    // 去掉末尾常见的 副本 / copy / (1) / （2）
    s = s.replace(/(?:[\s_\-]*副本\d*|[\s_\-]*copy\d*|[\s_\-]*[（(]\s*\d+\s*[)）])+$/gi, "");
    // 清理残留首尾符号
    s = s.replace(/^[\s\-_.·—]+|[\s\-_.·—]+$/g, "").replace(/\s{2,}/g, " ");
    if (!s) {
      s = String(rawName || "").replace(/\.[^.]+$/, "").slice(0, 24).trim();
    }
    return s.length > 36 ? s.slice(0, 36).trim() : s;
  }

  function openBankActionsSheet(id) {
    const b = banks.find((x) => x.id === id) || (currentBank && currentBank.id === id ? currentBank : null);
    if (!b) return;
    actionBankId = b.id;
    const titleEl = document.getElementById("bankActionsTitle");
    if (titleEl) titleEl.textContent = `${b.icon || "📘"} ${b.name}`;
    const bodyEl = document.getElementById("bankActionsBody");
    bodyEl.innerHTML = `<div class="action-sheet-list">
      <button class="action-sheet-btn" onclick="App.closeSheet('sheetBankActions');App.openBank('${b.id}','chapters')"><span>进入科目大厅（按章刷 / 路线 / 统计）</span><span>›</span></button>
      <button class="action-sheet-btn" onclick="App.closeSheet('sheetBankActions');App.openBankAndEnhance('${b.id}')"><span>✨ AI 满血加工 / 提示词接力</span><span>›</span></button>
      <button class="action-sheet-btn" onclick="App.closeSheet('sheetBankActions');App.renameBankById('${b.id}')"><span>✏️ 重命名题库</span><span>›</span></button>
      <button class="action-sheet-btn" onclick="App.closeSheet('sheetBankActions');App.openBankManageQs('${b.id}')"><span>📋 题目管理 / 批量修题</span><span>›</span></button>
      <button class="action-sheet-btn" onclick="App.closeSheet('sheetBankActions');App.openBankAppendImport('${b.id}')"><span>➕ 追加导入新题目</span><span>›</span></button>
      <button class="action-sheet-btn" onclick="App.closeSheet('sheetBankActions');App.exportBankById('${b.id}','html')"><span>📤 导出独立单文件 HTML（发给同学）</span><span>›</span></button>
      <button class="action-sheet-btn" onclick="App.closeSheet('sheetBankActions');App.exportBankById('${b.id}','json')"><span>📦 导出 JSON 题库包</span><span>›</span></button>
      <button class="action-sheet-btn danger" onclick="App.closeSheet('sheetBankActions');App.deleteBankById('${b.id}')"><span>删除此题库</span><span>✕</span></button>
    </div>`;
    document.getElementById("sheetBankActions")?.classList.add("open");
  }

  async function renameBankById(id) {
    const b = (await Store.getBank(id)) || banks.find((x) => x.id === id) || (currentBank && currentBank.id === id ? currentBank : null);
    if (!b) return;
    const suggested = cleanImportedTitle(b.name) || b.name;
    const next = prompt("请输入新的题库名称：", suggested);
    if (next == null) return;
    const trimmed = next.trim();
    if (!trimmed) { toast("题库名称不能为空"); return; }
    b.name = trimmed;
    await Store.saveBank(b);
    banks = await Store.listBanks();
    if (currentBank && currentBank.id === b.id) {
      currentBank.name = trimmed;
      const hubTitle = document.getElementById("hubTitle");
      if (hubTitle) hubTitle.textContent = trimmed;
      const subTitle = document.getElementById("subTopbarTitle");
      if (subTitle) subTitle.textContent = trimmed;
    }
    if (document.getElementById("viewHome")?.style.display !== "none") {
      if (mainTab === "home") await renderHome();
      else if (mainTab === "banks") await renderBanksTab();
      else if (mainTab === "cards") await renderCardsTab();
    }
    toast(`✅ 已重命名为《${trimmed}》`);
  }

  function openCurrentBankActions() {
    if (currentBank) openBankActionsSheet(currentBank.id);
  }

  async function openBankManageQs(id) {
    await openBank(id, "chapters");
    openManageQsModal();
  }

  async function openBankAppendImport(id) {
    await openBank(id, "chapters");
    openImportModal(true);
  }

  function setPublicBankCat(cat) {
    publicBankCat = String(cat || "all");
    publicBankSub = "all";
    renderPublicBanksSheet();
  }

  function setPublicBankSub(sub) {
    publicBankSub = String(sub || "all");
    renderPublicBanksSheet();
  }

  function getFilteredPublicEntries(entries) {
    let list = entries || [];
    if (publicBankCat !== "all") {
      list = list.filter((e) => (e.category || "大学期末") === publicBankCat);
    }
    if (publicBankCat !== "all" && publicBankSub !== "all") {
      list = list.filter((e) => (e.subGroup || "") === publicBankSub);
    }
    return list;
  }

  function renderPublicBanksSheet() {
    const list = document.getElementById("publicBanksList");
    if (!list) return;
    const entries = (publicCatalogCache && publicCatalogCache.banks) || [];
    if (!entries.length) {
      list.innerHTML = `<div style="text-align:center;padding:24px;color:var(--muted)">当前离线或暂无公共题库，请直接点「+ 导入题库」使用自己的文件。</div>`;
      return;
    }

    const ownedMap = new Map(banks.map((b) => [b.id, b]));
    const ownedIds = new Set(ownedMap.keys());
    // 提取非空大类（按 manifest.categories 顺序，不显示空货架）
    const rawCats = (publicCatalogCache && Array.isArray(publicCatalogCache.categories) && publicCatalogCache.categories.length)
      ? publicCatalogCache.categories
      : [...new Set(entries.map((e) => e.category || "大学期末"))];
    const activeCats = rawCats.filter((c) => entries.some((e) => (e.category || "大学期末") === c));
    entries.forEach((e) => {
      const c = e.category || "大学期末";
      if (!activeCats.includes(c)) activeCats.push(c);
    });
    if (publicBankCat !== "all" && !activeCats.includes(publicBankCat)) {
      publicBankCat = "all";
      publicBankSub = "all";
    }

    const catTabsHtml = activeCats.length >= 2
      ? `<div class="pub-cat-tabs" role="tablist">
          <button type="button" class="pub-cat-tab ${publicBankCat === "all" ? "active" : ""}" onclick="App.setPublicBankCat('all')">全部 (${entries.length})</button>
          ${activeCats.map((c) => {
            const cnt = entries.filter((e) => (e.category || "大学期末") === c).length;
            const safeC = c.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
            return `<button type="button" class="pub-cat-tab ${publicBankCat === c ? "active" : ""}" onclick="App.setPublicBankCat('${safeC}')">${esc(c)} (${cnt})</button>`;
          }).join("")}
        </div>`
      : "";

    // 仅在选中某一大类且存在 >=2 个非空子分类时，才显示第二层筛选胶囊（绝不露空货架）
    let subPillsHtml = "";
    if (publicBankCat !== "all") {
      const inCat = entries.filter((e) => (e.category || "大学期末") === publicBankCat);
      const subs = [...new Set(inCat.map((e) => String(e.subGroup || "").trim()).filter(Boolean))];
      if (subs.length >= 2) {
        if (publicBankSub !== "all" && !subs.includes(publicBankSub)) publicBankSub = "all";
        subPillsHtml = `<div class="pub-sub-pills">
          <button type="button" class="pub-sub-pill ${publicBankSub === "all" ? "active" : ""}" onclick="App.setPublicBankSub('all')">全部 (${inCat.length})</button>
          ${subs.map((s) => {
            const scnt = inCat.filter((e) => (e.subGroup || "") === s).length;
            const safeS = s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
            return `<button type="button" class="pub-sub-pill ${publicBankSub === s ? "active" : ""}" onclick="App.setPublicBankSub('${safeS}')">${esc(s)} (${scnt})</button>`;
          }).join("")}
        </div>`;
      } else {
        publicBankSub = "all";
      }
    }

    const visible = getFilteredPublicEntries(entries);
    const unclaimedList = visible.filter((e) => !ownedIds.has(e.id));

    const rowsHtml = visible.map((item) => {
      const ownedBank = ownedMap.get(item.id);
      const owned = !!ownedBank;
      const canUpgrade = owned && item.count && (ownedBank.questions || []).length < Number(item.count);
      const tagChips = [];
      if (publicBankCat === "all" && item.category) {
        tagChips.push(`<span class="pub-tag accent">${esc(item.category)}</span>`);
      }
      if (item.subGroup) {
        tagChips.push(`<span class="pub-tag">${esc(item.subGroup)}</span>`);
      }
      if (Array.isArray(item.tags)) {
        item.tags.slice(0, 2).forEach((tg) => {
          tagChips.push(`<span class="pub-tag ${/双视图|真题|大纲/.test(tg) ? "accent" : ""}">${esc(tg)}</span>`);
        });
      }
      const fcMeta = item.flashcards ? ` · ${item.flashcards} 闪卡` : "";
      const actionBtn = canUpgrade
        ? `<button class="shell-chip primary" id="claimBtn_${item.id}" onclick="App.claimPublicBankUI('${item.id}')">↻ 升级 ${item.count}题</button>`
        : (owned
          ? `<button class="shell-chip" onclick="App.closeSheet('sheetPublicBanks');App.openBank('${item.id}','chapters')">✓ 去刷题</button>`
          : `<button class="shell-chip primary" id="claimBtn_${item.id}" onclick="App.claimPublicBankUI('${item.id}')">+ 领取</button>`);
      return `<div class="pub-row">
        <div class="pub-row-info">
          <div class="pub-row-title">${esc(item.icon || "📘")} ${esc(item.name)}</div>
          ${tagChips.length ? `<div class="pub-row-tags">${tagChips.join("")}</div>` : ""}
          <div class="pub-row-meta">${item.count || ""} 题${fcMeta}${item.desc ? " · " + esc(item.desc.slice(0, 32)) : ""}</div>
        </div>
        ${actionBtn}
      </div>`;
    }).join("");

    const batchLabel = publicBankCat === "all"
      ? `一键领取全部剩余 ${unclaimedList.length} 科`
      : `一键领取「${publicBankCat}」剩余 ${unclaimedList.length} 科`;
    const allBtnHtml = unclaimedList.length > 1
      ? `<button class="btn" style="width:100%;margin-top:10px" onclick="App.claimPublicCategoryUI()">${esc(batchLabel)}</button>`
      : "";

    list.innerHTML = catTabsHtml + subPillsHtml + `<div class="pub-list-stack">${rowsHtml}</div>` + allBtnHtml;
  }

  async function openPublicBanksSheet() {
    const list = document.getElementById("publicBanksList");
    list.innerHTML = `<div style="text-align:center;padding:24px;color:var(--muted)">⏳ 正在读取公共题库目录...</div>`;
    document.getElementById("sheetPublicBanks")?.classList.add("open");
    banks = await Store.listBanks();
    publicCatalogCache = await Store.fetchPublicCatalog();
    renderPublicBanksSheet();
  }

  async function claimPublicBankUI(bankId) {
    const btn = document.getElementById("claimBtn_" + bankId);
    if (btn) { btn.disabled = true; btn.textContent = "领取中..."; }
    try {
      const b = await Store.claimPublicBank(bankId);
      setActiveBankId(b.id);
      toast(`✅ 已领取《${b.name}》到我的题库！`);
      banks = await Store.listBanks();
      renderPublicBanksSheet();
      if (mainTab === "home") await renderHome();
      if (mainTab === "banks") await renderBanksTab();
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = "+ 领取"; }
      toast("❌ 领取失败：" + e.message, 3200);
    }
  }

  async function claimPublicCategoryUI() {
    const entries = (publicCatalogCache && publicCatalogCache.banks) || [];
    const ownedMap = new Map(banks.map((b) => [b.id, b]));
    const ownedIds = new Set(ownedMap.keys());
    const targets = getFilteredPublicEntries(entries).filter((e) => !ownedIds.has(e.id));
    if (!targets.length) return;
    toast(`⏳ 正在领取 ${targets.length} 科题库...`);
    let okCnt = 0;
    for (const item of targets) {
      try {
        const b = await Store.claimPublicBank(item.id);
        okCnt++;
        if (okCnt === 1) setActiveBankId(b.id);
      } catch (e) {
        console.warn("Claim failed:", item.id, e);
      }
    }
    banks = await Store.listBanks();
    toast(`✅ 已领取 ${okCnt} 科公共题库！`);
    renderPublicBanksSheet();
    if (mainTab === "home") await renderHome();
    if (mainTab === "banks") await renderBanksTab();
  }

  async function claimAllPublicBanksUI() {
    toast("⏳ 正在领取全部公共题库...");
    const res = await Store.syncOfficialBanks(true);
    banks = await Store.listBanks();
    if (banks.length && !prefs.activeBankId) setActiveBankId(banks[0].id);
    toast(`✅ 已领取 ${res.synced} 科公共题库！`);
    renderPublicBanksSheet();
    if (mainTab === "home") await renderHome();
    if (mainTab === "banks") await renderBanksTab();
  }

  async function deleteBankById(id) {
    const b = banks.find((x) => x.id === id) || (currentBank && currentBank.id === id ? currentBank : null);
    if (!b) return;
    if (!confirm(`确定删除题库《${b.name}》及其本机刷题记录吗？（公共库后续可随时重新领取）`)) return;
    await Store.deleteBank(id);
    if (prefs.activeBankId === id) {
      prefs.activeBankId = "";
      Store.savePrefs(prefs);
    }
    toast("已删除题库：" + b.name);
    if (document.getElementById("viewHub").style.display !== "none") {
      await switchMainTab("banks");
    } else if (mainTab === "banks") {
      await renderBanksTab();
    } else {
      await renderHome();
    }
  }

  async function exportBankById(id, format) {
    const b = await Store.getBank(id);
    if (!b) return;
    if (format === "html") {
      Exporter.exportStandaloneHTML(b);
      toast("🎉 已生成独立单文件 HTML，发给同学点开即刷！");
    } else {
      Exporter.exportBankJSON(b);
      toast("📦 已导出 JSON 题库包！");
    }
  }

  async function openBankAndEnhance(id) {
    await openBank(id, "chapters");
    openEnhanceModal();
  }

  async function openBankPure(id) {
    await openBank(id, "chapters", { silentHub: true });
    quizReturnTarget = "shell";
    enterPureQuiz({ reset: true });
  }

  // ========= 科目大厅（Level 2） & 纯净刷题页（Level 3） =========
  async function openBank(id, hubTab, opts) {
    const b = await Store.getBank(id);
    if (!b) { toast("未找到该题库"); return; }
    currentBank = b;
    setActiveBankId(b.id);
    progress = await Store.getProgress(b.id);

    const silentHub = !!(opts && opts.silentHub);
    document.body.classList.remove("in-pure-quiz");
    if (!silentHub) {
      document.getElementById("viewHome").style.display = "none";
      document.getElementById("viewQuizPure").style.display = "none";
      document.getElementById("viewHub").style.display = "";
      const subTop = document.getElementById("subTopbar");
      const subTitle = document.getElementById("subTopbarTitle");
      if (subTop) subTop.style.display = "flex";
      if (subTitle) subTitle.textContent = `${b.icon || "📘"} ${b.name}`;
    }

    reciteMode = false;
    shuffleMode = false;
    dedupMode = false;
    showJump = false;
    wrongSessionMode = false;
    wrongSessionDone = {};
    wrongPrevChoice = {};
    multiDraft.clear();
    subReveal = false;
    lastAiGrade = null;
    killerDraftMap = {};
    variantMap = {};
    tutorState = { qId: null, messages: [], loading: false };
    rebuildTipFreqMap();
    ["btnRecite", "btnShuffle", "btnDedup"].forEach((x) => {
      const el = document.getElementById(x);
      if (el) el.classList.remove("on");
    });

    initFilters();
    updateBankToolbar();
    updateRankBadge();
    applyFilter();
    if (!silentHub) {
      switchHubTab(hubTab === "quiz" ? "chapters" : (hubTab || "chapters"));
      window.scrollTo({ top: 0 });
    }
  }

  function updateBankToolbar() {
    if (!currentBank || !progress) return;
    const qs = currentBank.questions || [];
    const stats = Parser.summarizeQuestions(qs);
    const fcCnt = (currentBank.flashcards || []).length;
    const planDays = (currentBank.plan || []).length;
    const done = Object.keys(progress.answers || {}).length;
    const ok = Object.values(progress.answers || {}).filter((x) => x.correct).length;
    const wrongCnt = Object.keys(progress.wrongSet || {}).length;
    const pct = qs.length ? Math.round((done / qs.length) * 100) : 0;

    const elTitle = document.getElementById("hubTitle");
    const elMeta = document.getElementById("hubMetaLine");
    const elFill = document.getElementById("hubProgFill");
    const elTxt = document.getElementById("hubProgTxt");
    const elW = document.getElementById("hubWrongCnt");
    if (elTitle) elTitle.textContent = currentBank.name;
    if (elMeta) elMeta.textContent = `共 ${stats.total} 题 · ${fcCnt} 闪卡 · ${planDays} 天路线 · 已对 ${ok} 题`;
    if (elFill) elFill.style.width = pct + "%";
    if (elTxt) elTxt.textContent = `${done}/${qs.length} (${pct}%)`;
    if (elW) elW.textContent = String(wrongCnt);

    renderHubChapters();
    syncHubFilterCount();
  }

  function bankHasTopics(bank) {
    return !!(bank && (bank.questions || []).some((q) => q.topic && String(q.topic).trim()));
  }

  function getChapGroupMode(bank) {
    if (!bankHasTopics(bank)) return "chapter";
    const map = prefs && prefs.chapGroupMode && typeof prefs.chapGroupMode === "object" ? prefs.chapGroupMode : {};
    return map[bank.id] === "chapter" ? "chapter" : "topic";
  }

  function getQuestionGroup(q, mode) {
    if (mode === "topic") {
      return String(q.topic || "").trim() || q.chapter || "未分类";
    }
    return q.chapter || "综合章节";
  }

  function getOrderedGroups(bank, mode) {
    const qs = (bank && bank.questions) || [];
    const seen = [];
    qs.forEach((q) => {
      const g = getQuestionGroup(q, mode);
      if (!seen.includes(g)) seen.push(g);
    });
    if (mode === "topic" && Array.isArray(bank.topicOrder) && bank.topicOrder.length) {
      const ordered = bank.topicOrder.filter((t) => seen.includes(t));
      seen.forEach((g) => { if (!ordered.includes(g)) ordered.push(g); });
      return ordered;
    }
    return seen;
  }

  function setChapGroupMode(mode) {
    if (!currentBank || !bankHasTopics(currentBank)) return;
    const next = mode === "chapter" ? "chapter" : "topic";
    prefs.chapGroupMode = Object.assign({}, prefs.chapGroupMode || {}, { [currentBank.id]: next });
    Store.savePrefs(prefs);
    const fChap = document.getElementById("fChap");
    if (fChap) fChap.value = "all";
    initFilters();
    renderHubChapters();
    syncHubFilterCount();
    if (activeTabName === "wrong") renderWrong();
  }

  function renderHubChapters() {
    const grid = document.getElementById("hubChapGrid");
    if (!grid || !currentBank) return;
    const qs = currentBank.questions || [];
    const hasTopic = bankHasTopics(currentBank);
    const mode = getChapGroupMode(currentBank);

    const modeBar = document.getElementById("chapModeBar");
    if (modeBar) {
      if (hasTopic) {
        const topicCnt = getOrderedGroups(currentBank, "topic").length;
        const chapCnt = getOrderedGroups(currentBank, "chapter").length;
        const topicLbl = currentBank.topicLabel || "教材章节";
        const chapLbl = currentBank.chapterLabel || "年份套卷";
        modeBar.style.display = "flex";
        modeBar.innerHTML = `
          <div class="chap-mode-seg" role="tablist">
            <button type="button" class="chap-mode-btn ${mode === "topic" ? "active" : ""}" onclick="App.setChapGroupMode('topic')">📚 按${esc(topicLbl)} (${topicCnt})</button>
            <button type="button" class="chap-mode-btn ${mode === "chapter" ? "active" : ""}" onclick="App.setChapGroupMode('chapter')">📅 按${esc(chapLbl)} (${chapCnt})</button>
          </div>
          <span class="chap-mode-hint">刷题进度与错题双向互通</span>`;
      } else {
        modeBar.style.display = "none";
        modeBar.innerHTML = "";
      }
    }

    const groups = getOrderedGroups(currentBank, mode);
    grid.innerHTML = groups.map((c) => {
      const list = qs.filter((q) => getQuestionGroup(q, mode) === c);
      const done = list.filter((q) => progress.answers[q.id]).length;
      const ok = list.filter((q) => progress.answers[q.id]?.correct).length;
      const pct = list.length ? Math.round((done / list.length) * 100) : 0;
      const safeC = c.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      return `<div class="chap-card" role="button" tabindex="0" onclick="App.openChapterPure('${safeC}')">
        <div class="chap-card-top">
          <span class="chap-card-name">${esc(c)}</span>
          <div class="chap-card-right">
            <span class="chap-card-cnt">${done}/${list.length} 题（对 ${ok}）</span>
            <button type="button" class="chap-rename-btn" onclick="event.stopPropagation();App.openChapterActionsSheet('${safeC}')" title="章节重做 / 操作" aria-label="章节操作">⋯</button>
          </div>
        </div>
        <div class="chap-card-bar"><div style="width:${pct}%"></div></div>
      </div>`;
    }).join("");
  }

  function openChapterActionsSheet(chapName) {
    if (!currentBank || !progress) return;
    const mode = getChapGroupMode(currentBank);
    const list = (currentBank.questions || []).filter((q) => getQuestionGroup(q, mode) === chapName);
    const done = list.filter((q) => progress.answers[q.id]).length;
    const ok = list.filter((q) => progress.answers[q.id]?.correct).length;
    const wrongInChap = list.filter((q) => progress.wrongSet[q.id]).length;
    const safeC = chapName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

    const titleEl = document.getElementById("chapActionsTitle");
    const subEl = document.getElementById("chapActionsSub");
    const bodyEl = document.getElementById("chapActionsBody");
    if (titleEl) titleEl.textContent = chapName;
    if (subEl) {
      subEl.textContent = `共 ${list.length} 题 · 已刷 ${done} 题（对 ${ok}）${wrongInChap ? ` · 错题 ${wrongInChap}` : ""}`;
    }
    if (bodyEl) {
      const renameBtnHtml = mode === "chapter"
        ? `<button class="action-sheet-btn" onclick="App.closeSheet('sheetChapActions');App.renameChapter('${safeC}')">
            <span>✏️ 重命名 / 合并章节</span><span>›</span>
          </button>`
        : "";
      bodyEl.innerHTML = `<div class="action-sheet-list">
        <button class="action-sheet-btn" onclick="App.closeSheet('sheetChapActions');App.openChapterPure('${safeC}')">
          <span>▶ 进入本章刷题</span><span>›</span>
        </button>
        <button class="action-sheet-btn" onclick="App.closeSheet('sheetChapActions');App.redoChapter('${safeC}')">
          <span>↺ 重做本章 <small style="color:var(--muted);font-weight:600">${done ? `(清空已刷 ${done} 题，保留错题与收藏)` : "(本章尚未作答，直接开刷)"}</small></span>
          <span style="color:var(--primary)">↺</span>
        </button>
        ${renameBtnHtml}
      </div>`;
    }
    document.getElementById("sheetChapActions")?.classList.add("open");
  }

  async function redoChapter(chapName, opts) {
    if (!currentBank || !progress) return;
    const mode = getChapGroupMode(currentBank);
    const list = (currentBank.questions || []).filter((q) => getQuestionGroup(q, mode) === chapName);
    if (!list.length) return;
    const answeredIds = list.filter((q) => progress.answers[q.id]).map((q) => q.id);

    if (!answeredIds.length) {
      if (!(opts && opts.stayInQuiz)) {
        openChapterPure(chapName);
      }
      toast(`《${chapName}》还没有已刷记录，直接从第 1 题开刷！`);
      return;
    }

    if (!(opts && opts.skipConfirm)) {
      if (!confirm(`确定重做《${chapName}》吗？\n\n将清空本章已刷的 ${answeredIds.length} 题作答记录并从第 1 题开刷。\n（错题本、收藏夹、AI 精讲、笔记与闪卡全部保留，重做答对自动移出错题本）`)) {
        return;
      }
    }

    const now = Date.now();
    progress.deletedAnswersTs = progress.deletedAnswersTs || {};
    answeredIds.forEach((qid) => {
      delete progress.answers[qid];
      progress.deletedAnswersTs[qid] = now;
    });
    // 保留 progress.wrongSet / progress.stars / AI 精讲与笔记
    await saveProg();
    updateBankToolbar();

    if (opts && opts.stayInQuiz) {
      curIdx = 0;
      multiDraft.clear();
      subReveal = false;
      lastAiGrade = null;
      renderQuiz();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      openChapterPure(chapName);
    }
    toast(`↺ 已重置《${chapName}》${answeredIds.length} 题，开始二刷！`);
  }

  async function redoWrongBook(opts) {
    if (!currentBank || !progress) return;
    const o = opts || {};
    const tag = o.wrongTag !== undefined ? String(o.wrongTag) : wrongTagFilter;
    const wrongIds = Object.keys(progress.wrongSet || {}).filter((qid) => {
      if (!(currentBank.questions || []).some((q) => q.id === qid)) return false;
      if (!tag) return true;
      const tags = getQuestionWrongTags(qid);
      return tag === "__untagged__" ? tags.length === 0 : tags.includes(tag);
    });
    if (!wrongIds.length) {
      toast(tag ? `🎉「${tag === "__untagged__" ? "未标记错因" : tag}」下的错题已经全部清零啦！` : "🎉 太棒了！当前科目错题本已经全部清零啦！");
      return;
    }

    const now = Date.now();
    progress.deletedAnswersTs = progress.deletedAnswersTs || {};
    wrongIds.forEach((qid) => {
      if (progress.answers[qid]) {
        delete progress.answers[qid];
        progress.deletedAnswersTs[qid] = now;
      }
    });
    await saveProg();
    updateBankToolbar();
    if (activeTabName === "wrong") renderWrong();

    enterPureQuiz({ state: "wrong", wrongTag: tag });
    const label = tag ? `「${tag === "__untagged__" ? "未标记错因" : tag}」` : "";
    toast(`↺ 已重置 ${label}${wrongIds.length} 道错题，答对自动移出错题本！`);
  }

  async function redoCurrentGroup() {
    if (!currentBank || !progress || !filtered.length) return;
    if (wrongSessionMode || document.getElementById("fState")?.value === "wrong") {
      await redoWrongBook();
      return;
    }
    const chapVal = document.getElementById("fChap")?.value || "all";
    const dayVal = document.getElementById("fDay")?.value || "all";
    const typeVal = document.getElementById("fType")?.value || "all";
    const stVal = document.getElementById("fState")?.value || "all";
    if (chapVal !== "all" && dayVal === "all" && typeVal === "all" && stVal === "all") {
      await redoChapter(chapVal, { stayInQuiz: true });
      return;
    }
    const answeredIds = filtered.filter((q) => progress.answers[q.id]).map((q) => q.id);
    if (!answeredIds.length) {
      curIdx = 0;
      renderQuiz();
      toast("当前这组题还没作答，已回到第 1 题！");
      return;
    }
    if (!confirm(`确定重做当前筛选的 ${filtered.length} 题吗？\n\n将清空其中已刷的 ${answeredIds.length} 题作答记录（错题本、收藏夹、AI 精讲与笔记全部保留）。`)) {
      return;
    }
    const now = Date.now();
    progress.deletedAnswersTs = progress.deletedAnswersTs || {};
    answeredIds.forEach((qid) => {
      delete progress.answers[qid];
      progress.deletedAnswersTs[qid] = now;
    });
    await saveProg();
    updateBankToolbar();
    curIdx = 0;
    multiDraft.clear();
    subReveal = false;
    lastAiGrade = null;
    renderQuiz();
    window.scrollTo({ top: 0, behavior: "smooth" });
    toast(`↺ 已重置当前 ${answeredIds.length} 题，开始重新刷！`);
  }

  async function renameChapter(oldName) {
    if (!currentBank) return;
    const existingChaps = new Set((currentBank.questions || []).map((q) => q.chapter));
    const next = prompt(`修改章节名称（输入已有章节名将自动合并）：`, oldName);
    if (next == null) return;
    const trimmed = next.trim();
    if (!trimmed) { toast("章节名称不能为空"); return; }
    if (trimmed === oldName) return;

    const isMerge = existingChaps.has(trimmed);
    let changed = 0;
    (currentBank.questions || []).forEach((q) => {
      if (q.chapter === oldName) {
        q.chapter = trimmed;
        changed++;
      }
    });
    if (Array.isArray(currentBank.plan)) {
      currentBank.plan.forEach((p) => {
        if (p && typeof p.title === "string" && p.title.includes(oldName)) {
          p.title = p.title.split(oldName).join(trimmed);
        }
      });
    }
    await Store.saveBank(currentBank);
    initFilters();
    renderHubChapters();
    if (activeTabName === "wrong") renderWrong();
    if (activeTabName === "plan") renderPlan();
    toast(isMerge ? `✅ 已将 ${changed} 题合并至《${trimmed}》` : `✅ 章节已改名为《${trimmed}》（共 ${changed} 题）`);
  }

  function syncHubFilterCount() {
    const cnt = computeFilteredQuestions().length;
    const btn = document.getElementById("btnStartFiltered");
    if (btn) btn.textContent = `开始刷这 ${cnt} 题 →`;
  }

  function openChapterPure(chapName) {
    resetFilters();
    document.getElementById("fChap").value = chapName;
    quizReturnTarget = "hub";
    enterPureQuiz();
  }

  function enterPureQuiz(overrides) {
    if (!currentBank) return;
    const o = overrides || {};
    if (document.getElementById("viewHub").style.display !== "none" && quizReturnTarget !== "shell") {
      quizReturnTarget = "hub";
    }
    if (o.reset) resetFilters();
    if (o.day !== undefined) document.getElementById("fDay").value = String(o.day);
    if (o.chapter !== undefined) document.getElementById("fChap").value = o.chapter;
    if (o.state !== undefined) {
      ["fDay", "fChap", "fType"].forEach((id) => { document.getElementById(id).value = "all"; });
      document.getElementById("fState").value = o.state;
    }
    wrongTagFilter = (document.getElementById("fState")?.value === "wrong" && o.wrongTag)
      ? String(o.wrongTag)
      : "";
    if (typeof o.recite === "boolean") {
      reciteMode = o.recite;
      const b = document.getElementById("btnRecite");
      if (b) b.classList.toggle("on", reciteMode);
    }
    if (typeof o.shuffle === "boolean") {
      shuffleMode = o.shuffle;
      const b = document.getElementById("btnShuffle");
      if (b) b.classList.toggle("on", shuffleMode);
    }

    applyFilter(o.limit);
    if (!filtered.length) {
      toast("当前筛选条件下没有题目，已为你切换显示全部题目");
      resetFilters();
      applyFilter();
    }

    // 方案 B：进入错题本默认直接进入「现刷重做模式」，无需逐题解锁即可重新作答
    const isWrongView = (document.getElementById("fState")?.value === "wrong");
    wrongSessionMode = isWrongView;
    wrongSessionDone = {};
    wrongPrevChoice = {};
    if (wrongSessionMode) {
      filtered.forEach((q) => {
        const prev = progress.answers[q.id];
        if (prev && prev.choice) wrongPrevChoice[q.id] = String(prev.choice);
      });
    }

    // 如果是常规「继续刷题」且无特殊筛选，自动定位到第一道未做题（体验超顺滑！）
    if (!o.state && !o.keepIdx && !shuffleMode && document.getElementById("fState").value === "all") {
      const firstTodo = filtered.findIndex((q) => !progress.answers[q.id]);
      if (firstTodo > 0) curIdx = firstTodo;
    }

    document.body.classList.add("in-pure-quiz");
    document.getElementById("viewHome").style.display = "none";
    document.getElementById("viewHub").style.display = "none";
    const subTop = document.getElementById("subTopbar");
    if (subTop) subTop.style.display = "none";
    document.getElementById("viewQuizPure").style.display = "flex";
    showJump = false;
    renderQuiz();
    window.scrollTo({ top: 0 });
  }

  function renderWrongTagFilterBar() {
    const bar = document.getElementById("pureWrongTagBar");
    if (!bar) return;
    if (!wrongSessionMode || !currentBank || !progress) {
      bar.style.display = "none";
      bar.innerHTML = "";
      return;
    }
    const qs = currentBank.questions || [];
    const qIdSet = new Set(qs.map((q) => q.id));
    const validWrongIds = Object.keys(progress.wrongSet || {}).filter((qid) => qIdSet.has(qid));
    if (!validWrongIds.length && !wrongTagFilter) {
      bar.style.display = "none";
      bar.innerHTML = "";
      return;
    }
    const tagCount = {};
    let untagged = 0;
    validWrongIds.forEach((qid) => {
      const tgs = getQuestionWrongTags(qid);
      if (!tgs.length) untagged++;
      else tgs.forEach((t) => { tagCount[t] = (tagCount[t] || 0) + 1; });
    });
    const sortedTags = Object.entries(tagCount).sort((a, b) => {
      if (a[0] === "蒙对") return -1;
      if (b[0] === "蒙对") return 1;
      return b[1] - a[1];
    });
    // 只有至少标过 1 条错因（或当前正处于某错因筛选中）才显示筛选条，避免未标错因用户多出空条
    if (!sortedTags.length && !wrongTagFilter) {
      bar.style.display = "none";
      bar.innerHTML = "";
      return;
    }
    const pills = [
      `<button type="button" class="wtb-pill ${!wrongTagFilter ? "active" : ""}" onclick="App.switchWrongTagInQuiz('')">全部错题 <span>${validWrongIds.length}</span></button>`,
      ...sortedTags.map(([tg, cnt]) => {
        const isG = tg === "蒙对";
        const isAct = wrongTagFilter === tg;
        const safe = esc(tg).replace(/'/g, "\\'");
        return `<button type="button" class="wtb-pill ${isG ? "is-guess" : ""} ${isAct ? "active" : ""}" onclick="App.switchWrongTagInQuiz('${safe}')">${isG ? "🎲 " : ""}${esc(tg)} <span>${cnt}</span></button>`;
      }),
      ...(untagged > 0
        ? [`<button type="button" class="wtb-pill ${wrongTagFilter === "__untagged__" ? "active" : ""}" onclick="App.switchWrongTagInQuiz('__untagged__')">未标错因 <span>${untagged}</span></button>`]
        : [])
    ];
    bar.innerHTML = `<div class="wtb-inner">${pills.join("")}</div>`;
    bar.style.display = "";
  }

  function switchWrongTagInQuiz(tag) {
    if (!currentBank) return;
    const nextTag = String(tag || "");
    wrongTagFilter = nextTag;
    const stateEl = document.getElementById("fState");
    if (stateEl) stateEl.value = "wrong";
    applyFilter();
    if (!filtered.length) {
      toast(nextTag ? `「${nextTag === "__untagged__" ? "未标错因" : nextTag}」已全部消灭，已切回全部错题` : "🎉 错题已全部清零！");
      if (nextTag) {
        wrongTagFilter = "";
        applyFilter();
      }
    }
    wrongSessionMode = true;
    filtered.forEach((q) => {
      const prev = progress.answers[q.id];
      if (prev && prev.choice && !wrongPrevChoice[q.id]) wrongPrevChoice[q.id] = String(prev.choice);
    });
    curIdx = 0;
    renderQuiz();
    window.scrollTo({ top: 0 });
  }

  function exitPureQuiz() {
    closeQuizSheet();
    closeJumpSheet();
    closeTutorSheet();
    closeNoteSheet();
    wrongTagFilter = "";
    const bar = document.getElementById("pureWrongTagBar");
    if (bar) { bar.style.display = "none"; bar.innerHTML = ""; }
    document.body.classList.remove("in-pure-quiz");
    document.getElementById("viewQuizPure").style.display = "none";
    if (quizReturnTarget === "hub" && currentBank) {
      document.getElementById("viewHub").style.display = "";
      const subTop = document.getElementById("subTopbar");
      if (subTop) subTop.style.display = "flex";
      updateBankToolbar();
      if (activeTabName === "plan") renderPlan();
      if (activeTabName === "wrong") renderWrong();
      window.scrollTo({ top: 0 });
    } else {
      quizReturnTarget = "hub";
      switchMainTab(mainTab || "home");
    }
  }

  function openQuizSheet() {
    syncQuizSheetState();
    document.getElementById("sheetQuizMenu").classList.add("open");
  }

  function closeQuizSheet() {
    const el = document.getElementById("sheetQuizMenu");
    if (el) el.classList.remove("open");
  }

  function syncQuizSheetState() {
    ["Warm", "Green", "Dark"].forEach((x) => {
      const el = document.getElementById("shTh" + x);
      if (el) el.classList.toggle("active", prefs.theme === x.toLowerCase());
    });
    const r = document.getElementById("shRecite");
    const s = document.getElementById("shShuffle");
    const d = document.getElementById("shDedup");
    const fa = document.getElementById("shFastAI");
    const pf = document.getElementById("shPrefetch");
    if (r) r.classList.toggle("active", reciteMode);
    if (s) s.classList.toggle("active", shuffleMode);
    if (d) d.classList.toggle("active", dedupMode);
    if (fa) fa.classList.toggle("active", !!prefs.fastSingleAI);
    if (pf) pf.classList.toggle("active", !!prefs.autoPrefetch);

    const redoGrp = document.getElementById("shRedoGroupBtn");
    if (redoGrp) {
      const chapVal = document.getElementById("fChap")?.value || "all";
      const dayVal = document.getElementById("fDay")?.value || "all";
      const typeVal = document.getElementById("fType")?.value || "all";
      const stVal = document.getElementById("fState")?.value || "all";
      if (wrongSessionMode || stVal === "wrong") {
        const remWrong = Object.keys(progress?.wrongSet || {}).length;
        redoGrp.textContent = `↺ 重做全部错题（剩余 ${remWrong} 题）`;
      } else if (chapVal !== "all" && dayVal === "all" && typeVal === "all" && stVal === "all") {
        const shortChap = chapVal.length > 14 ? chapVal.slice(0, 14) + "…" : chapVal;
        redoGrp.textContent = `↺ 重做本章《${shortChap}》（保留错题与收藏）`;
      } else {
        redoGrp.textContent = `↺ 重做当前这 ${filtered.length} 题（保留错题与收藏）`;
      }
    }
  }

  function getEffectiveSingleModel(cfg) {
    if (!prefs.fastSingleAI) return "";
    return (AI && typeof AI.getSuggestedFastModel === "function")
      ? AI.getSuggestedFastModel(cfg)
      : "";
  }

  function refreshFastSingleAIBadge() {
    const cfg = Store.getAIConfig();
    const suggested = (AI && typeof AI.getSuggestedFastModel === "function") ? AI.getSuggestedFastModel(cfg) : "";
    const dispName = suggested === "nd-fast" ? "qwen-flash" : suggested;
    const btn = document.getElementById("meFastSingleBtn");
    const sub = document.getElementById("meFastSingleSub");
    if (btn) {
      btn.textContent = prefs.fastSingleAI ? (dispName ? `已开 · ${dispName}` : "已开启") : "已关闭";
      btn.classList.toggle("primary", !!prefs.fastSingleAI);
    }
    if (sub) {
      sub.textContent = dispName
        ? `开启后单题精讲与追问优先走 ${dispName}（约 1.5~3 秒出完）`
        : "千问/智谱/Gemini 接口支持自动切极速模型；当前接口已默认启用流式提速";
    }
  }

  function toggleFastSingleAI() {
    if (!prefs.fastSingleAI && !hasAIConfigured()) {
      toast("请先激活 8 位兑换码或配置自有 API Key", 2600);
      openAICfgModal();
      return;
    }
    prefs.fastSingleAI = !prefs.fastSingleAI;
    Store.savePrefs(prefs);
    syncQuizSheetState();
    refreshFastSingleAIBadge();
    const cfg = Store.getAIConfig();
    const fastModel = getEffectiveSingleModel(cfg);
    const fastDisp = fastModel === "nd-fast" ? "qwen-flash" : fastModel;
    if (prefs.fastSingleAI) {
      toast(fastDisp
        ? `⚡ 单题精讲已开启极速模型：${fastDisp}（约 1.5~3 秒出完）`
        : "⚡ 已开启极速模式（已启用流式输出与精简提速）", 2600);
    } else {
      const mainDisp = isRedeemActive(cfg) ? "qwen-plus" : (cfg.model || "默认模型");
      toast(`已恢复使用主模型：${mainDisp}`);
    }
  }

  let prefetchInFlight = new Set();
  function toggleAutoPrefetch() {
    if (!prefs.autoPrefetch && !hasAIConfigured()) {
      toast("请先激活 8 位兑换码或配置自有 API Key", 2600);
      openAICfgModal();
      return;
    }
    prefs.autoPrefetch = !prefs.autoPrefetch;
    Store.savePrefs(prefs);
    syncQuizSheetState();
    const pfBtn = document.getElementById("mePrefetchBtn");
    if (pfBtn) {
      pfBtn.textContent = prefs.autoPrefetch ? "已开启" : "已关闭";
      pfBtn.classList.toggle("primary", !!prefs.autoPrefetch);
    }
    toast(prefs.autoPrefetch ? "⚡ 已开启后台自动预讲下 2 题！" : "已关闭后台预讲");
    if (prefs.autoPrefetch) prefetchUpcomingQuestions();
  }

  function prefetchUpcomingQuestions() {
    if (!prefs.autoPrefetch || !hasAIConfigured() || !currentBank || !filtered.length) return;
    const cfg = Store.getAIConfig();
    const style = prefs.tutorStyle || "killer";
    const bankName = currentBank.name;
    const modelOverride = getEffectiveSingleModel(cfg);
    [curIdx + 1, curIdx + 2].forEach((idx) => {
      if (idx < 0 || idx >= filtered.length) return;
      const q = filtered[idx];
      if (!q || q.aiKiller || killerDraftMap[q.id] || prefetchInFlight.has(q.id)) return;
      prefetchInFlight.add(q.id);
      AI.explainQuestionKiller(q, bankName, cfg, { userChoice: "", style, modelOverride, wrongTags: getQuestionWrongTags(q.id) })
        .then((res) => {
          killerDraftMap[q.id] = res;
          if (filtered[curIdx] && filtered[curIdx].id === q.id) renderQuiz();
        })
        .catch(() => {})
        .finally(() => { prefetchInFlight.delete(q.id); });
    });
  }

  function toggleCurrentStar() {
    const q = filtered[curIdx];
    if (q) toggleStar(q.id);
  }
  function editCurrentQuestion() {
    const q = filtered[curIdx];
    if (q) openEditQuestion(q.id);
  }
  function copyCurrentAskAI() {
    const q = filtered[curIdx];
    if (q) copyAskAI(q.id);
  }
  function redoCurrentQuestion() {
    const q = filtered[curIdx];
    if (q) redoOne(q.id);
  }

  function toggleMobileDrawer(forceState) {
    const isOpen = typeof forceState === "boolean"
      ? forceState
      : !document.body.classList.contains("mobile-drawer-open");
    document.body.classList.toggle("mobile-drawer-open", isOpen);
    const btn = document.getElementById("btnMobileTools");
    if (btn) btn.textContent = isOpen ? "✕ 收起" : "⚙️ 工具";
  }

  function updateRankBadge() {
    const el = document.getElementById("rankBadge");
    if (!el || !currentBank || !progress) return;
    const total = currentBank.questions.length;
    const ok = Object.values(progress.answers || {}).filter((x) => x.correct).length;
    const pct = total ? ok / total : 0;
    let title = "冲刺萌新";
    if (pct >= 0.85 && ok >= 10) title = "满绩战神";
    else if (pct >= 0.6 && ok >= 6) title = "高分稳过";
    else if (pct >= 0.3 && ok >= 3) title = "渐入佳境";
    const isNarrow = window.innerWidth <= 720;
    el.textContent = isNarrow
      ? `${ok}/${total}对` + ((progress.streak || 0) >= 3 ? ` 🔥${progress.streak}` : "")
      : `${title} · ${ok}/${total}对` + ((progress.streak || 0) >= 3 ? ` · 🔥${progress.streak}连击` : "");
  }

  async function saveProg() {
    if (!progress) return;
    await Store.saveProgress(progress);
    updateRankBadge();
  }

  function initFilters() {
    const qs = currentBank.questions || [];
    const plan = currentBank.plan || [];
    const fcs = currentBank.flashcards || [];

    const restoreSel = (sel, prevVal) => {
      if (prevVal && [...sel.options].some((o) => o.value === prevVal)) {
        sel.value = prevVal;
      }
    };

    const fDay = document.getElementById("fDay");
    const prevDay = fDay.value;
    fDay.innerHTML = `<option value="all">📅 全部天数 (${qs.length}题)</option>`;
    const days = [...new Set(qs.map((q) => q.day))].sort((a, b) => a - b);
    days.forEach((d) => {
      const cnt = qs.filter((q) => q.day === d).length;
      const p = plan.find((x) => x.day === d);
      const opt = document.createElement("option");
      opt.value = d;
      opt.textContent = `Day ${d}${p ? "：" + p.title : ""} (${cnt}题)`;
      fDay.appendChild(opt);
    });
    restoreSel(fDay, prevDay);

    const fChap = document.getElementById("fChap");
    const prevChap = fChap.value;
    const grpMode = getChapGroupMode(currentBank);
    const grpAllLabel = grpMode === "topic" ? `📚 全部${currentBank.topicLabel || "教材章节"}` : "📚 全部章节";
    fChap.innerHTML = `<option value="all">${esc(grpAllLabel)}</option>`;
    getOrderedGroups(currentBank, grpMode).forEach((c) => {
      const cnt = qs.filter((q) => getQuestionGroup(q, grpMode) === c).length;
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = `${c} (${cnt}题)`;
      fChap.appendChild(opt);
    });
    restoreSel(fChap, prevChap);

    const fType = document.getElementById("fType");
    const prevType = fType.value;
    fType.innerHTML = `<option value="all">🎯 全部题型</option>`;
    const typeGroups = [
      { key: "single_all", label: "单选题", fn: (q) => ["single", "case", "b1"].includes(q.type) },
      { key: "multi", label: "多选题", fn: (q) => q.type === "multi" },
      { key: "judge", label: "判断题", fn: (q) => q.type === "judge" },
      { key: "blank", label: "填空题", fn: (q) => q.type === "blank" },
      { key: "short", label: "简答/主观题", fn: (q) => q.type === "short" }
    ];
    typeGroups.forEach((tg) => {
      const cnt = qs.filter(tg.fn).length;
      if (cnt > 0) {
        const opt = document.createElement("option");
        opt.value = tg.key;
        opt.textContent = `${tg.label} (${cnt}题)`;
        fType.appendChild(opt);
      }
    });
    restoreSel(fType, prevType);

    const fcSel = document.getElementById("fcCat");
    const prevFc = fcSel.value;
    fcSel.innerHTML = `<option value="all">全部模块 (${fcs.length}张)</option>`;
    [...new Set(fcs.map((x) => x.cat))].forEach((c) => {
      const cnt = fcs.filter((x) => x.cat === c).length;
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = `${c} (${cnt}张)`;
      fcSel.appendChild(opt);
    });
    restoreSel(fcSel, prevFc);
  }

  function computeFilteredQuestions(limitN) {
    if (!currentBank) return [];
    const qs = currentBank.questions || [];
    const d = document.getElementById("fDay").value;
    const c = document.getElementById("fChap").value;
    const t = document.getElementById("fType").value;
    const st = document.getElementById("fState").value;

    const grpMode = getChapGroupMode(currentBank);
    let list = qs.filter((q) => {
      if (d !== "all" && String(q.day) !== d) return false;
      if (c !== "all" && getQuestionGroup(q, grpMode) !== c) return false;
      if (t === "single_all" && !["single", "case", "b1"].includes(q.type)) return false;
      if (t !== "all" && t !== "single_all" && q.type !== t) return false;
      if (dedupMode && q.dup) return false;
      if (st === "todo" && progress.answers[q.id]) return false;
      if (st === "wrong") {
        if (!progress.wrongSet[q.id]) return false;
        if (wrongTagFilter) {
          const tags = getQuestionWrongTags(q.id);
          if (wrongTagFilter === "__untagged__" ? tags.length > 0 : !tags.includes(wrongTagFilter)) return false;
        }
      }
      if (st === "star" && !progress.stars[q.id]) return false;
      if (st === "warn" && !q.warn) return false;
      if (st === "nocue" && (q.cue || q.tip)) return false;
      return true;
    });

    if (limitN && list.length > limitN) {
      list = list.slice(0, limitN);
    }
    return list;
  }

  function refreshQuizInPlace() {
    if (!currentBank) return;
    const curQId = filtered[curIdx]?.id || null;
    const byId = new Map((currentBank.questions || []).map((q) => [q.id, q]));
    if (filtered.length) {
      filtered = filtered.map((q) => byId.get(q.id)).filter(Boolean);
    }
    if (!filtered.length) {
      filtered = computeFilteredQuestions();
    }
    if (curQId) {
      const idx = filtered.findIndex((q) => q.id === curQId);
      curIdx = idx >= 0 ? idx : Math.min(curIdx, Math.max(0, filtered.length - 1));
    } else {
      curIdx = Math.min(curIdx, Math.max(0, filtered.length - 1));
    }
    updateMobileFilterSummary();
    renderQuiz();
    if (document.getElementById("sheetJump")?.classList.contains("open")) {
      renderJumpSheet();
    }
  }

  function applyFilter(limitN) {
    if (!currentBank) return;
    filtered = computeFilteredQuestions();

    if (shuffleMode) {
      filtered = [...filtered].sort(() => Math.random() - 0.5);
    }
    if (limitN && filtered.length > limitN) {
      filtered = filtered.slice(0, limitN);
    }
    curIdx = 0;
    multiDraft.clear();
    subReveal = false;
    lastAiGrade = null;
    updateMobileFilterSummary();
    renderQuiz();
  }

  function toggleMobileFilters() {
    mobileFiltersOpen = !mobileFiltersOpen;
    const bar = document.getElementById("quizFilterBar");
    const btn = document.getElementById("btnMobileFilter");
    if (bar) bar.classList.toggle("mobile-collapsed", !mobileFiltersOpen);
    if (btn) btn.textContent = mobileFiltersOpen ? "🔍 收起筛选栏 ▴" : "🔍 筛选章节 / 题型 / 模式 ▾";
  }

  function updateMobileFilterSummary() {
    const el = document.getElementById("mobileFilterSummary");
    if (!el || !currentBank) return;
    const parts = [];
    const d = document.getElementById("fDay").value;
    const c = document.getElementById("fChap").value;
    const t = document.getElementById("fType").value;
    const st = document.getElementById("fState").value;
    if (d !== "all") parts.push(`Day ${d}`);
    if (c !== "all") parts.push(c);
    if (t !== "all") {
      const sel = document.getElementById("fType");
      parts.push(sel.options[sel.selectedIndex]?.textContent.replace(/\s*\(\d+题\)/, "") || t);
    }
    if (st !== "all") {
      const stMap = { todo: "未做", wrong: "错题", star: "收藏", warn: "争议", nocue: "缺解析" };
      parts.push(stMap[st] || st);
    }
    if (reciteMode) parts.push("背题");
    if (shuffleMode) parts.push("乱序");
    if (dedupMode) parts.push("去重");
    el.textContent = parts.length ? `${parts.join(" · ")} (${filtered.length}题)` : `全部 (${filtered.length}题)`;
  }

  function resetFilters() {
    wrongTagFilter = "";
    ["fDay", "fChap", "fType", "fState"].forEach((id) => {
      document.getElementById(id).value = "all";
    });
    applyFilter();
  }

  function toggleRecite() {
    reciteMode = !reciteMode;
    const b = document.getElementById("btnRecite");
    if (b) b.classList.toggle("on", reciteMode);
    syncQuizSheetState();
    renderQuiz();
  }
  function toggleShuffle() {
    shuffleMode = !shuffleMode;
    const b = document.getElementById("btnShuffle");
    if (b) b.classList.toggle("on", shuffleMode);
    syncQuizSheetState();
    applyFilter();
  }
  function toggleDedup() {
    dedupMode = !dedupMode;
    const b = document.getElementById("btnDedup");
    if (b) b.classList.toggle("on", dedupMode);
    syncQuizSheetState();
    applyFilter();
  }
  function startMock50() {
    resetFilters();
    const limit = Math.min(50, (currentBank.questions || []).length);
    enterPureQuiz({ shuffle: true, limit });
    toast(`已开启随机 ${limit} 题冲刺模考`);
  }

  // ========= 6 大题型刷题渲染 =========
  function getBlankSlotsCount(q) {
    const ansParts = String(q.ans || "").split(/[；;|｜\n]+/).map((s) => s.trim()).filter(Boolean);
    const stemSlots = (String(q.stem || "").match(/_{2,}|（\s*）|\(\s*\)/g) || []).length;
    return Math.max(1, Math.min(6, Math.max(ansParts.length, stemSlots)));
  }

  function normalizeBlankText(s) {
    return String(s || "")
      .trim()
      .toLowerCase()
      .replace(/[\s，,。\.、;；:：（）()【】\[\]]+/g, "");
  }

  function renderQuiz() {
    const host = document.getElementById("quizHost");
    const counterEl = document.getElementById("pureCounter");
    const fillEl = document.getElementById("pureProgFill");
    const starEl = document.getElementById("pureStarBtn");

    if (!filtered.length) {
      if (counterEl) counterEl.textContent = "0 / 0";
      if (fillEl) fillEl.style.width = "0%";
      host.innerHTML = `<div style="text-align:center;padding:56px 20px">
        <strong style="font-size:1.05rem">当前条件下没有题目了</strong>
        <div style="color:var(--muted);margin:10px 0 22px;font-size:0.9rem">可以返回科目大厅切换章节，或恢复全部题目。</div>
        <button class="btn primary" onclick="App.resetFilters();App.renderQuiz()">恢复显示全部 ${(currentBank.questions || []).length} 题</button>
      </div>`;
      return;
    }

    const q = filtered[curIdx];
    const rec = wrongSessionMode
      ? (wrongSessionDone[q.id] ? progress.answers[q.id] : null)
      : progress.answers[q.id];
    const revealed = reciteMode || !!rec || subReveal;
    const pct = Math.round(((curIdx + 1) / filtered.length) * 100);
    const starred = !!progress.stars[q.id];

    if (counterEl) counterEl.textContent = `${curIdx + 1} / ${filtered.length} ▾`;
    if (fillEl) fillEl.style.width = pct + "%";
    if (starEl) {
      starEl.textContent = starred ? "★" : "☆";
      starEl.classList.toggle("starred", starred);
    }

    let sharedHtml = "";
    if (q.shared) {
      sharedHtml = `<div class="shared-box"><span class="shared-label">共用病例 / 材料</span>${esc(q.shared)}</div>`;
    } else if (q.b1) {
      sharedHtml = `<div class="shared-box"><span class="shared-label">${esc(q.b1)}</span></div>`;
    }

    let bodyHtml = "";
    if (q.type === "blank") {
      const slotCnt = getBlankSlotsCount(q);
      const savedArr = (rec && Array.isArray(rec.blankInputs)) ? rec.blankInputs : [];
      const inputsHtml = Array.from({ length: slotCnt }).map((_, i) => `
        <div class="blank-row">
          <span class="blank-badge">空 ${i + 1}</span>
          <input type="text" class="text-input blank-inp" data-bidx="${i}" value="${esc(savedArr[i] || "")}" ${rec ? "disabled" : ""} placeholder="输入第 ${i + 1} 空答案..." />
        </div>
      `).join("");
      bodyHtml = `<div class="sub-area">
        <div class="blank-inputs">${inputsHtml}</div>
        <div class="sub-actions">
          ${!revealed ? `<button class="btn primary" onclick="App.submitBlank()">核对答案</button><button class="btn" onclick="App.revealSubjective()">查看答案</button>` : ""}
          ${revealed && !rec ? `<button class="btn ok sm" onclick="App.rateSubjective(true)">算我答对</button><button class="btn err sm" onclick="App.rateSubjective(false)">加入错题</button>` : ""}
        </div>
      </div>`;
    } else if (q.type === "short") {
      const hasKey = hasAIConfigured();
      bodyHtml = `<div class="sub-area">
        <textarea class="text-area" id="shortAnswerInp" rows="4" ${rec ? "disabled" : ""} placeholder="可在此列出答题要点，再点下方查看参考答案自评...">${esc(rec ? rec.userText || "" : "")}</textarea>
        <div class="sub-actions">
          ${!revealed ? `<button class="btn primary" onclick="App.revealSubjective()">查看参考要点</button>` : ""}
          ${revealed && !rec ? `
            <button class="btn ok" onclick="App.rateSubjective(true)">已掌握</button>
            <button class="btn err" onclick="App.rateSubjective(false)">没背熟 · 入错题</button>
          ` : ""}
          ${hasKey ? `<button class="btn sm" onclick="App.aiGradeShort()">AI 批改打分</button>` : ""}
        </div>
        ${lastAiGrade && lastAiGrade.qId === q.id ? renderAiGradeBox(lastAiGrade.result) : ""}
      </div>`;
    } else {
      const isMulti = q.type === "multi";
      const isJudge = q.type === "judge";
      const ansSet = new Set(String(q.ans || "").toUpperCase().match(/[A-F]/g) || []);
      const chosenSet = new Set(String(rec ? rec.choice : "").toUpperCase().match(/[A-F]/g) || []);

      const multiHintHtml = isMulti && !revealed
        ? `<div class="multi-hint">多选题：勾选全部正确项后点提交</div>`
        : "";

      const optsHtml = (q.opts || []).map((o, i) => {
        const L = String.fromCharCode(65 + i);
        const cleanText = o.replace(/^[A-Z][\.．、\)\）]\s*/i, "");
        let cls = "pure-opt" + (isMulti ? " multi-box" : "");
        if (revealed) {
          cls += " locked";
          if (ansSet.has(L)) {
            cls += " correct";
            if (isMulti && rec && !chosenSet.has(L)) cls += " missed";
          } else if (chosenSet.has(L)) {
            cls += " wrong";
          }
        } else if (isMulti && multiDraft.has(L)) {
          cls += " selected";
        }
        return `<button class="${cls}" onclick="App.pickOpt('${L}')">
          <span class="opt-key">${L}</span>
          <span>${esc(cleanText)}</span>
        </button>`;
      }).join("");

      const multiSubmitHtml = isMulti && !revealed
        ? `<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn primary" onclick="App.submitMulti()">提交多选（已选：${[...multiDraft].sort().join("") || "无"}）</button>
            <button class="btn" onclick="App.clearMultiDraft()">清空</button>
          </div>`
        : "";

      bodyHtml = `${multiHintHtml}<div class="pure-opts ${isJudge ? "judge-grid" : ""}">${optsHtml}</div>${multiSubmitHtml}`;
    }

    // 解析区（仅答完或背题时出现；支持 4 格秒懂 AI 精讲 + 变式自测 + 追问老师）
    let expHtml = "";
    if (revealed) {
      let headCls = "pure-exp-head";
      const ansDisplay = q.type === "judge"
        ? (q.ans === "A" ? "A. 正确" : q.ans === "B" ? "B. 错误" : (q.ans || "暂无"))
        : (q.ans || "暂无标答");
      let headTxt = `参考答案：${ansDisplay}`;
      let isErr = false;
      if (rec) {
        headCls += rec.correct ? " ok" : " err";
        isErr = !rec.correct;
        if (q.type === "blank" || q.type === "short") {
          headTxt = rec.correct ? "已掌握" : "已收录进错题本";
        } else {
          headTxt = rec.correct
            ? `回答正确 · ${ansDisplay}`
            : `选了 ${rec.choice}，正确答案：${ansDisplay}`;
        }
      }

      const unsavedDraft = killerDraftMap[q.id] || null;
      const activeKiller = unsavedDraft || q.aiKiller || null;
      const isGenericTip = !!(q.tip && q.tip.length > 8 && (tipFreqMap[q.tip] || 0) >= 5 && !activeKiller);
      const curStyle = prefs.tutorStyle || "killer";
      const styleOptsHtml = Object.values(AI.TUTOR_STYLES || {}).map((st) =>
        `<option value="${st.id}" ${st.id === curStyle ? "selected" : ""}>${esc(st.short)}</option>`
      ).join("");

      const legacyExpHtml = activeKiller ? "" : `
        ${isGenericTip ? `<div class="generic-tip-badge">章节通用速览 · 点下方 AI 补本题专属精讲</div>` : ""}
        ${q.cue ? `<div class="pure-exp-line"><span class="pure-exp-k">题眼</span>${esc(q.cue)}</div>` : ""}
        ${q.tip ? `<div class="pure-exp-line"><span class="pure-exp-k">秒选</span>${esc(q.tip)}</div>` : ""}
        ${q.origExp ? `<div class="pure-exp-line" style="color:var(--muted)"><span class="pure-exp-k">解析</span>${esc(q.origExp)}</div>` : ""}
      `;

      const killerHtml = activeKiller ? renderKillerCard(q, activeKiller, !!unsavedDraft) : "";
      const isGuessed = !!(rec && rec.correct && rec.guessed);
      const qTags = getQuestionWrongTags(q.id);
      const guessPillHtml = (rec && rec.correct && !reciteMode)
        ? `<button type="button" class="guess-pill ${isGuessed ? "on" : ""}" onclick="App.toggleGuessedWrong('${q.id}')">${isGuessed ? "✓ 蒙对 · 已收错题" : "🎲 蒙对·收错题"}</button>`
        : "";

      const customTags = Array.isArray(prefs.customWrongTags) ? prefs.customWrongTags : [];
      const allTagChoices = [
        ...(isGuessed || qTags.includes("蒙对") ? ["蒙对"] : []),
        ...PRESET_WRONG_TAGS,
        ...customTags,
        ...qTags
      ].filter((v, i, arr) => v && arr.indexOf(v) === i);

      const wrongReasonBarHtml = ((isErr || isGuessed) && !reciteMode)
        ? `<div class="wrong-reason-bar">
            <span class="wr-label">🏷️ 错因</span>
            <div class="wr-pills">
              ${allTagChoices.map((tg) => `<button type="button" class="wr-pill ${qTags.includes(tg) ? "on" : ""}" onclick="App.toggleWrongTag('${q.id}', '${esc(tg).replace(/'/g, "\\'")}')">${esc(tg)}</button>`).join("")}
              <button type="button" class="wr-pill add" onclick="App.addCustomWrongTag('${q.id}')">+ 自定义</button>
            </div>
          </div>`
        : "";

      const unifiedNote = getUnifiedQuestionNote(q);
      const hasNote = !!(unifiedNote.text || unifiedNote.imgs.length);
      const savedNoteHtml = hasNote
        ? `<div class="my-note-card">
            <div class="my-note-head">
              <span class="my-note-title">📝 我的笔记</span>
              <button type="button" class="my-note-edit-btn" onclick="App.openNoteSheet('${q.id}')">编辑</button>
            </div>
            ${unifiedNote.text ? `<div class="my-note-body">${formatRichText(unifiedNote.text)}</div>` : ""}
            ${unifiedNote.imgs.length ? `<div class="my-note-imgs">${unifiedNote.imgs.map((src, idx) => `<img class="my-note-thumb" src="${src}" alt="笔记配图${idx + 1}" loading="lazy" onclick="App.openNoteImgLightbox('${q.id}', ${idx})" />`).join("")}</div>` : ""}
          </div>`
        : "";
      const fcExistIdx = findExistingFlashcardIndex(q);
      const hasCard = fcExistIdx >= 0;
      const fcBtnTxt = hasCard ? "✓ 已在闪卡" : "⚡ 存为闪卡";
      const fcBtnCls = hasCard ? "ai-pill-btn saved" : "ai-pill-btn";

      expHtml = `<div class="pure-explain ${(isErr || isGuessed) ? "is-err" : ""}">
        <div class="${headCls}"><span>${esc(headTxt)}</span>${guessPillHtml}</div>
        ${(q.type === "blank" || q.type === "short") ? `<div class="pure-exp-line"><span class="pure-exp-k">参考答案</span>${esc(ansDisplay)}</div>` : ""}
        ${legacyExpHtml}
        ${q.solImg ? `<div class="sol-img-wrap"><img class="sol-img" src="${esc(q.solImg)}" alt="原卷解答图" loading="lazy" onclick="App.openImgLightbox('${esc(q.solImg)}')" /></div>` : ""}
        ${q.warn && !activeKiller ? `<div class="warn-banner">${esc(q.warn)}</div>` : ""}
        ${wrongReasonBarHtml}
        <div class="ai-exp-bar">
          <button class="ai-pill-btn ${activeKiller ? "" : "primary"}" id="btnSingleAI" ${loadingSingleAI ? "disabled" : ""} onclick="App.generateSingleAI('${q.id}')">
            ${loadingSingleAI ? "⏳ 正在写秒懂精讲..." : (activeKiller ? "↻ 换风格重讲" : "✨ AI 补精讲")}
          </button>
          <button class="ai-pill-btn accent" onclick="App.openTutorSheet('${q.id}')">💬 追问老师</button>
          <button class="${fcBtnCls}" onclick="App.saveQuestionToFlashcard('${q.id}')" title="将本题题眼与秒选一键加入闪卡">${fcBtnTxt}</button>
          <button class="ai-pill-btn ${hasNote ? "saved" : ""}" onclick="App.openNoteSheet('${q.id}')">${hasNote ? "📝 编辑笔记" : "📝 记笔记"}</button>
          <select class="ai-style-sel" title="切换 AI 讲题风格" onchange="App.setTutorStyle(this.value)">${styleOptsHtml}</select>
        </div>
        <div id="killerCardSlot" data-qid="${esc(q.id)}">${killerHtml}</div>
        ${savedNoteHtml}
      </div>`;
    }

    renderWrongTagFilterBar();
    const typeTxt = q.typeLabel || Parser.TYPE_LABELS[q.type] || "题目";
    const metaRight = [reciteMode ? "背题模式" : "", q.warn ? "有争议提醒" : ""].filter(Boolean).join(" · ");
    const curQTags = getQuestionWrongTags(q.id);
    const hasRecallInfo = wrongSessionMode && (curQTags.length > 0 || !!wrongPrevChoice[q.id]);
    const wrongRecallStripHtml = hasRecallInfo
      ? `<div class="wrong-recall-strip">
          <span class="wrs-left">
            <span class="wrs-ico">${curQTags.includes("蒙对") && curQTags.length === 1 ? "🎲" : "🏷️"}</span>
            ${curQTags.length
              ? `<span class="wrs-lbl">上次错因：</span>${curQTags.map((t) => `<span class="wrs-tag ${t === "蒙对" ? "is-guess" : ""}">${esc(t)}</span>`).join("")}`
              : `<span class="wrs-lbl">错题重做</span>`}
          </span>
          ${wrongPrevChoice[q.id] ? `<span class="wrs-prev">曾误选 ${esc(wrongPrevChoice[q.id])}</span>` : ""}
        </div>`
      : "";
    const bankNameEl = document.getElementById("pureBankName");
    if (bankNameEl && currentBank) bankNameEl.textContent = currentBank.name || "";

    const isLastQ = curIdx === filtered.length - 1;
    const remWrongCnt = wrongSessionMode
      ? Object.keys(progress.wrongSet || {}).filter((qid) => {
          if (!wrongTagFilter) return true;
          const tgs = getQuestionWrongTags(qid);
          return wrongTagFilter === "__untagged__" ? tgs.length === 0 : tgs.includes(wrongTagFilter);
        }).length
      : 0;
    const nextBtnHtml = (isLastQ && wrongSessionMode && revealed && remWrongCnt > 0)
      ? `<button class="pure-nav-btn primary" onclick="App.redoWrongBook()">↺ 再刷剩余 ${remWrongCnt} 道错题</button>`
      : `<button class="pure-nav-btn primary" onclick="App.move(1)" ${isLastQ ? "disabled" : ""}>${isLastQ ? (wrongSessionMode && revealed && remWrongCnt === 0 ? "🎉 错题已清零" : "已到最后一题") : "下一题"}</button>`;

    host.innerHTML = `<div class="pure-q-wrap ${revealed ? "has-exp" : ""}">
      <div class="pure-q-main">
        <div class="pure-q-meta">
          <span>${esc(typeTxt)} · ${esc(q.chapter)}${q.topic && q.topic !== q.chapter ? " · " + esc(q.topic) : ""}</span>
          ${metaRight ? `<span style="color:var(--accent)">${esc(metaRight)}</span>` : ""}
        </div>
        ${wrongRecallStripHtml}
        ${sharedHtml}
        <h2 class="pure-q-stem">${esc(q.stem)}</h2>
        ${q.qImg ? `<div class="q-img-wrap"><img class="q-img" src="${esc(q.qImg)}" alt="试题配图" loading="lazy" onclick="App.openImgLightbox('${esc(q.qImg)}')" /></div>` : ""}
        ${bodyHtml}
        <div class="pure-nav">
          <button class="pure-nav-btn" onclick="App.move(-1)" ${curIdx === 0 ? "disabled" : ""}>上一题</button>
          ${nextBtnHtml}
        </div>
      </div>
      ${revealed ? `<div class="pure-q-side">${expHtml}</div>` : ""}
    </div>`;
    if (prefs.autoPrefetch) prefetchUpcomingQuestions();
  }

  function renderAiGradeBox(r) {
    return `<div class="ai-grade-box">
      <strong>🤖 AI 阅卷得分：${r.score ?? "-"} 分 ${r.pass ? "✅ 达标" : "⚠️ 建议再背"}</strong>
      ${r.matched && r.matched.length ? `<div style="margin-top:4px;color:var(--ok)">✓ 踩中要点：${esc(r.matched.join("；"))}</div>` : ""}
      ${r.missed && r.missed.length ? `<div style="margin-top:4px;color:var(--err)">✗ 遗漏/偏差：${esc(r.missed.join("；"))}</div>` : ""}
      ${r.comment ? `<div style="margin-top:4px;color:var(--muted)">💡 建议：${esc(r.comment)}</div>` : ""}
    </div>`;
  }

  async function pickOpt(L) {
    const q = filtered[curIdx];
    const alreadyDone = wrongSessionMode ? !!wrongSessionDone[q?.id] : !!progress.answers[q?.id];
    if (!q || reciteMode || alreadyDone) return;
    if (q.type === "multi") {
      if (multiDraft.has(L)) multiDraft.delete(L);
      else multiDraft.add(L);
      renderQuiz();
      return;
    }
    const ok = q.ans ? (L === q.ans) : true;
    progress.answers[q.id] = { choice: L, correct: ok, ts: Date.now() };
    if (wrongSessionMode) wrongSessionDone[q.id] = true;
    Store.bumpTodayCount();
    if (ok) {
      progress.streak = (progress.streak || 0) + 1;
      delete progress.wrongSet[q.id];
      clearGuessedTagOnGraduate(q.id);
      if (wrongSessionMode) toast("✅ 答对了！已自动移出错题本", 1500);
    } else {
      progress.streak = 0;
      progress.wrongSet[q.id] = true;
    }
    await saveProg();
    renderQuiz();
  }

  function clearMultiDraft() {
    multiDraft.clear();
    renderQuiz();
  }

  async function submitMulti() {
    const q = filtered[curIdx];
    if (!q || !multiDraft.size) { toast("请至少勾选一个选项"); return; }
    const choice = [...multiDraft].sort().join("");
    const target = Parser.normalizeChoiceAns(q.ans);
    const ok = target ? (choice === target) : true;
    progress.answers[q.id] = { choice, correct: ok, ts: Date.now() };
    if (wrongSessionMode) wrongSessionDone[q.id] = true;
    Store.bumpTodayCount();
    if (ok) {
      progress.streak = (progress.streak || 0) + 1;
      delete progress.wrongSet[q.id];
      clearGuessedTagOnGraduate(q.id);
      if (wrongSessionMode) toast("✅ 答对了！已自动移出错题本", 1500);
    } else {
      progress.streak = 0;
      progress.wrongSet[q.id] = true;
    }
    multiDraft.clear();
    await saveProg();
    renderQuiz();
  }

  async function submitBlank() {
    const q = filtered[curIdx];
    const inputs = [...document.querySelectorAll(".blank-inp")].map((el) => el.value.trim());
    const ansParts = String(q.ans || "").split(/[；;|｜\n]+/).map((s) => s.trim()).filter(Boolean);
    if (!inputs.some(Boolean)) {
      subReveal = true;
      renderQuiz();
      return;
    }
    let allMatch = ansParts.length > 0;
    for (let i = 0; i < ansParts.length; i++) {
      const userNorm = normalizeBlankText(inputs[i] || "");
      // 支持标答里用 "或" / "/" 给出同义词，如 "费城（或Ph）"
      const alts = ansParts[i].split(/[\/]|或|[（(]或/).map((a) => normalizeBlankText(a)).filter(Boolean);
      const hit = alts.some((a) => userNorm === a || (a.length >= 2 && userNorm.includes(a)));
      if (!hit) { allMatch = false; break; }
    }
    if (allMatch) {
      progress.answers[q.id] = { choice: inputs.join("；"), blankInputs: inputs, correct: true, ts: Date.now() };
      if (wrongSessionMode) wrongSessionDone[q.id] = true;
      Store.bumpTodayCount();
      progress.streak = (progress.streak || 0) + 1;
      delete progress.wrongSet[q.id];
      clearGuessedTagOnGraduate(q.id);
      await saveProg();
      toast(wrongSessionMode ? "✅ 全部填对！已移出错题本" : "✅ 全部填对！");
    } else {
      subReveal = true;
      toast("请对照标准答案确认（如意思一致可手动点「算我答对」）", 2600);
    }
    renderQuiz();
  }

  function revealSubjective() {
    subReveal = true;
    renderQuiz();
  }

  async function rateSubjective(ok) {
    const q = filtered[curIdx];
    const blankInps = [...document.querySelectorAll(".blank-inp")].map((el) => el.value.trim());
    const shortTxt = document.getElementById("shortAnswerInp")?.value || "";
    progress.answers[q.id] = {
      choice: ok ? "已掌握" : "没背熟",
      blankInputs: blankInps.length ? blankInps : undefined,
      userText: shortTxt,
      correct: ok,
      ts: Date.now()
    };
    if (wrongSessionMode) wrongSessionDone[q.id] = true;
    Store.bumpTodayCount();
    if (ok) {
      progress.streak = (progress.streak || 0) + 1;
      delete progress.wrongSet[q.id];
      clearGuessedTagOnGraduate(q.id);
      if (wrongSessionMode) toast("✅ 已掌握，自动移出错题本！", 1500);
    } else {
      progress.streak = 0;
      progress.wrongSet[q.id] = true;
    }
    subReveal = false;
    await saveProg();
    renderQuiz();
  }

  async function aiGradeShort() {
    const q = filtered[curIdx];
    const userTxt = document.getElementById("shortAnswerInp")?.value.trim();
    if (!userTxt) { toast("请先在输入框写下你的答题要点再让 AI 批改"); return; }
    const cfg = Store.getAIConfig();
    toast("🤖 AI 阅卷中...");
    try {
      const res = await AI.gradeShortAnswer(q, userTxt, cfg);
      lastAiGrade = { qId: q.id, result: res };
      subReveal = true;
      renderQuiz();
    } catch (e) {
      toast("❌ AI 批改失败：" + e.message, 3500);
    }
  }

  function renderKillerCard(q, k, isUnsaved) {
    const isStreaming = !!k.streaming;
    const matchBadge = isStreaming
      ? `<span class="killer-badge"><span class="killer-streaming-dot"></span> 实时生成中...</span>`
      : (q.ans
        ? (k.ansMatch
          ? `<span class="killer-badge ok">与题库一致</span>`
          : `<span class="killer-badge warn">⚠️ 参考 ${esc(k.refAns)} · 与题库不同</span>`)
        : `<span class="killer-badge ok">AI 补全答案：${esc(k.refAns)}</span>`);

    const snipeTitle = k.userChoice ? `🎯 狙击错选 ${esc(k.userChoice)}` : "🎯 防坑排雷";
    const tenItems = Array.isArray(k.masterTen) && k.masterTen.length
      ? `<div class="killer-block">
          <div class="killer-bk-lbl">🚀 做一通十（同考法全家桶）</div>
          <ul class="killer-ten-list">${k.masterTen.map((t) => `<li>${formatRichText(t)}</li>`).join("")}</ul>
        </div>`
      : "";

    const vState = variantMap[q.id];
    const variantHtml = renderVariantCard(q.id, vState);
    const fcIdxHit = findExistingFlashcardIndex(q);
    const fcSaved = fcIdxHit >= 0 && !!(currentBank.flashcards[fcIdxHit]?.fromKiller);

    const noAnimCls = (isStreaming || k._settledFromStream) ? "no-anim" : "";
    return `<div class="killer-card ${isStreaming ? "is-streaming" : ""} ${noAnimCls}" data-stream-qid="${esc(q.id)}">
      <div class="killer-head">
        <span class="killer-title">${isStreaming ? "⚡ AI 精讲" : (isUnsaved ? "✨ AI 精讲草稿" : "✨ AI 精讲")} · ${esc(k.styleShort || "秒杀派")}</span>
        <div class="killer-meta-badges">
          ${matchBadge}
          ${!isStreaming ? `<span class="killer-badge">可信度 ${esc(k.confidence || "高")}</span>` : ""}
        </div>
      </div>

      ${isStreaming ? `
        <div class="killer-block is-killer" data-kwrap="killer" style="${k.killer ? "" : "display:none"}">
          <div class="killer-bk-lbl">⚡ 秒杀大招</div>
          <div class="killer-bk-val" data-kval="killer">${formatRichText(k.killer || "")}</div>
        </div>
        <div class="killer-block" data-kwrap="plain" style="${k.plain ? "" : "display:none"}">
          <div class="killer-bk-lbl">🧠 一句人话</div>
          <div class="killer-bk-val" style="font-weight:500" data-kval="plain">${formatRichText(k.plain || "")}</div>
        </div>
        <div class="killer-block is-snipe" data-kwrap="snipe" style="${k.snipe ? "" : "display:none"}">
          <div class="killer-bk-lbl">${snipeTitle}</div>
          <div class="killer-bk-val" style="font-weight:500" data-kval="snipe">${formatRichText(k.snipe || "")}</div>
        </div>
        <div class="killer-block" data-kwrap="masterTen" style="${(Array.isArray(k.masterTen) && k.masterTen.length) ? "" : "display:none"}">
          <div class="killer-bk-lbl">🚀 做一通十（同考法全家桶）</div>
          <ul class="killer-ten-list" data-kval="masterTen">${(k.masterTen || []).map((t) => `<li>${formatRichText(t)}</li>`).join("")}</ul>
        </div>
      ` : `
        ${k.killer ? `<div class="killer-block is-killer">
          <div class="killer-bk-lbl">⚡ 秒杀大招</div>
          <div class="killer-bk-val">${formatRichText(k.killer)}</div>
        </div>` : ""}

        ${k.plain ? `<div class="killer-block">
          <div class="killer-bk-lbl">🧠 一句人话</div>
          <div class="killer-bk-val" style="font-weight:500">${formatRichText(k.plain)}</div>
        </div>` : ""}

        ${k.snipe ? `<div class="killer-block is-snipe">
          <div class="killer-bk-lbl">${snipeTitle}</div>
          <div class="killer-bk-val" style="font-weight:500">${formatRichText(k.snipe)}</div>
        </div>` : ""}

        ${tenItems}
        ${k.warn ? `<div class="warn-banner" style="margin-top:0">${esc(k.warn)}</div>` : ""}
      `}

      ${!isStreaming ? `<div class="killer-actions">
        ${isUnsaved
          ? `<button class="ai-pill-btn primary" onclick="App.saveKillerToQuestion('${q.id}')">✓ 保存到本题</button>`
          : `<span class="killer-badge ok">✓ 已保存至本题</span>`
        }
        <button class="ai-pill-btn ${fcSaved ? "saved" : ""}" onclick="App.saveKillerFlashcard('${q.id}')">${fcSaved ? "✓ 已收精讲闪卡" : "⚡ 收进精讲闪卡"}</button>
        <button class="ai-pill-btn" ${vState && vState.loading ? "disabled" : ""} onclick="App.runVariantTest('${q.id}')">
          ${vState && vState.loading ? "⏳ 出题中..." : "🎲 变式自测"}
        </button>
      </div>
      ${isUnsaved ? `<div class="killer-save-note">保存时只更新本题解析，不会覆盖题库原标答</div>` : ""}` : ""}
      ${variantHtml}
    </div>`;
  }

  /**
   * 局部静默更新流式 AI 精讲文本节点（绝不重绘整页 DOM，彻底零闪烁！）
   */
  function patchStreamingKillerCard(q, partial) {
    const slot = document.getElementById("killerCardSlot");
    if (!slot || slot.getAttribute("data-qid") !== q.id) return;
    let card = slot.querySelector(`.killer-card.is-streaming[data-stream-qid="${q.id}"]`);
    if (!card) {
      slot.innerHTML = renderKillerCard(q, partial, true);
      return;
    }
    const updateTextBlock = (key, text) => {
      const wrap = card.querySelector(`[data-kwrap="${key}"]`);
      const val = card.querySelector(`[data-kval="${key}"]`);
      if (!wrap || !val) return;
      if (text) {
        if (wrap.style.display === "none") wrap.style.display = "";
        const nextHtml = formatRichText(text);
        if (val.innerHTML !== nextHtml) val.innerHTML = nextHtml;
      }
    };
    updateTextBlock("killer", partial.killer);
    updateTextBlock("plain", partial.plain);
    updateTextBlock("snipe", partial.snipe);

    const mtWrap = card.querySelector('[data-kwrap="masterTen"]');
    const mtVal = card.querySelector('[data-kval="masterTen"]');
    if (mtWrap && mtVal && Array.isArray(partial.masterTen) && partial.masterTen.length) {
      if (mtWrap.style.display === "none") mtWrap.style.display = "";
      const nextHtml = partial.masterTen.map((t) => `<li>${formatRichText(t)}</li>`).join("");
      if (mtVal.innerHTML !== nextHtml) mtVal.innerHTML = nextHtml;
    }
  }

  function renderVariantCard(qId, vState) {
    if (!vState || (!vState.loading && !vState.data)) return "";
    if (vState.loading) {
      return `<div class="variant-card"><div class="variant-head"><span>🎲 正在为你现编一道同考点变式小题...</span></div></div>`;
    }
    const d = vState.data;
    const picked = vState.picked || "";
    const optsHtml = (d.opts || []).map((o, i) => {
      const L = String.fromCharCode(65 + i);
      let cls = "variant-opt";
      if (picked) {
        if (L === d.ans) cls += " ok";
        else if (L === picked) cls += " err";
      }
      return `<button class="${cls}" ${picked ? "disabled" : ""} onclick="App.pickVariantOpt('${qId}','${L}')">${esc(o)}</button>`;
    }).join("");

    const resHtml = picked
      ? `<div class="variant-res">
          <strong style="color:${picked === d.ans ? "var(--ok)" : "var(--err)"}">${picked === d.ans ? "🎉 变式秒杀！这串考点真的通了！" : `选了 ${picked}，正确答案 ${d.ans}`}</strong>
          <div style="margin-top:4px">${formatRichText(d.explain)}</div>
          <div style="margin-top:7px"><button class="mini-btn" onclick="App.runVariantTest('${qId}')">🎲 再来一道变式题</button></div>
        </div>`
      : "";

    return `<div class="variant-card">
      <div class="variant-head">
        <span>🎲 同考点变式自测（验证做一通十）</span>
        <button class="mini-btn" onclick="App.closeVariantTest('${qId}')">收起</button>
      </div>
      <div class="variant-stem">${esc(d.stem)}</div>
      <div class="variant-opts">${optsHtml}</div>
      ${resHtml}
    </div>`;
  }

  function setTutorStyle(styleId) {
    prefs.tutorStyle = styleId;
    Store.savePrefs(prefs);
    const st = (AI.TUTOR_STYLES || {})[styleId];
    if (st) toast(`已切换为「${st.label}」，点 AI 补精讲生效`);
  }

  async function generateSingleAI(qId) {
    const cfg = Store.getAIConfig();
    if (!hasAIConfigured()) {
      toast("输入 8 位兑换码免配即用，或填写自有 API Key 解锁 4 格精讲", 3200);
      openAICfgModal();
      return;
    }
    const q = currentBank.questions.find((x) => x.id === qId);
    if (!q) return;
    const rec = progress.answers[q.id];
    const userChoice = rec && rec.choice ? rec.choice : "";
    const modelOverride = getEffectiveSingleModel(cfg);
    loadingSingleAI = true;
    // 局部置灰按钮，避免点击瞬间整页重绘闪烁
    const aiBtn = document.getElementById("btnSingleAI");
    if (aiBtn) {
      aiBtn.disabled = true;
      aiBtn.textContent = "⏳ 正在写秒懂精讲...";
    } else {
      renderQuiz();
    }
    try {
      const res = await AI.explainQuestionKiller(q, currentBank.name, cfg, {
        userChoice,
        wrongTags: getQuestionWrongTags(q.id),
        style: prefs.tutorStyle || "killer",
        modelOverride,
        // 后台沿用 SSE 防卡顿加速通道，但界面不逐字抖动，全部生成完毕后一次性完整呈现
        onPartial: () => {}
      });
      res._settledFromStream = false;
      killerDraftMap[q.id] = res;
      toast("✨ 4 格秒懂精讲已生成！满意可点「保存到本题」");
    } catch (e) {
      if (killerDraftMap[q.id] && killerDraftMap[q.id].streaming) {
        delete killerDraftMap[q.id];
      }
      toast("❌ 生成失败：" + e.message, 3800);
    } finally {
      loadingSingleAI = false;
      const slot = document.getElementById("killerCardSlot");
      const aiBtn = document.getElementById("btnSingleAI");
      if (slot && slot.getAttribute("data-qid") === q.id && filtered[curIdx] && filtered[curIdx].id === q.id) {
        const finalK = killerDraftMap[q.id] || q.aiKiller || null;
        slot.innerHTML = finalK ? renderKillerCard(q, finalK, !!killerDraftMap[q.id]) : "";
        if (aiBtn) {
          aiBtn.disabled = false;
          aiBtn.textContent = finalK ? "↻ 换风格重讲" : "✨ AI 补精讲";
          aiBtn.classList.toggle("primary", !finalK);
        }
      } else {
        renderQuiz();
      }
    }
  }

  async function saveKillerToQuestion(qId) {
    const q = currentBank.questions.find((x) => x.id === qId);
    const draft = killerDraftMap[qId];
    if (!q || !draft) return;
    const cleanDraft = { ...draft, streaming: false };
    q.aiKiller = cleanDraft;
    if (cleanDraft.killer) q.cue = cleanDraft.killer;
    if (cleanDraft.plain) q.tip = cleanDraft.plain;
    if (!q.ans && cleanDraft.refAns) q.ans = cleanDraft.refAns;
    if (cleanDraft.warn) q.warn = cleanDraft.warn;
    currentBank.aiEnhanced = true;
    delete killerDraftMap[qId];
    await Store.saveBank(currentBank);
    rebuildTipFreqMap();
    updateBankToolbar();
    renderQuiz();
    toast("✅ 已永久保存到本题！");
  }

  function resolveCorrectAnswerText(q, stripLetter) {
    if (!q) return "";
    if (q.type === "judge") {
      return q.ans === "A" ? "正确" : q.ans === "B" ? "错误" : (q.ans || "");
    }
    if (["single", "multi", "case", "b1"].includes(q.type) && Array.isArray(q.opts) && q.opts.length && q.ans) {
      const letters = String(q.ans).toUpperCase().match(/[A-F]/g) || [];
      const matched = letters.map((L) => {
        const idx = L.charCodeAt(0) - 65;
        const raw = q.opts[idx] || L;
        return stripLetter ? String(raw).replace(/^[A-Z][\.．、\)\）]\s*/i, "").trim() : raw;
      }).filter(Boolean);
      if (matched.length) return matched.join("；");
    }
    return String(q.ans || "").trim();
  }

  function buildSimpleFlashcardFromQuestion(q) {
    const cat = String(q.chapter || "刷题速记").trim() || "刷题速记";
    const cleanStem = String(q.stem || "").replace(/\s+/g, " ").trim();
    const cue = String(q.cue || "").trim();
    const tip = String(q.tip || "").trim();

    // 解析栏一键闪卡：极简纯净方案 A（正面 = 题眼，背面 = 秒选，无多余 emoji 和选项字母）
    const front = cue || (cleanStem.length > 72 ? cleanStem.slice(0, 72) + "…" : cleanStem);
    let back = tip;
    if (!back) {
      const ansPure = resolveCorrectAnswerText(q, true);
      const origExp = String(q.origExp || "").trim();
      const note = String(q.tutorNote || "").trim();
      const parts = [];
      if (ansPure) parts.push(ansPure);
      if (origExp && origExp !== ansPure) parts.push(origExp);
      if (note && !parts.length) parts.push(note);
      back = parts.join("\n").trim() || "（暂无解析）";
    }
    return { cat, front, back, sourceQId: q.id, fromKiller: false };
  }

  function buildKillerFlashcard(q, k) {
    const cat = String(q.chapter || "AI大招速记").trim() || "AI大招速记";
    const cleanStem = String(q.stem || "").replace(/\s+/g, " ").trim();
    const cue = String(q.cue || "").trim();
    const front = (cue.length >= 4 ? cue : (k.cardFront || (cleanStem.length > 60 ? cleanStem.slice(0, 60) + "…" : cleanStem))).trim();

    const lines = [];
    if (k.killer) lines.push(`⚡ 秒杀大招：${k.killer.trim()}`);
    if (k.plain) lines.push(`🧠 一句人话：${k.plain.trim()}`);
    if (k.snipe) {
      const lbl = k.userChoice ? `🎯 狙击错选 ${k.userChoice}` : "🎯 防坑排雷";
      lines.push(`${lbl}：${k.snipe.trim()}`);
    }
    if (Array.isArray(k.masterTen) && k.masterTen.length) {
      lines.push("🚀 做一通十：");
      k.masterTen.forEach((t) => lines.push(`• ${String(t).trim()}`));
    }
    const back = lines.join("\n").trim() || (k.cardBack || "").trim() || resolveCorrectAnswerText(q, true);
    return { cat, front, back, sourceQId: q.id, fromKiller: true, killerStyle: k.style || "" };
  }

  function findExistingFlashcardIndex(q) {
    if (!currentBank || !Array.isArray(currentBank.flashcards) || !q) return -1;
    const fcs = currentBank.flashcards;
    const byId = fcs.findIndex((f) => f && f.sourceQId === q.id);
    if (byId >= 0) return byId;
    const cue = String(q.cue || "").trim();
    const stemHead = String(q.stem || "").replace(/\s+/g, " ").trim().slice(0, 72);
    const k = killerDraftMap[q.id] || q.aiKiller;
    const kFront = k && k.cardFront ? k.cardFront.trim() : "";
    return fcs.findIndex((f) => f && (
      (kFront && f.front === kFront) ||
      (cue && cue.length >= 5 && f.front === cue) ||
      (stemHead && f.front === stemHead)
    ));
  }

  async function saveQuestionToFlashcard(qId) {
    if (!currentBank) return;
    const q = currentBank.questions.find((x) => x.id === qId);
    if (!q) return;
    currentBank.flashcards = currentBank.flashcards || [];
    const existIdx = findExistingFlashcardIndex(q);
    if (existIdx >= 0) {
      toast("✓ 这道题已在闪卡库里，去底部「闪卡」页即可复习！");
      return;
    }
    const card = buildSimpleFlashcardFromQuestion(q);
    currentBank.flashcards.unshift(card);
    await Store.saveBank(currentBank);
    initFilters();
    updateBankToolbar();
    renderQuiz();
    toast("⚡ 已将题眼与秒选收进「闪卡」！");
  }

  async function saveKillerFlashcard(qId) {
    if (!currentBank) return;
    const q = currentBank.questions.find((x) => x.id === qId);
    const k = killerDraftMap[qId] || (q && q.aiKiller);
    if (!q || !k) return saveQuestionToFlashcard(qId);
    if (k.streaming) {
      toast("⏳ 等精讲生成完即可一键收进闪卡");
      return;
    }
    currentBank.flashcards = currentBank.flashcards || [];
    const card = buildKillerFlashcard(q, k);
    const existIdx = findExistingFlashcardIndex(q);

    if (existIdx >= 0) {
      const old = currentBank.flashcards[existIdx];
      if (!old.fromKiller || old.back !== card.back) {
        currentBank.flashcards[existIdx] = card;
        await Store.saveBank(currentBank);
        initFilters();
        updateBankToolbar();
        renderQuiz();
        toast(old.fromKiller ? "⚡ 已更新为最新 AI 精讲闪卡！" : "⚡ 已升级为完整 AI 精讲闪卡！");
      } else {
        toast("✓ 这张 AI 精讲闪卡已经在闪卡库里啦！");
      }
      return;
    }

    currentBank.flashcards.unshift(card);
    await Store.saveBank(currentBank);
    initFilters();
    updateBankToolbar();
    renderQuiz();
    toast("⚡ 已收进完整「AI 精讲闪卡」（含秒杀/人话/防坑/做一通十）！");
  }

  async function runVariantTest(qId) {
    if (!hasAIConfigured()) {
      toast("请先激活 8 位兑换码或填写自有 API Key 再开启变式自测", 2800);
      openAICfgModal();
      return;
    }
    const q = currentBank.questions.find((x) => x.id === qId);
    if (!q) return;
    const activeKiller = killerDraftMap[qId] || q.aiKiller || null;
    variantMap[qId] = { loading: true, data: null, picked: "" };
    renderQuiz();
    try {
      const data = await AI.generateVariantQuestion(q, currentBank.name, Store.getAIConfig(), activeKiller);
      variantMap[qId] = { loading: false, data, picked: "" };
    } catch (e) {
      delete variantMap[qId];
      toast("❌ 变式题生成失败：" + e.message, 3500);
    }
    renderQuiz();
  }

  function pickVariantOpt(qId, letter) {
    const st = variantMap[qId];
    if (!st || !st.data || st.picked) return;
    st.picked = letter;
    renderQuiz();
  }

  function closeVariantTest(qId) {
    delete variantMap[qId];
    renderQuiz();
  }

  // ========= 多轮「问 AI 老师」追问抽屉 =========
  function openTutorSheet(qId) {
    const q = currentBank && currentBank.questions.find((x) => x.id === qId);
    if (!q) return;
    if (tutorState.qId !== q.id) {
      tutorState = { qId: q.id, messages: [], loading: false };
    }
    const el = document.getElementById("sheetTutor");
    if (el) el.classList.add("open");
    renderTutorBody();
  }

  function closeTutorSheet() {
    const el = document.getElementById("sheetTutor");
    if (el) el.classList.remove("open");
  }

  function clearTutorChat() {
    tutorState.messages = [];
    tutorState.loading = false;
    renderTutorBody();
  }

  function renderTutorBody() {
    const host = document.getElementById("tutorBody");
    const sendBtn = document.getElementById("tutorSendBtn");
    if (!host || !currentBank) return;
    const q = currentBank.questions.find((x) => x.id === tutorState.qId);
    if (!q) return;
    const rec = progress.answers[q.id];
    const hasKey = hasAIConfigured();

    const chips = [];
    if (rec && !rec.correct && rec.choice && q.ans) {
      chips.push(`为什么不选 ${rec.choice}？它和 ${q.ans} 本质差在哪？`);
    }
    chips.push("用生活里的大白话例子再讲一遍");
    chips.push("编个顺口溜/谐音梗帮我 3 秒记住");
    chips.push("这道题考试还会换什么花样考？");

    const chipsHtml = `<div class="tutor-chips">${chips.map((c) => {
      const safe = c.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      return `<button class="tutor-chip" onclick="App.sendTutorMsg('${safe}')">${esc(c)}</button>`;
    }).join("")}</div>`;

    const nokeyHtml = !hasKey
      ? `<div class="tutor-nokey-box">
          <strong>🤖 还没启用 AI 老师</strong>
          <div style="margin-top:4px;color:var(--muted)">输入 8 位兑换码即可免配置直接追问（或填自有千问 / DeepSeek Key）；也可以一键复制去免费网页 AI 问。</div>
          <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn primary sm" onclick="App.closeTutorSheet();App.openAICfgModal()">🎁 兑换码 / 配 Key</button>
            <button class="btn sm" onclick="App.copyAskAI('${q.id}')">📋 复制去豆包/千问问</button>
          </div>
        </div>`
      : "";

    const msgsHtml = tutorState.messages.map((m, idx) => {
      if (m.role === "user") {
        return `<div class="tutor-msg user">${esc(m.content)}</div>`;
      }
      return `<div class="tutor-msg ai" data-tutor-idx="${idx}">
        <div class="tutor-msg-content">${m.content ? formatRichText(m.content) : `<span style="color:var(--muted)">⏳ 老师正在组织讲解...</span>`}</div>
        ${!m.streaming ? `<div class="tutor-msg-actions">
          <button class="tutor-msg-act" onclick="App.saveTutorReplyToNote(${idx})">📌 存为本题笔记</button>
          <button class="tutor-msg-act" onclick="App.copyTutorReply(${idx})">📋 复制</button>
        </div>` : ""}
      </div>`;
    }).join("");

    const loadingHtml = (tutorState.loading && !tutorState.messages.some((m) => m.streaming))
      ? `<div class="tutor-msg ai" style="color:var(--muted)">⏳ 老师正在用人话组织讲解...</div>`
      : "";

    host.innerHTML = `
      <div class="tutor-q-preview">
        <strong>Q${q.num} · ${esc(q.stem.slice(0, 72))}${q.stem.length > 72 ? "..." : ""}</strong>
        <div>参考答案：${esc(q.ans || "暂无")}${rec && rec.choice ? ` · 你的作答：${esc(rec.choice)}` : ""}</div>
      </div>
      ${nokeyHtml}
      ${!tutorState.messages.length ? `<div style="font-size:0.84rem;color:var(--muted);padding:0 2px">想搞懂哪个地方？点下方快捷问题，或者直接打字追问到懂为止：</div>${chipsHtml}` : ""}
      ${msgsHtml}
      ${loadingHtml}
    `;

    if (sendBtn) sendBtn.disabled = tutorState.loading;
    host.scrollTop = host.scrollHeight;
  }

  async function sendTutorMsg(presetText) {
    if (tutorState.loading) return;
    const inp = document.getElementById("tutorInput");
    const text = String(presetText !== undefined ? presetText : (inp ? inp.value : "")).trim();
    if (!text) return;
    if (presetText === undefined && inp) inp.value = "";

    const q = currentBank && currentBank.questions.find((x) => x.id === tutorState.qId);
    if (!q) return;

    if (!hasAIConfigured()) {
      toast("请先激活 8 位兑换码或配置自有 API Key，也可一键复制去豆包免费问", 2800);
      renderTutorBody();
      return;
    }

    const historySnap = tutorState.messages.slice();
    const cfg = Store.getAIConfig();
    const modelOverride = getEffectiveSingleModel(cfg);
    tutorState.messages.push({ role: "user", content: text });
    const aiMsg = { role: "assistant", content: "", streaming: true };
    tutorState.messages.push(aiMsg);
    const aiMsgIdx = tutorState.messages.length - 1;
    tutorState.loading = true;
    renderTutorBody();

    try {
      const rec = progress.answers[q.id];
      const activeKiller = killerDraftMap[q.id] || q.aiKiller || null;
      const reply = await AI.askTutorChat(q, currentBank.name, historySnap, text, cfg, {
        userChoice: rec ? rec.choice : "",
        wrongTags: getQuestionWrongTags(q.id),
        killerDraft: activeKiller,
        style: prefs.tutorStyle || "killer",
        modelOverride,
        onPartial: (fullText) => {
          aiMsg.content = fullText;
          const host = document.getElementById("tutorBody");
          const bubble = host && host.querySelector(`[data-tutor-idx="${aiMsgIdx}"] .tutor-msg-content`);
          if (bubble) {
            bubble.innerHTML = formatRichText(fullText);
            host.scrollTop = host.scrollHeight;
          } else {
            renderTutorBody();
          }
        }
      });
      aiMsg.content = String(reply || "").trim();
      aiMsg.streaming = false;
    } catch (e) {
      aiMsg.content = `❌ 请求出错：${e.message}\n（可以检查 API Key / 余额后重试）`;
      aiMsg.streaming = false;
    } finally {
      tutorState.loading = false;
      renderTutorBody();
    }
  }

  async function saveTutorReplyToNote(msgIdx) {
    const m = tutorState.messages[msgIdx];
    const q = currentBank && currentBank.questions.find((x) => x.id === tutorState.qId);
    if (!m || !q || !progress) return;
    const existing = getUnifiedQuestionNote(q);
    const nextText = existing.text ? (existing.text + "\n---\n" + m.content) : m.content;
    progress.notes = progress.notes || {};
    const rec = { text: nextText, ts: Date.now() };
    if (existing.imgs.length) rec.imgs = existing.imgs.slice(0, 2);
    progress.notes[q.id] = rec;
    if (q.tutorNote) {
      delete q.tutorNote;
      await Store.saveBank(currentBank);
    }
    await saveProg();
    renderQuiz();
    toast("📝 已追加到「我的笔记」！");
  }

  // ========= v4.18：1A 错题归因 + G1 蒙对收错题 + 2A 个人文字/插图笔记 =========
  function clearGuessedTagOnGraduate(qId) {
    const cur = getQuestionWrongTags(qId);
    if (cur.includes("蒙对")) {
      setQuestionWrongTags(qId, cur.filter((x) => x !== "蒙对"));
    }
  }

  function getQuestionWrongTags(qId) {
    if (!progress) return [];
    const arr = progress.wrongTags && Array.isArray(progress.wrongTags[qId]) ? progress.wrongTags[qId] : [];
    return arr.filter(Boolean);
  }

  function setQuestionWrongTags(qId, tags) {
    if (!progress) return;
    progress.wrongTags = progress.wrongTags || {};
    progress.wrongTagsMeta = progress.wrongTagsMeta || {};
    const clean = [...new Set((tags || []).map((t) => String(t || "").trim()).filter(Boolean))];
    const now = Date.now();
    progress.wrongTagsMeta[qId] = { tags: clean, ts: now };
    if (clean.length) progress.wrongTags[qId] = clean;
    else delete progress.wrongTags[qId];
  }

  async function toggleWrongTag(qId, tag) {
    if (!progress || !qId || !tag) return;
    const cur = getQuestionWrongTags(qId);
    const next = cur.includes(tag) ? cur.filter((x) => x !== tag) : [...cur, tag];
    setQuestionWrongTags(qId, next);
    await saveProg();
    renderQuiz();
    if (activeTabName === "wrong") renderWrong();
  }

  async function addCustomWrongTag(qId) {
    if (!progress || !qId) return;
    const raw = prompt("输入自定义错因标签（2~8 字，如：公式记反、单位换算）：", "");
    if (raw == null) return;
    const tag = raw.trim().slice(0, 10);
    if (!tag) return;
    prefs.customWrongTags = Array.isArray(prefs.customWrongTags) ? prefs.customWrongTags : [];
    if (!PRESET_WRONG_TAGS.includes(tag) && tag !== "蒙对" && !prefs.customWrongTags.includes(tag)) {
      prefs.customWrongTags.push(tag);
      if (prefs.customWrongTags.length > 12) prefs.customWrongTags = prefs.customWrongTags.slice(-12);
      Store.savePrefs(prefs);
    }
    const cur = getQuestionWrongTags(qId);
    if (!cur.includes(tag)) setQuestionWrongTags(qId, [...cur, tag]);
    await saveProg();
    renderQuiz();
    if (activeTabName === "wrong") renderWrong();
    toast(`🏷️ 已标记错因「${tag}」`, 1400);
  }

  async function toggleGuessedWrong(qId) {
    if (!progress || !qId) return;
    const rec = progress.answers && progress.answers[qId];
    if (!rec || !rec.correct) return;
    const nextGuessed = !rec.guessed;
    rec.guessed = nextGuessed;
    rec.ts = Date.now();
    const curTags = getQuestionWrongTags(qId);
    if (nextGuessed) {
      progress.wrongSet[qId] = true;
      if (!curTags.includes("蒙对")) setQuestionWrongTags(qId, ["蒙对", ...curTags]);
      toast("🎲 已标为「蒙对」并收入错题本", 1600);
    } else {
      delete progress.wrongSet[qId];
      if (curTags.includes("蒙对")) setQuestionWrongTags(qId, curTags.filter((x) => x !== "蒙对"));
      toast("已取消蒙对标记，移出错题本", 1500);
    }
    await saveProg();
    updateBankToolbar();
    renderQuiz();
    if (activeTabName === "wrong") renderWrong();
  }

  function getUnifiedQuestionNote(q) {
    if (!q) return { text: "", imgs: [] };
    const rec = progress && progress.notes && progress.notes[q.id];
    const text = (rec && typeof rec.text === "string")
      ? rec.text.trim()
      : String(q.tutorNote || "").trim();
    const imgs = (rec && Array.isArray(rec.imgs)) ? rec.imgs.filter(Boolean).slice(0, 2) : [];
    return { text, imgs };
  }

  function openNoteSheet(qId) {
    const q = currentBank && currentBank.questions.find((x) => x.id === qId);
    if (!q) return;
    const u = getUnifiedQuestionNote(q);
    noteSheetState = { qId, imgs: [...u.imgs] };
    const ta = document.getElementById("noteSheetText");
    if (ta) ta.value = u.text;
    const sub = document.getElementById("noteSheetSub");
    if (sub) sub.textContent = `Q${q.num || ""} · 文字自动云同步 · 图片压缩存本机`;
    const clrBtn = document.getElementById("btnClearNote");
    if (clrBtn) clrBtn.style.display = (u.text || u.imgs.length) ? "" : "none";
    renderNoteSheetImgs();
    document.getElementById("sheetNote")?.classList.add("open");
    if (ta && !u.text) setTimeout(() => ta.focus(), 80);
  }

  function closeNoteSheet() {
    document.getElementById("sheetNote")?.classList.remove("open");
    noteSheetState = { qId: null, imgs: [] };
  }

  function renderNoteSheetImgs() {
    const host = document.getElementById("noteSheetImgs");
    const cntEl = document.getElementById("noteImgCount");
    if (!host) return;
    const imgs = noteSheetState.imgs || [];
    if (cntEl) cntEl.textContent = `${imgs.length} / 2`;
    let html = imgs.map((src, i) => `
      <div class="note-sheet-thumb-wrap">
        <img src="${src}" alt="配图${i + 1}" onclick="App.openImgLightbox('${src}')" />
        <button type="button" class="note-sheet-del" onclick="App.removeNoteSheetImg(${i})" aria-label="删除图片">✕</button>
      </div>
    `).join("");
    if (imgs.length < 2) {
      html += `<button type="button" class="note-sheet-add-img" onclick="document.getElementById('noteImgInput').click()">
        <span style="font-size:1.35rem;line-height:1">＋</span>
        <span>插图</span>
      </button>`;
    }
    host.innerHTML = html;
  }

  function compressImageToDataUrl(file, maxSide, quality) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("图片格式不支持"));
        img.onload = () => {
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (!w || !h) return reject(new Error("无效图片尺寸"));
          if (w > maxSide || h > maxSide) {
            const ratio = Math.min(maxSide / w, maxSide / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/jpeg", quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function handleNoteImagePick(file) {
    if (!noteSheetState.qId || !file) return;
    if ((noteSheetState.imgs || []).length >= 2) {
      toast("每题最多添加 2 张配图哦");
      return;
    }
    try {
      const dataUrl = await compressImageToDataUrl(file, 800, 0.72);
      noteSheetState.imgs.push(dataUrl);
      renderNoteSheetImgs();
      const kb = Math.round((dataUrl.length * 0.75) / 1024);
      toast(`🖼️ 已压缩插图（约 ${kb}KB）`, 1400);
    } catch (e) {
      toast("❌ 插图失败：" + e.message);
    }
  }

  function removeNoteSheetImg(idx) {
    if (!Array.isArray(noteSheetState.imgs)) return;
    noteSheetState.imgs.splice(idx, 1);
    renderNoteSheetImgs();
  }

  async function saveNoteSheet() {
    const qId = noteSheetState.qId;
    const q = currentBank && currentBank.questions.find((x) => x.id === qId);
    if (!q || !progress) return;
    const text = (document.getElementById("noteSheetText")?.value || "").trim();
    const imgs = (noteSheetState.imgs || []).slice(0, 2);
    progress.notes = progress.notes || {};
    if (!text && !imgs.length) {
      progress.notes[qId] = { text: "", ts: Date.now(), cleared: true };
    } else {
      const rec = { text, ts: Date.now() };
      if (imgs.length) rec.imgs = imgs;
      progress.notes[qId] = rec;
    }
    if (q.tutorNote) {
      delete q.tutorNote;
      await Store.saveBank(currentBank);
    }
    await saveProg();
    closeNoteSheet();
    renderQuiz();
    toast(text || imgs.length ? "📝 笔记已保存！" : "已清空本题笔记", 1500);
  }

  async function clearNoteSheet() {
    const ta = document.getElementById("noteSheetText");
    if (ta) ta.value = "";
    noteSheetState.imgs = [];
    renderNoteSheetImgs();
    await saveNoteSheet();
  }

  function openNoteImgLightbox(qId, idx) {
    const q = currentBank && currentBank.questions.find((x) => x.id === qId);
    if (!q) return;
    const u = getUnifiedQuestionNote(q);
    if (u.imgs[idx]) openImgLightbox(u.imgs[idx]);
  }

  function copyTutorReply(msgIdx) {
    const m = tutorState.messages[msgIdx];
    if (m) copyText(m.content, "✅ 已复制老师讲解！");
  }

  async function redoOne(id) {
    delete progress.answers[id];
    delete wrongSessionDone[id];
    progress.deletedAnswersTs = progress.deletedAnswersTs || {};
    progress.deletedAnswersTs[id] = Date.now();
    subReveal = false;
    lastAiGrade = null;
    await saveProg();
    renderQuiz();
  }

  function move(d) {
    const next = curIdx + d;
    if (next >= 0 && next < filtered.length) {
      curIdx = next;
      multiDraft.clear();
      subReveal = false;
      lastAiGrade = null;
      renderQuiz();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function goIdx(i) {
    if (i < 0 || i >= filtered.length) return;
    curIdx = i;
    showJump = false;
    closeJumpSheet();
    multiDraft.clear();
    subReveal = false;
    lastAiGrade = null;
    renderQuiz();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openJumpSheet() {
    if (!filtered.length) return;
    jumpFilter = "all";
    showJump = true;
    renderJumpSheet();
    const el = document.getElementById("sheetJump");
    if (el) el.classList.add("open");
    requestAnimationFrame(() => {
      const curEl = document.querySelector("#jumpSheetGrid .j-dot.cur");
      if (curEl && typeof curEl.scrollIntoView === "function") {
        curEl.scrollIntoView({ block: "center", behavior: "instant" });
      }
    });
  }

  function closeJumpSheet() {
    showJump = false;
    const el = document.getElementById("sheetJump");
    if (el) el.classList.remove("open");
  }

  function setJumpFilter(f) {
    jumpFilter = f || "all";
    renderJumpSheet();
  }

  function renderJumpSheet() {
    const grid = document.getElementById("jumpSheetGrid");
    const sub = document.getElementById("jumpSheetSub");
    if (!grid) return;

    let okCnt = 0;
    let errCnt = 0;
    let todoCnt = 0;
    let starCnt = 0;
    filtered.forEach((item) => {
      const a = wrongSessionMode
        ? (wrongSessionDone[item.id] ? progress.answers[item.id] : null)
        : progress.answers[item.id];
      if (!a) todoCnt++;
      else if (a.correct) okCnt++;
      else errCnt++;
      if (progress.stars[item.id]) starCnt++;
    });

    if (sub) {
      sub.textContent = wrongSessionMode
        ? `本轮错题共 ${filtered.length} 题 · 已消灭 ${okCnt} · 仍错 ${errCnt} · 待重做 ${todoCnt}`
        : `共 ${filtered.length} 题 · 已对 ${okCnt} · 错题 ${errCnt} · 未做 ${todoCnt}`;
    }

    document.querySelectorAll("#jumpFilterPills .pill-toggle").forEach((btn) => {
      const f = btn.getAttribute("data-jf");
      btn.classList.toggle("on", f === jumpFilter);
      if (f === "all") btn.textContent = `全部 ${filtered.length}`;
      else if (f === "todo") btn.textContent = `未做 ${todoCnt}`;
      else if (f === "wrong") btn.textContent = `错题 ${errCnt}`;
      else if (f === "star") btn.textContent = `收藏 ${starCnt}`;
    });

    const items = [];
    filtered.forEach((item, idx) => {
      const a = wrongSessionMode
        ? (wrongSessionDone[item.id] ? progress.answers[item.id] : null)
        : progress.answers[item.id];
      const starred = !!progress.stars[item.id];
      if (jumpFilter === "todo" && a) return;
      if (jumpFilter === "wrong" && !(a && !a.correct)) return;
      if (jumpFilter === "star" && !starred) return;
      let c = "j-dot";
      if (idx === curIdx) c += " cur";
      if (a) c += a.correct ? " ok" : " err";
      if (starred) c += " starred";
      items.push(`<button type="button" class="${c}" onclick="App.goIdx(${idx})">${item.num}</button>`);
    });

    grid.innerHTML = items.length
      ? items.join("")
      : `<div class="jump-empty-tip">当前分类下没有题目</div>`;
  }

  function toggleJump() {
    const isOpen = document.getElementById("sheetJump")?.classList.contains("open");
    if (isOpen) closeJumpSheet();
    else openJumpSheet();
  }

  async function toggleStar(id) {
    progress.starsMeta = progress.starsMeta || {};
    if (progress.stars[id]) {
      delete progress.stars[id];
      progress.starsMeta[id] = { on: false, ts: Date.now() };
    } else {
      progress.stars[id] = true;
      progress.starsMeta[id] = { on: true, ts: Date.now() };
    }
    await saveProg();
    renderQuiz();
  }

  function copyAskAI(id) {
    const q = currentBank.questions.find((x) => x.id === id);
    if (!q) return;
    const txt = `【${currentBank.name} · Q${q.num} (${q.typeLabel})】\n${q.shared ? q.shared + "\n" : ""}${q.stem}\n${q.opts && q.opts.length ? q.opts.join("\n") + "\n" : ""}参考答案：${q.ans || "暂无"}\n${q.cue ? "题眼：" + q.cue + "\n" : ""}${q.tip ? "秒选：" + q.tip : ""}\n请帮我通俗讲透这道题为什么选这个答案，并顺便给一个考前速记口诀：`;
    copyText(txt, "✅ 已复制本题，可直接粘贴发给 AI 或同学群！");
  }

  // ========= 闪卡视图 =========
  function toggleFcTodo() {
    fcOnlyTodo = !fcOnlyTodo;
    document.getElementById("fcOnlyTodo").classList.toggle("on", fcOnlyTodo);
    renderFlashcard(true);
  }

  function renderFlashcard(resetIdx) {
    const fcs = currentBank.flashcards || [];
    const cat = document.getElementById("fcCat").value;
    fcFiltered = fcs.map((x, idx) => ({ ...x, _i: idx })).filter((x) => {
      if (cat !== "all" && x.cat !== cat) return false;
      if (fcOnlyTodo && progress.fcKnown[x._i]) return false;
      return true;
    });
    if (resetIdx || fcIdx >= fcFiltered.length) fcIdx = 0;
    fcFlipped = false;

    const knownCnt = Object.keys(progress.fcKnown || {}).length;
    document.getElementById("fcProgress").textContent = `已掌握 ${knownCnt} / ${fcs.length} 张`;

    const host = document.getElementById("fcHost");
    if (!fcs.length) {
      host.innerHTML = `<div class="card" style="text-align:center;padding:42px 20px">
        <div style="font-size:2.2rem;margin-bottom:8px">⚡</div>
        <strong>当前题库还没有「高频题眼闪卡」</strong>
        <div style="color:var(--muted);margin:8px 0 18px;font-size:0.9rem">可以用 AI 一键从题库里自动提炼 25 张高频口诀/公式闪卡，也可以手动添加。</div>
        <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap">
          <button class="btn accent" onclick="App.openEnhanceModal()">✨ 用 AI 一键生成高频闪卡</button>
          <button class="btn" onclick="App.addManualFlashcard()">➕ 手动加一张闪卡</button>
        </div>
      </div>`;
      return;
    }
    if (!fcFiltered.length) {
      host.innerHTML = `<div class="card" style="text-align:center;padding:42px 20px">
        <div style="font-size:2rem">🏆</div>
        <strong>这一组闪卡你已经全部背完啦！</strong>
        <div style="margin-top:14px"><button class="btn primary" onclick="App.toggleFcTodo()">查看全部闪卡</button></div>
      </div>`;
      return;
    }
    drawFcCard();
  }

  function drawFcCard() {
    const item = fcFiltered[fcIdx];
    const known = !!progress.fcKnown[item._i];
    const host = document.getElementById("fcHost");
    host.innerHTML = `<div class="card flashcard" onclick="App.flipFc()">
      <span class="tag primary fc-cat">${esc(item.cat)} · ${fcIdx + 1}/${fcFiltered.length}</span>
      <span class="fc-hint">${fcFlipped ? "👆 点击翻回正面" : "👆 点击卡片 / 按空格翻面"}</span>
      ${fcFlipped
        ? `<div style="font-size:0.9rem;color:var(--muted);margin-bottom:10px;font-weight:600">${esc(item.front)}</div>
           <div class="fc-back">${esc(item.back)}</div>`
        : `<div class="fc-front">${esc(item.front)}</div>`
      }
    </div>
    <div class="actions">
      <button class="btn" onclick="App.moveFc(-1)" ${fcIdx === 0 ? "disabled" : ""}>← 上一张</button>
      <div style="display:flex;gap:8px">
        <button class="btn" onclick="App.markFc(${item._i}, false)">🔁 还不熟</button>
        <button class="btn primary" onclick="App.markFc(${item._i}, true)">${known ? "✅ 已记住" : "✅ 记住了"}</button>
      </div>
      <button class="btn" onclick="App.moveFc(1)">下一张 →</button>
    </div>`;
    renderMobileDock();
  }

  function flipFc() { fcFlipped = !fcFlipped; drawFcCard(); }
  function moveFc(d) {
    const n = fcIdx + d;
    if (n >= 0 && n < fcFiltered.length) { fcIdx = n; fcFlipped = false; drawFcCard(); }
  }
  async function markFc(realIdx, ok) {
    progress.fcMeta = progress.fcMeta || {};
    if (ok) {
      progress.fcKnown[realIdx] = true;
      progress.fcMeta[realIdx] = { on: true, ts: Date.now() };
    } else {
      delete progress.fcKnown[realIdx];
      progress.fcMeta[realIdx] = { on: false, ts: Date.now() };
    }
    await saveProg();
    if (fcOnlyTodo && ok) { renderFlashcard(false); }
    else if (fcIdx < fcFiltered.length - 1) { fcIdx++; fcFlipped = false; drawFcCard(); }
    else { drawFcCard(); }
    document.getElementById("fcProgress").textContent =
      `已掌握 ${Object.keys(progress.fcKnown).length} / ${(currentBank.flashcards || []).length} 张`;
  }

  async function addManualFlashcard() {
    const front = prompt("请输入闪卡正面（提问 / 术语 / 易混对比）：");
    if (!front || !front.trim()) return;
    const back = prompt("请输入闪卡背面（核心答案 / 记忆口诀）：");
    if (!back || !back.trim()) return;
    const cat = prompt("请输入所属模块名（如：高频口诀）：", "自定义速记") || "自定义速记";
    currentBank.flashcards = currentBank.flashcards || [];
    currentBank.flashcards.push({ cat: cat.trim(), front: front.trim(), back: back.trim() });
    await Store.saveBank(currentBank);
    initFilters();
    updateBankToolbar();
    renderFlashcard(true);
    toast("✅ 已添加 1 张新闪卡！");
  }

  // ========= N天冲刺路线 =========
  function renderPlan() {
    const plan = currentBank.plan || [];
    const qs = currentBank.questions || [];
    const sel = document.getElementById("planDaysSel");
    const targetDays = String(currentBank.targetDays || plan.length || 7);
    if ([...sel.options].some((o) => o.value === targetDays)) sel.value = targetDays;

    const host = document.getElementById("planHost");
    host.innerHTML = plan.map((p) => {
      const dayQs = qs.filter((q) => q.day === p.day);
      const done = dayQs.filter((q) => progress.answers[q.id]).length;
      const ok = dayQs.filter((q) => progress.answers[q.id]?.correct).length;
      const pct = dayQs.length ? Math.round((done / dayQs.length) * 100) : 0;
      const btnHtml = dayQs.length
        ? `<button class="btn primary sm" onclick="App.openDay(${p.day})">开刷今日 ${dayQs.length} 题 →</button>`
        : `<button class="btn primary sm" onclick="App.jumpWrongQuiz()">清错题 / 随机模考 →</button>`;

      return `<div class="day-card">
        <div class="day-top">
          <div>
            <div class="day-title">Day ${p.day} · ${esc(p.title)}</div>
            <div style="font-size:0.84rem;color:var(--muted)">${esc(p.focus)}</div>
          </div>
          ${btnHtml}
        </div>
        ${dayQs.length ? `<div style="display:flex;align-items:center;gap:10px;font-size:0.82rem;color:var(--muted)">
          <div class="progress-line" style="flex:1;margin:0"><div class="progress-fill" style="width:${pct}%"></div></div>
          <span>已刷 ${done}/${dayQs.length}（对 ${ok}）</span>
        </div>` : ""}
        <ul class="day-tips">${(p.tips || []).map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
      </div>`;
    }).join("");
  }

  async function rebuildBasicPlanDays(daysStr) {
    const days = parseInt(daysStr, 10) || 7;
    currentBank.targetDays = days;
    // 重新按天均分
    currentBank.questions.forEach((q) => { q.day = 1; });
    currentBank.questions = Parser.postProcessQuestions(currentBank.questions, days);
    currentBank.plan = Parser.generateBasicPlan(currentBank.questions, days);
    await Store.saveBank(currentBank);
    initFilters();
    updateBankToolbar();
    renderPlan();
    toast(`📅 已切换为 ${days} 天冲刺路线！`);
  }

  function openDay(d) {
    resetFilters();
    enterPureQuiz({ day: d });
  }

  // ========= 错题统计雷达 =========
  function renderWrong() {
    const qs = currentBank.questions || [];
    const fcs = currentBank.flashcards || [];
    const done = Object.keys(progress.answers || {}).length;
    const ok = Object.values(progress.answers || {}).filter((x) => x.correct).length;
    const wrongCnt = Object.keys(progress.wrongSet || {}).length;
    const acc = done ? Math.round((ok / done) * 100) : 0;

    document.getElementById("statsGrid").innerHTML = `
      <div class="stat-box"><div class="stat-num">${done} / ${qs.length}</div><div class="stat-lbl">已刷题目</div></div>
      <div class="stat-box"><div class="stat-num">${acc}%</div><div class="stat-lbl">当前正确率</div></div>
      <div class="stat-box"><div class="stat-num" style="color:var(--err)">${wrongCnt}</div><div class="stat-lbl">待消灭错题</div></div>
      <div class="stat-box"><div class="stat-num">${Object.keys(progress.fcKnown || {}).length} / ${fcs.length}</div><div class="stat-lbl">闪卡已掌握</div></div>
    `;

    // v4.18 错因归因统计卡（点击即按错因精准重刷）
    const wrCard = document.getElementById("wrongReasonCard");
    const wrPills = document.getElementById("wrongReasonPills");
    if (wrCard && wrPills) {
      const validWrongIds = Object.keys(progress.wrongSet || {}).filter((qid) => qs.some((q) => q.id === qid));
      if (validWrongIds.length > 0) {
        const tagCount = {};
        let untagged = 0;
        validWrongIds.forEach((qid) => {
          const tgs = getQuestionWrongTags(qid);
          if (!tgs.length) untagged++;
          else tgs.forEach((t) => { tagCount[t] = (tagCount[t] || 0) + 1; });
        });
        const sortedTags = Object.entries(tagCount).sort((a, b) => {
          if (a[0] === "蒙对") return -1;
          if (b[0] === "蒙对") return 1;
          return b[1] - a[1];
        });
        const chipsHtml = [
          `<button type="button" class="wr-filter-chip" onclick="App.jumpWrongByTag('')">全部错题 <span class="wr-filter-cnt">${validWrongIds.length}</span></button>`,
          ...sortedTags.map(([tg, cnt]) => {
            const isG = tg === "蒙对";
            return `<button type="button" class="wr-filter-chip ${isG ? "is-guess" : ""}" onclick="App.jumpWrongByTag('${esc(tg).replace(/'/g, "\\'")}')">${isG ? "🎲 " : ""}${esc(tg)} <span class="wr-filter-cnt">${cnt}</span></button>`;
          }),
          ...(untagged > 0 ? [`<button type="button" class="wr-filter-chip" onclick="App.jumpWrongByTag('__untagged__')">未标错因 <span class="wr-filter-cnt">${untagged}</span></button>`] : [])
        ].join("");
        wrPills.innerHTML = chipsHtml;
        wrCard.style.display = "";
      } else {
        wrCard.style.display = "none";
      }
    }

    const grpMode = getChapGroupMode(currentBank);
    const chaps = getOrderedGroups(currentBank, grpMode);
    document.getElementById("chapStats").innerHTML = chaps.map((c) => {
      const list = qs.filter((q) => getQuestionGroup(q, grpMode) === c);
      const o = list.filter((q) => progress.answers[q.id]?.correct).length;
      const p = list.length ? Math.round((o / list.length) * 100) : 0;
      return `<div class="chap-row">
        <span class="chap-name" title="${esc(c)}">${esc(c)}</span>
        <div class="chap-bar"><div style="width:${p}%"></div></div>
        <span class="chap-stat">对 ${o} / ${list.length}</span>
      </div>`;
    }).join("");

    const warns = qs.filter((q) => q.warn);
    const warnCard = document.getElementById("warnCard");
    if (warns.length) {
      warnCard.style.display = "";
      document.getElementById("warnList").innerHTML = warns.map((q) => `
        <div style="padding:10px 12px;border-radius:10px;background:var(--warn-bg);margin-bottom:8px">
          <strong>Q${q.num}</strong>（标答 ${esc(q.ans)}）：${esc(q.stem.slice(0, 50))}...
          <div style="color:var(--warn);margin-top:4px">${esc(q.warn)}</div>
        </div>
      `).join("");
    } else {
      warnCard.style.display = "none";
    }
  }

  function jumpWrongQuiz() {
    enterPureQuiz({ state: "wrong" });
  }

  function jumpWrongByTag(tag) {
    enterPureQuiz({ state: "wrong", wrongTag: tag || "" });
  }

  async function resetProgress() {
    if (!confirm("确定清空本题库的刷题和错题记录重新开始吗？")) return;
    const now = Date.now();
    progress = {
      bankId: currentBank.id,
      answers: {},
      wrongSet: {},
      wrongTags: {},
      wrongTagsMeta: {},
      notes: progress && progress.notes ? progress.notes : {},
      stars: {},
      starsMeta: {},
      fcKnown: {},
      fcMeta: {},
      deletedAnswersTs: {},
      streak: 0,
      resetAt: now,
      updatedAt: now
    };
    await saveProg();
    updateBankToolbar();
    renderWrong();
    toast("已清空本题库刷题记录");
  }

  function switchHubTab(name) {
    if (name === "cards") {
      switchMainTab("cards");
      return;
    }
    activeTabName = name;
    const map = { chapters: "Chapters", plan: "Plan", cards: "Cards", wrong: "Wrong" };
    Object.entries(map).forEach(([k, suf]) => {
      const v = document.getElementById("hubView" + suf);
      const t = document.getElementById("tab" + suf);
      if (v) v.style.display = (k === name ? "" : "none");
      if (t) t.classList.toggle("active", k === name);
    });
    if (name === "chapters") renderHubChapters();
    if (name === "plan") renderPlan();
    if (name === "wrong") renderWrong();
  }

  function switchTab(name) {
    if (name === "quiz") {
      enterPureQuiz();
    } else {
      exitPureQuiz();
      switchHubTab(name);
    }
  }

  // ========= 移动端单手底栏渲染 =========
  function renderMobileDock() {
    const dock = document.getElementById("mobileDock");
    if (!dock) return;
    if (!currentBank || (activeTabName !== "quiz" && activeTabName !== "cards")) {
      dock.style.display = "none";
      dock.innerHTML = "";
      return;
    }

    if (activeTabName === "quiz") {
      if (!filtered.length) {
        dock.style.display = "none";
        return;
      }
      const q = filtered[curIdx];
      const starred = !!progress.stars[q.id];
      const isLast = curIdx >= filtered.length - 1;
      dock.style.display = "";
      dock.innerHTML = `
        <button class="dock-btn" onclick="App.move(-1)" ${curIdx === 0 ? "disabled" : ""}>← 上题</button>
        <button class="dock-btn compact ${starred ? "star-on" : ""}" onclick="App.toggleStar('${q.id}')" title="收藏/标难">${starred ? "⭐" : "☆"}</button>
        <button class="dock-btn compact" onclick="App.toggleJump()" title="展开题卡">#卡</button>
        <button class="dock-btn compact" onclick="App.copyAskAI('${q.id}')" title="复制问AI">📋</button>
        <button class="dock-btn primary" onclick="App.move(1)" ${isLast ? "disabled" : ""}>${isLast ? "已到底" : "下一题 →"}</button>
      `;
    } else if (activeTabName === "cards") {
      if (!fcFiltered.length) {
        dock.style.display = "none";
        return;
      }
      const item = fcFiltered[fcIdx];
      const known = !!progress.fcKnown[item._i];
      dock.style.display = "";
      dock.innerHTML = `
        <button class="dock-btn compact" onclick="App.moveFc(-1)" ${fcIdx === 0 ? "disabled" : ""}>←</button>
        <button class="dock-btn" onclick="App.markFc(${item._i}, false)">🔁 不熟</button>
        <button class="dock-btn primary" onclick="App.markFc(${item._i}, true)">${known ? "✅ 已记" : "✅ 记住"}</button>
        <button class="dock-btn compact" onclick="App.moveFc(1)" ${fcIdx >= fcFiltered.length - 1 ? "disabled" : ""}>→</button>
      `;
    }
  }

  // ========= 手势左右滑切题 & 滑闪卡 =========
  function attachSwipeHandler(stageId, pillId, onSwipeLeft, onSwipeRight, getLabels) {
    const stage = document.getElementById(stageId);
    const pill = document.getElementById(pillId);
    if (!stage) return;

    let startX = 0;
    let startY = 0;
    let dx = 0;
    let tracking = false;
    let lockedHorizontal = false;

    stage.addEventListener("touchstart", (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      const tag = (e.target && e.target.tagName) || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (e.target && e.target.closest && e.target.closest(".wrong-reason-bar, .wr-pills, .my-note-imgs")) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      dx = 0;
      tracking = true;
      lockedHorizontal = false;
    }, { passive: true });

    stage.addEventListener("touchmove", (e) => {
      if (!tracking || !e.touches || e.touches.length !== 1) return;
      const curX = e.touches[0].clientX;
      const curY = e.touches[0].clientY;
      const diffX = curX - startX;
      const diffY = curY - startY;

      if (!lockedHorizontal) {
        if (Math.abs(diffY) > 14 && Math.abs(diffY) > Math.abs(diffX)) {
          tracking = false;
          return;
        }
        if (Math.abs(diffX) > 14 && Math.abs(diffX) > Math.abs(diffY) * 1.35) {
          lockedHorizontal = true;
          stage.classList.add("dragging");
        }
      }

      if (lockedHorizontal) {
        dx = diffX;
        const card = stage.querySelector(".pure-q-wrap, .card");
        if (card) {
          const damped = Math.max(-72, Math.min(72, dx * 0.42));
          card.style.transform = `translateX(${damped}px)`;
        }
        if (pill && Math.abs(dx) > 36) {
          const labels = getLabels ? getLabels() : { left: "下一题 →", right: "← 上一题" };
          pill.textContent = dx < 0 ? labels.left : labels.right;
          pill.classList.add("show");
        } else if (pill) {
          pill.classList.remove("show");
        }
      }
    }, { passive: true });

    function finishSwipe() {
      if (!tracking) return;
      tracking = false;
      stage.classList.remove("dragging");
      const card = stage.querySelector(".pure-q-wrap, .card");
      if (card) card.style.transform = "";
      if (pill) pill.classList.remove("show");

      if (lockedHorizontal && Math.abs(dx) >= 62) {
        if (dx < 0) onSwipeLeft();
        else onSwipeRight();
      }
      lockedHorizontal = false;
      dx = 0;
    }

    stage.addEventListener("touchend", finishSwipe, { passive: true });
    stage.addEventListener("touchcancel", finishSwipe, { passive: true });
  }

  // ========= PWA 离线安装与桌面引导 =========
  function isOfflineApkHost() {
    return location.hostname === "appassets.androidplatform.net";
  }

  function isStandalonePWA() {
    return (
      isOfflineApkHost() ||
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function initPWA() {
    // 1. 注册 Service Worker（本地离线 APK 已零延迟读取本地包，无需 SW；file:// 也跳过）
    if ("serviceWorker" in navigator && /^https?:$/i.test(location.protocol) && !isOfflineApkHost()) {
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register("sw.js").then((reg) => {
        reg.addEventListener("updatefound", () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener("statechange", () => {
            if (nw.state === "installed" && hadController) {
              toast("✨ 暖灯已在后台同步最新版，下次打开自动生效", 2800);
            }
          });
        });
      }).catch((err) => {
        console.warn("SW register skipped:", err);
      });
    }

    const ua = navigator.userAgent || "";
    const isIOS = /iPhone|iPad|iPod/i.test(ua);
    const isWeChat = /MicroMessenger/i.test(ua);
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || window.innerWidth <= 820;
    const dismissed = localStorage.getItem(PWA_DISMISS_KEY) === "1";

    const updateInstallVisibility = () => {
      const banner = document.getElementById("pwaBanner");
      const topBtn = document.getElementById("btnInstallTop");
      const sub = document.getElementById("pwaBannerSub");
      if (isStandalonePWA()) {
        if (banner) banner.style.display = "none";
        if (topBtn) topBtn.style.display = "none";
        return;
      }
      const canShow = !!deferredInstallPrompt || isMobile;
      if (topBtn) topBtn.style.display = canShow ? "" : "none";
      if (!dismissed && canShow && banner) {
        banner.style.display = "";
        if (isWeChat && sub) {
          sub.textContent =
            "检测到正在微信内打开：建议点右上角「… → 在默认浏览器打开」后添加到桌面，体验如原生 App！";
        } else if (isIOS && sub) {
          sub.textContent =
            "iPhone / iPad 支持通过 Safari「添加到主屏幕」，全屏无地址栏且支持离线刷题。";
        }
      }
    };

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateInstallVisibility();
    });

    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      const banner = document.getElementById("pwaBanner");
      const topBtn = document.getElementById("btnInstallTop");
      if (banner) banner.style.display = "none";
      if (topBtn) topBtn.style.display = "none";
      toast("🎉 已添加到桌面，以后点图标即可全屏离线开刷！");
    });

    updateInstallVisibility();
  }

  async function runDeferredPwaInstall() {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    if (choice && choice.outcome === "accepted") {
      toast("🎉 正在添加到桌面...");
      closeModal("modalInstall");
    }
    deferredInstallPrompt = null;
  }

  async function triggerPWAInstall() {
    const ua = navigator.userAgent || "";
    const isIOS = /iPhone|iPad|iPod/i.test(ua);
    const isWeChat = /MicroMessenger/i.test(ua);
    const body = document.getElementById("installGuideBody");
    const pwaBtnHtml = deferredInstallPrompt
      ? `<button class="btn sm" onclick="App.runDeferredPwaInstall()">📲 网页版添加到桌面</button>`
      : "";

    const apkDownloadCard = !isIOS ? `<div class="install-step" style="background:var(--primary-soft);border-color:var(--primary)">
      <div class="install-step-title" style="color:var(--primary)">📱 安卓 / 鸿蒙离线 App（6.4MB · 断网秒开）</div>
      原生支持导入 Word / PDF / Excel / 学习通文档，内置自动热更新，覆盖升级不丢题库！
      <div style="margin-top:9px;display:flex;gap:8px;flex-wrap:wrap">
        <a class="btn sm primary" href="${DEFAULT_APK_URL}" style="text-decoration:none">⬇️ 立即下载 暖灯安卓版</a>
        ${pwaBtnHtml}
      </div>
    </div>` : "";

    const quickCopyCard = `${apkDownloadCard}<div class="install-step">
      <div class="install-step-title">🔗 分享给同学 / 电脑端使用</div>
      苹果 iPhone / iPad / 电脑无需下载，浏览器直接打开 <strong>https://nuandeng.top</strong> 即可同步刷题。
      <div style="margin-top:8px"><button class="btn sm" onclick="App.copySiteUrl()">📋 复制官网网址</button></div>
    </div>`;

    if (isWeChat) {
      body.innerHTML = `<div class="install-steps">
        ${apkDownloadCard}
        <div class="install-step"><div class="install-step-title">⚠️ 微信内下载提示</div>微信内置浏览器不支持直接下载 .apk 安装包：点右上角 <strong>「···」</strong> → 选择 <strong>「在浏览器中打开」</strong>，再点上方按钮即可 1 秒下载安装！</div>
        <div class="install-step"><div class="install-step-title">🍎 苹果手机放桌面</div>用 Safari 打开 <strong>https://nuandeng.top</strong> → 点底部「分享 ⬆️」→「添加到主屏幕」即可全屏使用。</div>
      </div>`;
    } else if (isIOS) {
      body.innerHTML = `<div class="install-steps">
        <div class="install-step" style="background:var(--primary-soft);border-color:var(--primary)">
          <div class="install-step-title" style="color:var(--primary)">🍎 iPhone / iPad 放桌面（秒变全屏 App）</div>
          <div>1. 用系统 <strong>Safari 浏览器</strong> 打开 <strong>https://nuandeng.top</strong></div>
          <div style="margin-top:4px">2. 点底部中间的 <strong>「分享」图标 ⬆️</strong> → 往下滑点 <strong>「添加到主屏幕」</strong></div>
        </div>
        ${quickCopyCard}
      </div>`;
    } else {
      body.innerHTML = `<div class="install-steps">
        ${quickCopyCard}
        <div class="install-step"><div class="install-step-title">💡 网页版也可以固定到桌面</div>手机浏览器点菜单 → <strong>「添加到主屏幕 / 安装应用」</strong>；电脑 Edge / Chrome 点地址栏右侧安装图标即可独立窗口运行。</div>
      </div>`;
    }
    openModal("modalInstall");
  }

  function copySiteUrl() {
    const shareUrl = isOfflineApkHost()
      ? "https://nuandeng.top/"
      : (window.location.origin + window.location.pathname);
    copyText(shareUrl, "✅ 已复制官网网址 https://nuandeng.top/ ！发给苹果/电脑同学直接用");
  }

  function openImgLightbox(src) {
    const lb = document.getElementById("imgLightbox");
    const img = document.getElementById("imgLightboxSrc");
    if (!lb || !img) return;
    img.src = src;
    lb.classList.add("open");
  }

  function closeImgLightbox() {
    const lb = document.getElementById("imgLightbox");
    if (lb) lb.classList.remove("open");
  }

  async function restoreOfficialBanks() {
    toast("⏳ 正在同步官方题库...");
    const res = await Store.syncOfficialBanks(true);
    await renderHome();
    if (res.total > 0) {
      toast(`✅ 已同步全部 ${res.total} 套官方内置题库（不清空你的刷题进度）！`, 2800);
    } else {
      toast("⚠️ 未检测到官方题库清单（离线本地双击打开请使用「+ 导入题库」）", 3000);
    }
  }

  function dismissPWABanner() {
    try { localStorage.setItem(PWA_DISMISS_KEY, "1"); } catch (e) {}
    const b = document.getElementById("pwaBanner");
    if (b) b.style.display = "none";
  }

  // ========= v2.1 可视化修题编辑器 & 题目管理器 =========
  function openEditQuestion(qId) {
    if (!currentBank) return;
    editingQId = qId || null;
    const q = qId ? currentBank.questions.find((x) => x.id === qId) : null;

    document.getElementById("editQModalTitle").textContent = q
      ? `✏️ 编辑第 ${q.num} 题（${q.typeLabel || Parser.TYPE_LABELS[q.type] || "题目"}）`
      : "➕ 手动新增一道题目";
    document.getElementById("btnDeleteQ").style.display = q ? "" : "none";
    document.getElementById("btnSaveAndNextQ").style.display = q ? "" : "none";

    // 填充章节自动联想列表
    const chaps = [...new Set((currentBank.questions || []).map((x) => x.chapter).filter(Boolean))];
    document.getElementById("eqChapterList").innerHTML = chaps.map((c) => `<option value="${esc(c)}"></option>`).join("");

    document.getElementById("eqType").value = q ? (q.type || "single") : "single";
    document.getElementById("eqChapter").value = q ? (q.chapter || "综合章节") : (chaps[0] || "综合章节");
    document.getElementById("eqDay").value = q ? (q.day || 1) : 1;
    document.getElementById("eqShared").value = q ? (q.shared || "") : "";
    document.getElementById("eqStem").value = q ? (q.stem || "") : "";
    document.getElementById("eqCue").value = q ? (q.cue || "") : "";
    document.getElementById("eqTip").value = q ? (q.tip || "") : "";
    document.getElementById("eqOrigExp").value = q ? (q.origExp || "") : "";
    document.getElementById("eqWarn").value = q ? (q.warn || "") : "";

    if (q && Array.isArray(q.opts) && q.opts.length && !["judge", "blank", "short"].includes(q.type)) {
      eqOptDrafts = q.opts.map((o) => String(o).replace(/^[A-Z][\.．、\)\）]\s*/i, "").trim());
    } else if (!q) {
      eqOptDrafts = ["", "", "", ""];
    } else {
      eqOptDrafts = ["", "", "", ""];
    }
    eqAnsDraft = q ? String(q.ans || "") : "";

    renderEditTypeFields();
    openModal("modalEditQ");
  }

  function onEditTypeChange() {
    const type = document.getElementById("eqType").value;
    if (["single", "multi", "case", "b1"].includes(type)) {
      if (eqOptDrafts.length < 2) eqOptDrafts = ["", "", "", ""];
      eqAnsDraft = Parser.normalizeChoiceAns(eqAnsDraft);
      if (type !== "multi" && eqAnsDraft.length > 1) eqAnsDraft = eqAnsDraft[0];
    } else if (type === "judge") {
      eqAnsDraft = Parser.normalizeJudgeAns(eqAnsDraft) || "A";
    }
    renderEditTypeFields();
  }

  function renderEditTypeFields() {
    const type = document.getElementById("eqType").value;
    const isChoice = ["single", "multi", "case", "b1"].includes(type);
    const isJudge = type === "judge";
    const isShared = type === "case" || type === "b1" || !!document.getElementById("eqShared").value.trim();

    document.getElementById("eqSharedWrap").style.display = isShared ? "" : "none";
    document.getElementById("eqOptsWrap").style.display = isChoice ? "" : "none";

    const picker = document.getElementById("eqAnsPicker");
    const ansText = document.getElementById("eqAnsText");
    const ansLabel = document.getElementById("eqAnsLabel");

    if (isChoice) {
      renderEditOptionsList();
      picker.style.display = "flex";
      ansText.style.display = "none";
      ansLabel.textContent = type === "multi"
        ? "标准答案（多选：点击勾选所有正确项）"
        : "标准答案（单选：点击选中正确项）";
      const ansSet = new Set(String(eqAnsDraft || "").toUpperCase().match(/[A-F]/g) || []);
      picker.innerHTML = eqOptDrafts.map((_, i) => {
        const L = String.fromCharCode(65 + i);
        return `<button type="button" class="eq-ans-btn ${ansSet.has(L) ? "on" : ""}" onclick="App.toggleEditAns('${L}')">${L}</button>`;
      }).join("");
    } else if (isJudge) {
      picker.style.display = "flex";
      ansText.style.display = "none";
      ansLabel.textContent = "标准答案（判断题）";
      const cur = Parser.normalizeJudgeAns(eqAnsDraft);
      picker.innerHTML = `
        <button type="button" class="eq-ans-btn ${cur === "A" ? "on" : ""}" onclick="App.toggleEditAns('A')">✓ 正确（A）</button>
        <button type="button" class="eq-ans-btn ${cur === "B" ? "on" : ""}" onclick="App.toggleEditAns('B')">✗ 错误（B）</button>
      `;
    } else {
      picker.style.display = "none";
      ansText.style.display = "";
      ansLabel.textContent = type === "blank"
        ? "标准答案（填空题：多个空请用中文分号 ； 隔开）"
        : "参考答案 / 采分要点（简答 / 名词解释）";
      ansText.rows = type === "blank" ? 2 : 4;
      ansText.value = eqAnsDraft;
    }
  }

  function renderEditOptionsList() {
    const host = document.getElementById("eqOptsList");
    host.innerHTML = eqOptDrafts.map((txt, i) => {
      const L = String.fromCharCode(65 + i);
      return `<div class="eq-opt-row">
        <span class="eq-opt-letter">${L}</span>
        <input type="text" class="text-input" style="padding:7px 10px;font-size:0.88rem" value="${esc(txt)}" placeholder="输入选项 ${L} 内容..." oninput="App.updateEditOption(${i}, this.value)" />
        ${eqOptDrafts.length > 2 ? `<button type="button" class="mini-btn danger" onclick="App.removeEditOption(${i})" title="删除选项">✕</button>` : ""}
      </div>`;
    }).join("");
  }

  function updateEditOption(idx, val) {
    eqOptDrafts[idx] = val;
  }

  function addEditOption() {
    if (eqOptDrafts.length >= 6) { toast("最多支持 6 个选项（A–F）"); return; }
    eqOptDrafts.push("");
    renderEditTypeFields();
  }

  function removeEditOption(idx) {
    if (eqOptDrafts.length <= 2) return;
    eqOptDrafts.splice(idx, 1);
    // 清理越界的选中答案字母
    const maxCode = 65 + eqOptDrafts.length - 1;
    eqAnsDraft = String(eqAnsDraft || "")
      .toUpperCase()
      .split("")
      .filter((ch) => ch.charCodeAt(0) >= 65 && ch.charCodeAt(0) <= maxCode)
      .join("");
    renderEditTypeFields();
  }

  function toggleEditAns(L) {
    const type = document.getElementById("eqType").value;
    if (type === "multi") {
      const set = new Set(String(eqAnsDraft || "").toUpperCase().match(/[A-F]/g) || []);
      if (set.has(L)) set.delete(L);
      else set.add(L);
      eqAnsDraft = [...set].sort().join("");
    } else {
      eqAnsDraft = L;
    }
    renderEditTypeFields();
  }

  async function saveEditQuestion(goNext) {
    if (!currentBank) return;
    const type = document.getElementById("eqType").value;
    const stem = document.getElementById("eqStem").value.trim();
    if (!stem) { toast("请填写题干内容"); return; }

    const isChoice = ["single", "multi", "case", "b1"].includes(type);
    const isJudge = type === "judge";
    let finalOpts = [];
    let finalAns = "";

    if (isChoice) {
      const cleanOpts = eqOptDrafts.map((s) => s.trim()).filter(Boolean);
      if (cleanOpts.length < 2) { toast("选择题至少需要填写 2 个非空选项"); return; }
      finalOpts = cleanOpts.map((t, i) => `${String.fromCharCode(65 + i)}. ${t}`);
      finalAns = Parser.normalizeChoiceAns(eqAnsDraft);
    } else if (isJudge) {
      finalOpts = ["A. 正确（√）", "B. 错误（×）"];
      finalAns = Parser.normalizeJudgeAns(eqAnsDraft) || "";
    } else {
      finalOpts = [];
      finalAns = document.getElementById("eqAnsText").value.trim();
    }

    const chapter = document.getElementById("eqChapter").value.trim() || "综合章节";
    const day = Math.max(1, Math.min(14, parseInt(document.getElementById("eqDay").value, 10) || 1));
    const shared = document.getElementById("eqShared").value.trim();
    const cue = document.getElementById("eqCue").value.trim();
    const tip = document.getElementById("eqTip").value.trim();
    const origExp = document.getElementById("eqOrigExp").value.trim();
    const warn = document.getElementById("eqWarn").value.trim();
    const typeLabel = Parser.TYPE_LABELS[type] || "单选题";

    let savedId = editingQId;
    let nextQId = null;

    if (editingQId) {
      const idx = currentBank.questions.findIndex((x) => x.id === editingQId);
      if (idx >= 0) {
        const target = currentBank.questions[idx];
        const ansChanged = target.ans !== finalAns || target.type !== type;
        Object.assign(target, {
          type, typeLabel, chapter, day, shared, stem,
          opts: finalOpts, ans: finalAns, cue, tip, origExp, warn
        });
        // 如果修改了标答或题型，清除旧作答记录避免状态矛盾
        if (ansChanged && progress && progress.answers[target.id]) {
          delete progress.answers[target.id];
          delete progress.wrongSet[target.id];
          await saveProg();
        }
        if (idx + 1 < currentBank.questions.length) {
          nextQId = currentBank.questions[idx + 1].id;
        }
      }
    } else {
      const newNum = (currentBank.questions || []).length + 1;
      savedId = Store.genId("q");
      currentBank.questions.push({
        id: savedId,
        num: newNum,
        set: "手动新增",
        type, typeLabel, day, chapter, shared, b1: "",
        stem, opts: finalOpts, ans: finalAns,
        origExp, cue, tip, warn, dup: false, isSupp: false
      });
    }

    if (cue || tip) currentBank.aiEnhanced = true;
    await Store.saveBank(currentBank);
    initFilters();
    updateBankToolbar();

    // 保持当前筛选并停留在刚编辑的题上
    const keepId = savedId;
    applyFilter();
    const foundIdx = filtered.findIndex((x) => x.id === keepId);
    if (foundIdx >= 0) {
      curIdx = foundIdx;
      renderQuiz();
    }
    if (document.getElementById("modalManageQs").classList.contains("open")) {
      renderManageQsList();
    }

    if (goNext && nextQId) {
      toast("✅ 已保存，自动切到下一题！");
      openEditQuestion(nextQId);
    } else {
      closeModal("modalEditQ");
      toast(editingQId ? "✅ 题目修改已保存！" : "✅ 已成功新增 1 道题目！");
    }
  }

  async function deleteEditingQuestion() {
    if (!currentBank || !editingQId) return;
    await deleteQuestionById(editingQId);
    closeModal("modalEditQ");
  }

  async function deleteQuestionById(qId) {
    if (!currentBank) return;
    const idx = currentBank.questions.findIndex((x) => x.id === qId);
    if (idx < 0) return;
    const q = currentBank.questions[idx];
    if (!confirm(`确定删除第 ${q.num} 题「${q.stem.slice(0, 32)}...」吗？`)) return;

    currentBank.questions.splice(idx, 1);
    currentBank.questions.forEach((item, i) => { item.num = i + 1; });
    if (progress) {
      delete progress.answers[qId];
      delete progress.wrongSet[qId];
      delete progress.stars[qId];
      await saveProg();
    }
    await Store.saveBank(currentBank);
    initFilters();
    updateBankToolbar();
    applyFilter();
    if (document.getElementById("modalManageQs").classList.contains("open")) {
      renderManageQsList();
    }
    toast("🗑 已删除该题并自动重排题号");
  }

  function openManageQsModal() {
    if (!currentBank) return;
    mqFilter = "all";
    document.getElementById("mqSearch").value = "";
    setMqFilter("all");
    openModal("modalManageQs");
  }

  function setMqFilter(f) {
    mqFilter = f;
    document.querySelectorAll("#mqPills .pill-toggle").forEach((btn) => {
      btn.classList.toggle("on", btn.getAttribute("data-mqf") === f);
    });
    renderManageQsList();
  }

  function renderManageQsList() {
    if (!currentBank) return;
    const qs = currentBank.questions || [];
    const kw = (document.getElementById("mqSearch").value || "").trim().toLowerCase();
    const dupCnt = qs.filter((q) => q.dup).length;
    const btnDup = document.getElementById("btnPurgeDups");
    if (btnDup) {
      btnDup.style.display = dupCnt > 0 ? "" : "none";
      btnDup.textContent = `🧹 清理 ${dupCnt} 道重复题`;
    }

    const list = qs.filter((q) => {
      if (mqFilter === "noans" && q.ans) return false;
      if (mqFilter === "nocue" && (q.cue || q.tip)) return false;
      if (mqFilter === "warn" && !q.warn) return false;
      if (mqFilter === "dup" && !q.dup) return false;
      if (kw) {
        const hay = `q${q.num} ${q.num} ${q.stem} ${q.chapter} ${q.ans} ${q.cue} ${q.tip}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    document.getElementById("mqCountInfo").textContent =
      `共匹配 ${list.length} / ${qs.length} 题（点「✏️ 修题」可直接修改题干/选项/标答/题眼，支持保存并连续修下一题）`;

    const host = document.getElementById("mqList");
    if (!list.length) {
      host.innerHTML = `<div class="preview-box" style="text-align:center;color:var(--muted)">当前条件下没有题目</div>`;
      return;
    }

    const renderSlice = list.slice(0, 150);
    host.innerHTML = renderSlice.map((q) => `
      <div class="mq-row">
        <div class="mq-row-main">
          <div class="mq-row-head">
            <span class="tag primary">Q${q.num}</span>
            <span class="tag">${esc(q.typeLabel || Parser.TYPE_LABELS[q.type] || "题目")}</span>
            <span class="tag">${esc(q.chapter)}</span>
            ${q.ans ? `<span class="tag" style="color:var(--ok)">答：${esc(String(q.ans).slice(0, 16))}</span>` : `<span class="tag warn">❗ 缺答案</span>`}
            ${q.dup ? `<span class="tag warn">重复题</span>` : ""}
            ${q.warn ? `<span class="tag warn">⚠️ 争议</span>` : ""}
          </div>
          <div class="mq-row-stem" title="${esc(q.stem)}">${esc(q.stem)}</div>
        </div>
        <div class="mq-row-btns">
          <button class="mini-btn" onclick="App.jumpToQuestionById('${q.id}')">跳转</button>
          <button class="mini-btn" onclick="App.openEditQuestion('${q.id}')">✏️ 修题</button>
          <button class="mini-btn danger" onclick="App.deleteQuestionById('${q.id}')">🗑</button>
        </div>
      </div>
    `).join("") + (list.length > 150 ? `<div style="text-align:center;font-size:0.8rem;color:var(--muted);padding:6px">仅展示前 150 题，请输入关键词精准检索</div>` : "");
  }

  function jumpToQuestionById(qId) {
    resetFilters();
    closeModal("modalManageQs");
    enterPureQuiz({ keepIdx: true });
    const idx = filtered.findIndex((x) => x.id === qId);
    if (idx >= 0) {
      curIdx = idx;
      renderQuiz();
    }
  }

  async function purgeDuplicateQuestions() {
    if (!currentBank) return;
    const dupCnt = currentBank.questions.filter((q) => q.dup).length;
    if (!dupCnt) { toast("当前题库没有重复题"); return; }
    if (!confirm(`确定一键彻底删除检出的 ${dupCnt} 道重复题吗？`)) return;
    currentBank.questions = currentBank.questions.filter((q) => !q.dup);
    currentBank.questions.forEach((q, i) => { q.num = i + 1; });
    await Store.saveBank(currentBank);
    initFilters();
    updateBankToolbar();
    applyFilter();
    renderManageQsList();
    toast(`🧹 已彻底清理 ${dupCnt} 道重复题！`);
  }

  function exportCurrentHTML() {
    if (!currentBank) return;
    Exporter.exportStandaloneHTML(currentBank);
    toast("🎉 已导出独立单文件 HTML，发微信群同学点开直接刷！");
  }

  function exportCurrentJSON() {
    if (!currentBank) return;
    Exporter.exportBankJSON(currentBank);
    toast("📦 已导出标准 JSON 题库包！");
  }

  // ========= 弹窗控制 =========
  function openModal(id) { document.getElementById(id).classList.add("open"); }
  function closeModal(id) { document.getElementById(id).classList.remove("open"); }

  // ========= 弹窗 1：万能导题 =========
  function openImportModal(isAppend) {
    importAppendMode = !!isAppend && !!currentBank;
    pendingParse = null;
    document.getElementById("importModalTitle").textContent = importAppendMode
      ? `➕ 向《${currentBank.name}》追加题目`
      : "📥 导入新题库";
    document.getElementById("importMetaForm").style.display = importAppendMode ? "none" : "";
    const appChapWrap = document.getElementById("appendChapterForm");
    const appChapInp = document.getElementById("impAppendChapter");
    if (appChapWrap) appChapWrap.style.display = importAppendMode ? "" : "none";
    if (appChapInp) appChapInp.value = "";
    document.getElementById("importPreviewArea").style.display = "none";
    document.getElementById("btnSaveImport").style.display = "none";
    document.getElementById("btnSaveAndAI").style.display = "none";
    document.getElementById("fileInput").value = "";
    document.getElementById("pasteArea").value = "";
    document.getElementById("impBankName").value = "";
    switchImportMode("file");
    openModal("modalImport");
  }

  function switchImportMode(mode) {
    document.getElementById("impTabFile").classList.toggle("active", mode === "file");
    document.getElementById("impTabPaste").classList.toggle("active", mode === "paste");
    document.getElementById("impModeFile").style.display = mode === "file" ? "" : "none";
    document.getElementById("impModePaste").style.display = mode === "paste" ? "" : "none";
  }

  async function handleFileSelect(file) {
    const inp = document.getElementById("fileInput");
    if (!file) return;
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const allowed = new Set(["doc", "docx", "xlsx", "xls", "csv", "pdf", "txt", "md", "json", "html", "htm"]);
    const area = document.getElementById("importPreviewArea");
    area.style.display = "";
    if (!allowed.has(ext)) {
      pendingParse = null;
      area.innerHTML = `<div class="warn-banner">⚠️ 暂不支持 .${esc(ext)} 格式，请选择 Word(.doc/.docx) / PDF / Excel / TXT / JSON / HTML 文件，或切到「粘贴文本」导入。<div style="margin-top:8px"><button class="btn sm" onclick="App.switchImportMode('paste')">📋 切到粘贴文本</button></div></div>`;
      document.getElementById("btnSaveImport").style.display = "none";
      document.getElementById("btnSaveAndAI").style.display = "none";
      if (inp) inp.value = "";
      return;
    }
    area.innerHTML = `<div class="preview-box">⏳ 正在解析 <strong>${esc(file.name)}</strong>，请稍候...</div>`;
    try {
      const targetDays = parseInt(document.getElementById("impTargetDays").value, 10) || 7;
      const res = await Parser.parseFile(file, { targetDays });
      pendingParse = res;
      if (!importAppendMode) {
        const defaultName = res.meta?.name || cleanImportedTitle(file.name);
        document.getElementById("impBankName").value = defaultName;
        if (res.meta?.icon) document.getElementById("impBankIcon").value = res.meta.icon;
      }
      renderImportPreview(file.name, res);
    } catch (e) {
      pendingParse = null;
      area.innerHTML = `<div class="warn-banner">❌ 解析失败：${esc(e.message)}<div style="margin-top:8px"><button class="btn sm" onclick="App.switchImportMode('paste')">📋 切到粘贴文本导入</button></div></div>`;
      document.getElementById("btnSaveImport").style.display = "none";
      document.getElementById("btnSaveAndAI").style.display = "none";
    } finally {
      if (inp) inp.value = "";
    }
  }

  function handlePasteParse() {
    const raw = document.getElementById("pasteArea").value.trim();
    if (!raw) { toast("请先粘贴题库内容"); return; }
    const targetDays = parseInt(document.getElementById("impTargetDays").value, 10) || 7;
    try {
      let res;
      if (/^[\s`]*[\[{]/.test(raw) || /```json/i.test(raw)) {
        res = Parser.parseJSONText(raw, { targetDays });
      } else {
        const p = Parser.parsePlainText(raw, { targetDays });
        res = {
          questions: p.questions,
          flashcards: [],
          plan: Parser.generateBasicPlan(p.questions, targetDays),
          rawText: p.rawText,
          meta: {},
          stats: Parser.summarizeQuestions(p.questions),
          isScannedPdf: false
        };
      }
      pendingParse = res;
      if (!importAppendMode && !document.getElementById("impBankName").value.trim()) {
        document.getElementById("impBankName").value = res.meta?.name || "粘贴导入的题库";
      }
      renderImportPreview("直接粘贴文本", res);
    } catch (e) {
      document.getElementById("importPreviewArea").style.display = "";
      document.getElementById("importPreviewArea").innerHTML = `<div class="warn-banner">❌ 解析失败：${esc(e.message)}</div>`;
    }
  }

  function fillSamplePaste() {
    document.getElementById("pasteArea").value = `第一章 细胞与组织
一、单选题
1. 细胞内被称为“动力工厂”的细胞器是（ B ）
A. 核糖体  B. 线粒体  C. 高尔基体  D. 溶酶体
解析：线粒体是有氧呼吸产生 ATP 的主要场所。

二、多选题
2. 下列属于真核细胞基本结构的有
A. 细胞膜
B. 细胞质
C. 细胞核
D. 芽孢
答案：ABC

三、判断题
3. 核糖体具有双层膜结构。（ × ）

四、填空题
4. 细胞周期分为间期和 ____ 期，其中 DNA 复制发生在 ____ 期。
答案：分裂；S

五、简答题
5. 简述线粒体的主要生理功能。
答案：1. 通过氧化磷酸化合成 ATP，为细胞供能；2. 参与细胞凋亡调控与钙离子稳态维持。`;
    handlePasteParse();
  }

  function renderImportPreview(sourceLabel, res) {
    const area = document.getElementById("importPreviewArea");
    area.style.display = "";
    const st = res.stats;

    let scannedWarn = "";
    if (res.isScannedPdf) {
      scannedWarn = `<div class="warn-banner">⚠️ 检测到该 PDF（共 ${res.pdfPages} 页）几乎无可选中文字，很可能是<strong>纯图片扫描版 PDF</strong>！建议先用微信/WPS/夸克扫描王 OCR 转成文字或 Word 后再导入，或直接粘贴识别后的文字。</div>`;
    }

    const typeSummary = [
      st.byType.single + st.byType.case + st.byType.b1 ? `单选 ${st.byType.single + st.byType.case + st.byType.b1}` : "",
      st.byType.multi ? `多选 ${st.byType.multi}` : "",
      st.byType.judge ? `判断 ${st.byType.judge}` : "",
      st.byType.blank ? `填空 ${st.byType.blank}` : "",
      st.byType.short ? `简答 ${st.byType.short}` : ""
    ].filter(Boolean).join(" · ") || "暂未识别到规范题目";

    const previewItems = res.questions.slice(0, 5).map((q) => `
      <div class="preview-item">
        <div><strong>[${esc(q.typeLabel)}] Q${q.num}</strong>（${esc(q.chapter)}）${esc(q.stem.slice(0, 80))}${q.stem.length > 80 ? "..." : ""}</div>
        <div style="color:var(--muted);margin-top:3px">答案：<strong>${esc(q.ans || "缺失")}</strong> ${q.opts.length ? `· ${q.opts.length}个选项` : ""} ${q.cue ? "· 🎯已含题眼" : ""}</div>
      </div>
    `).join("");

    const aiFallbackBar = (res.rawText && res.rawText.length > 20) ? `
      <div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border);display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <span style="font-size:0.8rem;color:var(--muted)">原文件排版太乱、识别不全？</span>
        <button class="btn sm accent" id="btnAiExtract" onclick="App.runAIExtractFromPending()">🤖 用 AI 智能拆题（支持任意乱排版）</button>
        <button class="btn sm" onclick="App.copyExtractRelayFromPending()">📋 复制零 Key 拆题提示词</button>
      </div>
    ` : "";

    area.innerHTML = `<div class="preview-box">
      <div><strong>📊 识别报告（${esc(sourceLabel)}）：</strong>共识别 <strong style="color:var(--primary)">${st.total}</strong> 题（${typeSummary}）</div>
      <div style="font-size:0.81rem;color:var(--muted);margin-top:3px">
        答案完整率：<strong>${st.ansRate}%</strong> · 已含题眼：<strong>${st.withCue}</strong> 题 · 闪卡：<strong>${(res.flashcards || []).length}</strong> 张 · 自动检出重复：<strong>${st.dups}</strong> 题
      </div>
      ${scannedWarn}
      ${previewItems ? `<div class="preview-list">${previewItems}</div>` : `<div style="margin-top:8px;color:var(--warn)">未按常规题号匹配到题目，可点击下方「🤖 用 AI 智能拆题」自动识别！</div>`}
      ${aiFallbackBar}
    </div>`;

    const hasQs = st.total > 0;
    document.getElementById("btnSaveImport").style.display = hasQs ? "" : "none";
    document.getElementById("btnSaveAndAI").style.display = (hasQs && !importAppendMode) ? "" : "none";
  }

  async function runAIExtractFromPending() {
    if (!pendingParse || !pendingParse.rawText) return;
    const cfg = Store.getAIConfig();
    if (!hasAIConfigured()) {
      toast("请先激活 8 位兑换码或配置 API Key，也可点右侧「复制零 Key 拆题提示词」！", 3200);
      openAICfgModal();
      return;
    }
    const btn = document.getElementById("btnAiExtract");
    if (btn) { btn.disabled = true; btn.textContent = "⏳ AI 拆题中..."; }
    try {
      const extracted = await AI.extractQuestionsWithAI(
        pendingParse.rawText,
        cfg,
        (p) => { if (btn) btn.textContent = p.message; }
      );
      const targetDays = parseInt(document.getElementById("impTargetDays").value, 10) || 7;
      const questions = Parser.postProcessQuestions(extracted, targetDays);
      pendingParse = {
        questions,
        flashcards: [],
        plan: Parser.generateBasicPlan(questions, targetDays),
        rawText: pendingParse.rawText,
        meta: pendingParse.meta || {},
        stats: Parser.summarizeQuestions(questions),
        isScannedPdf: false
      };
      renderImportPreview("🤖 AI 智能拆题结果", pendingParse);
      toast(`🎉 AI 成功拆出 ${questions.length} 道规范试题！`);
    } catch (e) {
      toast("❌ AI 拆题失败：" + e.message, 3800);
      if (btn) { btn.disabled = false; btn.textContent = "🤖 用 AI 智能拆题（支持任意乱排版）"; }
    }
  }

  function copyExtractRelayFromPending() {
    if (!pendingParse || !pendingParse.rawText) return;
    const subject = document.getElementById("impBankName").value.trim() || "期末复习";
    const chunk = AI.splitTextIntoChunks(pendingParse.rawText, 4500)[0];
    const prompt = AI.buildExtractRelayPrompt(chunk, subject);
    copyText(prompt, "✅ 已复制拆题提示词！粘给 DeepSeek/豆包，再把返回的 JSON 粘回「直接粘贴」标签即可！");
  }

  async function confirmImport(openAIAfter) {
    if (!pendingParse || !pendingParse.questions.length) return;
    const targetDays = parseInt(document.getElementById("impTargetDays").value, 10) || 7;

    if (importAppendMode && currentBank) {
      const customChap = (document.getElementById("impAppendChapter")?.value || "").trim();
      const toAppend = pendingParse.questions.map((q) => (
        customChap ? Object.assign({}, q, { chapter: customChap }) : q
      ));
      const merged = currentBank.questions.concat(toAppend);
      currentBank.questions = Parser.postProcessQuestions(merged, currentBank.targetDays || targetDays);
      if (pendingParse.flashcards && pendingParse.flashcards.length) {
        currentBank.flashcards = (currentBank.flashcards || []).concat(pendingParse.flashcards);
      }
      currentBank.plan = Parser.generateBasicPlan(currentBank.questions, currentBank.targetDays || targetDays);
      await Store.saveBank(currentBank);
      closeModal("modalImport");
      await openBank(currentBank.id, "chapters");
      toast(customChap
        ? `✅ 已追加 ${toAppend.length} 道新题至《${customChap}》！`
        : `✅ 已追加 ${toAppend.length} 道新题！`);
      return;
    }

    const name = document.getElementById("impBankName").value.trim() || "未命名冲刺题库";
    const icon = document.getElementById("impBankIcon").value || "📘";
    const questions = Parser.postProcessQuestions(pendingParse.questions, targetDays);
    const plan = (pendingParse.plan && pendingParse.plan.length)
      ? pendingParse.plan
      : Parser.generateBasicPlan(questions, targetDays);

    const bank = await Store.saveBank({
      id: Store.genId("bank"),
      name,
      icon,
      desc: pendingParse.meta?.desc || `共 ${questions.length} 题，支持单选/多选/判断/填空/简答，导入即刷。`,
      targetDays: plan.length || targetDays,
      aiEnhanced: questions.some((q) => q.cue || q.tip),
      chapterLabel: pendingParse.meta?.chapterLabel || "",
      topicLabel: pendingParse.meta?.topicLabel || "",
      topicOrder: pendingParse.meta?.topicOrder || [],
      questions,
      flashcards: pendingParse.flashcards || [],
      plan
    });

    closeModal("modalImport");
    setActiveBankId(bank.id);
    if (openAIAfter) {
      await openBank(bank.id, "chapters");
      openEnhanceModal();
    } else {
      await openBankPure(bank.id);
    }
    toast(`🎉 成功导入《${bank.name}》（共 ${questions.length} 题）！`);
  }

  // ========= 弹窗 2：AI 满血加工 / 零 Key 接力 =========
  function openEnhanceModal() {
    if (!currentBank) return;
    const cfg = Store.getAIConfig();
    const redeemOn = isRedeemActive(cfg);
    const ready = hasAIConfigured();
    const stats = Parser.summarizeQuestions(currentBank.questions || []);
    const missing = stats.total - stats.withCue;

    const perBatch = redeemOn ? 15 : Math.max(5, Math.min(20, Number(cfg.batchSize) || 12));
    const estBatches = missing > 0 ? Math.ceil(missing / perBatch) : 0;
    const estSec = Math.max(8, Math.ceil(Math.max(1, estBatches) / 4) * 8);
    const estPts = estBatches + 2;
    if (redeemOn) {
      const m = cfg.redeemMeta || {};
      const leftTxt = m.quotaLeft !== undefined ? `剩 <strong>${m.quotaLeft}</strong> 点` : "已激活";
      document.getElementById("byokStatusBanner").innerHTML =
        `🎁 <strong>${esc(m.planLabel || "AI 能量码")}</strong>（${leftTxt}）· 待补 <strong>${missing}</strong> 题（全库加工仅需 <strong>${estPts} 点</strong>，每批 15 题 = 1 点，约 ${estSec} 秒）`;
    } else {
      document.getElementById("byokStatusBanner").innerHTML = ready
        ? `✅ 模型 <strong>${esc(cfg.model)}</strong> · 已补 <strong>${stats.withCue}/${stats.total}</strong> 题 · 剩余 <strong>${missing}</strong> 题（约 <strong>${estSec} 秒</strong>）`
        : `⚠️ 还未激活 AI：<button class="btn sm primary" style="margin:0 4px" onclick="App.openAICfgModal()">输 8 位兑换码 / 配 Key</button> 或用下方<strong>零 Key 免费接力</strong>`;
    }

    // 双模型分流默认推荐（兑换码模式服务端自动锁 qwen-flash，隐藏自填框防困惑）
    const bmChk = document.getElementById("chkFastBatchModel");
    const bmInp = document.getElementById("aiBatchModelInp");
    const bmRow = bmChk ? bmChk.closest(".check-item") : null;
    if (bmRow) bmRow.style.display = redeemOn ? "none" : "";
    if (!redeemOn) {
      const isQwen = /qianwen|dashscope/i.test(cfg.baseUrl || "") || /^qwen/i.test(cfg.model || "");
      if (bmInp && !bmInp.value) {
        bmInp.value = isQwen ? "qwen-flash" : (cfg.model || "deepseek-chat");
      }
      if (bmChk && isQwen && /plus/i.test(cfg.model || "") && missing >= 40) {
        bmChk.checked = true;
      }
    }

    const daysSel = document.getElementById("aiPlanDays");
    const dStr = String(currentBank.targetDays || 7);
    if ([...daysSel.options].some((o) => o.value === dStr)) daysSel.value = dStr;

    // 填充零 Key 接力批次下拉
    const relaySel = document.getElementById("relayChunkSel");
    const chunkSize = 25;
    const total = currentBank.questions.length;
    relaySel.innerHTML = "";
    for (let s = 0; s < total; s += chunkSize) {
      const e = Math.min(total, s + chunkSize);
      const opt = document.createElement("option");
      opt.value = `${s},${chunkSize}`;
      opt.textContent = `第 ${Math.floor(s / chunkSize) + 1} 批（Q${s + 1} ~ Q${e}）`;
      relaySel.appendChild(opt);
    }
    document.getElementById("relayPasteJSON").value = "";
    document.getElementById("aiProgressBox").style.display = "none";
    const gridEl = document.getElementById("aiModeGrid");
    if (gridEl) gridEl.style.display = "";
    const advEl = document.getElementById("aiAdvDetails");
    if (advEl) advEl.open = !ready;

    switchAIMode(ready ? "byok" : "relay");
    openModal("modalAI");
  }

  function switchAIMode(mode) {
    document.getElementById("aiTabByok").classList.toggle("active", mode === "byok");
    document.getElementById("aiTabRelay").classList.toggle("active", mode === "relay");
    document.getElementById("aiModeByok").style.display = mode === "byok" ? "" : "none";
    document.getElementById("aiModeRelay").style.display = mode === "relay" ? "" : "none";
  }

  async function runEnhanceFlow(fastOnly) {
    if (!currentBank) return;
    const cfg = Store.getAIConfig();
    if (!hasAIConfigured()) {
      toast("请先激活 8 位兑换码或配置 API Key，也可切到「零 Key 提示词接力」免费处理");
      openAICfgModal();
      return;
    }

    const useFastModel = document.getElementById("chkFastBatchModel")?.checked;
    const fastModelName = (document.getElementById("aiBatchModelInp")?.value || "").trim();

    const opts = {
      enrichQuestions: fastOnly ? false : document.getElementById("chkEnrichQ").checked,
      onlyMissing: document.getElementById("chkOnlyMissing").checked,
      generateCards: fastOnly ? true : document.getElementById("chkGenCards").checked,
      cardCount: parseInt(document.getElementById("aiCardCount").value, 10) || 25,
      generatePlan: fastOnly ? true : document.getElementById("chkGenPlan").checked,
      targetDays: parseInt(document.getElementById("aiPlanDays").value, 10) || 7,
      concurrency: 4,
      batchModel: (useFastModel && fastModelName) ? fastModelName : ""
    };

    aiAbortController = new AbortController();
    const gridEl = document.getElementById("aiModeGrid");
    if (gridEl) gridEl.style.display = "none";
    document.getElementById("btnStopAI").style.display = "";
    const pBox = document.getElementById("aiProgressBox");
    pBox.style.display = "";
    document.getElementById("aiProgressText").textContent = fastOnly
      ? "⚡ 正在 10 秒极速生成闪卡与冲刺路线..."
      : "🚀 正在启动 4 路并发防崩加工流水线...";
    document.getElementById("aiProgressBar").style.width = "6%";
    document.getElementById("aiProgressPct").textContent = "6%";

    const onVisResume = () => {
      if (document.visibilityState === "visible" && aiAbortController) {
        const txt = document.getElementById("aiProgressText");
        if (txt && !txt.textContent.includes("切回前台")) {
          txt.textContent += "（切回前台继续等待中，题库已保存，可随时点停止）";
        }
      }
    };
    document.addEventListener("visibilitychange", onVisResume);

    try {
      const { summary } = await AI.enhanceBankWithAI(
        currentBank,
        cfg,
        opts,
        (p) => {
          document.getElementById("aiProgressText").textContent = p.message;
          const pct = Math.max(6, Math.min(100, p.pct || 0));
          document.getElementById("aiProgressBar").style.width = pct + "%";
          document.getElementById("aiProgressPct").textContent = pct + "%";
        },
        async (updatedBank) => {
          await Store.saveBank(updatedBank);
          updateBankToolbar();
        },
        aiAbortController.signal
      );
      await Store.saveBank(currentBank);
      rebuildTipFreqMap();
      initFilters();
      updateBankToolbar();
      applyFilter();
      const fastWarn = (summary.fastErrors && summary.fastErrors.length)
        ? `（部分项未生成：${summary.fastErrors[0]}）`
        : "";
      if (fastOnly) {
        toast(`⚡ 极速建站完成！已生成 ${summary.cardsCount} 张闪卡 + ${summary.planDays} 天路线${fastWarn}`, 3800);
        if (!fastWarn) setTimeout(() => closeModal("modalAI"), 650);
      } else if (summary.failedQs > 0 || fastWarn) {
        toast(`✅ 已补全 ${summary.updatedQs} 题${summary.failedQs ? `（${summary.failedQs} 题异常已跳过）` : ""}${fastWarn}`, 4200);
      } else {
        toast(`🎉 满血加工完成！已补全 ${summary.updatedQs} 题 + 闪卡与冲刺路线！`, 3400);
      }
    } catch (e) {
      toast("⚠️ " + e.message, 4200);
      rebuildTipFreqMap();
      initFilters();
      updateBankToolbar();
      applyFilter();
    } finally {
      document.removeEventListener("visibilitychange", onVisResume);
      aiAbortController = null;
      const gridEl = document.getElementById("aiModeGrid");
      if (gridEl) gridEl.style.display = "";
      document.getElementById("btnStopAI").style.display = "none";
    }
  }

  async function startFastEnhance() {
    await runEnhanceFlow(true);
  }

  async function startBatchEnhance() {
    await runEnhanceFlow(false);
  }

  function stopBatchEnhance() {
    if (aiAbortController) aiAbortController.abort();
  }

  function copyRelayPrompt() {
    if (!currentBank) return;
    const [startStr, cntStr] = (document.getElementById("relayChunkSel").value || "0,25").split(",");
    const includeMeta = document.getElementById("relayIncludeMeta").checked;
    const prompt = AI.buildEnhanceRelayPrompt(currentBank, parseInt(startStr, 10), parseInt(cntStr, 10), includeMeta);
    copyText(prompt, "✅ 已复制本批 AI 加工提示词！发给 DeepSeek / 豆包 / Kimi 即可！");
  }

  async function applyRelayJSON() {
    if (!currentBank) return;
    const raw = document.getElementById("relayPasteJSON").value.trim();
    if (!raw) { toast("请先粘贴 AI 返回的 JSON 内容"); return; }
    try {
      const res = AI.mergeEnhanceRelayJSON(currentBank, raw);
      await Store.saveBank(currentBank);
      initFilters();
      updateBankToolbar();
      applyFilter();
      document.getElementById("relayPasteJSON").value = "";
      toast(`🎉 合并成功：更新 ${res.updatedQ} 题题眼，新增 ${res.addedCards} 张闪卡${res.updatedPlan ? "，已更新冲刺路线" : ""}！`, 3200);
    } catch (e) {
      toast("❌ 合并失败，请检查粘贴的 JSON 是否完整：" + e.message, 3800);
    }
  }

  // ========= 弹窗 3：8 位 AI 兑换码 + 自带 API Key 双轨配置 =========
  let curAICfgTab = "redeem";

  function formatRedeemExpire(ts) {
    if (!ts) return "长期有效";
    const d = new Date(Number(ts));
    if (isNaN(d.getTime())) return "长期有效";
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function renderRedeemStatusCard() {
    const cfg = Store.getAIConfig();
    const card = document.getElementById("redeemStatusCard");
    const refBtn = document.getElementById("btnRefreshRedeem");
    if (!card) return;
    const active = isRedeemActive(cfg);
    if (refBtn) refBtn.style.display = active ? "" : "none";
    if (!active) {
      card.style.display = "none";
      return;
    }
    const m = cfg.redeemMeta || {};
    const total = Number(m.quotaTotal) || 0;
    const left = m.quotaLeft !== undefined ? Number(m.quotaLeft) : total;
    const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((left / total) * 100))) : 100;
    const isEmpty = total > 0 && left <= 0;
    card.className = "redeem-status-card" + (isEmpty ? " empty" : "");
    card.style.display = "";
    card.innerHTML = `
      <div class="redeem-st-top">
        <span class="redeem-st-plan">${isEmpty ? "⚠️ 点数已用完" : "✅ 已激活"} · ${esc(m.planLabel || "AI 能量码")}</span>
        <span class="redeem-st-hint">${esc(m.codeHint || (cfg.redeemCode.slice(0, 2) + "••••" + cfg.redeemCode.slice(-2)))}</span>
      </div>
      <div class="redeem-st-quota">
        <span class="redeem-st-num">⚡ ${left}<small>/ ${total || "--"} 点</small></span>
        <span style="font-size:0.78rem;color:var(--muted)">${isEmpty ? "可输入新码续期" : "默认 qwen-plus 精讲"}</span>
      </div>
      <div class="progress-line" style="margin:0"><div class="progress-fill" style="width:${pct}%"></div></div>
      <div class="redeem-st-meta">
        <span>有效期至：${esc(formatRedeemExpire(m.expiresAt))}${m.maxDevices ? ` · 设备 ${m.activeDevices || 1}/${m.maxDevices}` : ""}</span>
        <button type="button" class="mini-btn" onclick="App.unbindRedeemCode()">退出此码</button>
      </div>
    `;
  }

  function switchAICfgTab(tab) {
    curAICfgTab = tab === "byok" ? "byok" : "redeem";
    document.getElementById("aiCfgTabRedeem")?.classList.toggle("active", curAICfgTab === "redeem");
    document.getElementById("aiCfgTabByok")?.classList.toggle("active", curAICfgTab === "byok");
    const rBox = document.getElementById("aiCfgModeRedeem");
    const bBox = document.getElementById("aiCfgModeByok");
    const rFoot = document.getElementById("aiCfgFootRedeem");
    const bFoot = document.getElementById("aiCfgFootByok");
    if (rBox) rBox.style.display = curAICfgTab === "redeem" ? "" : "none";
    if (bBox) bBox.style.display = curAICfgTab === "byok" ? "" : "none";
    if (rFoot) rFoot.style.display = curAICfgTab === "redeem" ? "" : "none";
    if (bFoot) bFoot.style.display = curAICfgTab === "byok" ? "" : "none";
    if (curAICfgTab === "redeem") renderRedeemStatusCard();
  }

  function openAICfgModal() {
    const cfg = Store.getAIConfig();
    const sel = document.getElementById("cfgPreset");
    sel.innerHTML = Object.entries(AI.PRESETS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("");
    sel.value = cfg.preset || "deepseek";
    document.getElementById("cfgBaseUrl").value = cfg.baseUrl || "";
    document.getElementById("cfgModel").value = cfg.model || "";
    document.getElementById("cfgApiKey").value = cfg.apiKey || "";
    document.getElementById("cfgBatchSize").value = cfg.batchSize || 12;
    document.getElementById("cfgPresetHint").textContent = AI.PRESETS[sel.value]?.hint || "";
    document.getElementById("cfgTestResult").style.display = "none";

    const codeInp = document.getElementById("cfgRedeemCode");
    if (codeInp) codeInp.value = cfg.redeemCode || "";
    const msgBox = document.getElementById("redeemMsgBox");
    if (msgBox) msgBox.style.display = "none";

    renderRedeemStatusCard();
    const initTab = (cfg.mode === "byok" && (cfg.apiKey || cfg.preset === "ollama") && !cfg.redeemCode) ? "byok" : "redeem";
    switchAICfgTab(initTab);
    openModal("modalAICfg");
    if (isRedeemActive(cfg)) {
      refreshRedeemStatus(false);
    }
  }

  async function activateRedeemCode() {
    const inp = document.getElementById("cfgRedeemCode");
    const btn = document.getElementById("btnActivateRedeem");
    const box = document.getElementById("redeemMsgBox");
    const raw = (inp ? inp.value : "").trim();
    const clean = AI.normalizeRedeemCode(raw);
    if (clean.length < 8) {
      if (box) {
        box.style.display = "";
        box.innerHTML = `<div class="warn-banner">请输入完整的 8 位兑换码（不区分大小写）</div>`;
      }
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = "校验中..."; }
    if (box) {
      box.style.display = "";
      box.innerHTML = `<div class="preview-box">⏳ 正在核验兑换码并同步云端余额...</div>`;
    }
    try {
      const info = await AI.checkRedeemCode(clean);
      const cfg = Store.getAIConfig();
      cfg.mode = "redeem";
      cfg.redeemCode = clean;
      cfg.redeemMeta = {
        codeHint: info.codeHint,
        planType: info.planType,
        planLabel: info.planLabel,
        quotaTotal: info.quotaTotal,
        quotaUsed: info.quotaUsed,
        quotaLeft: info.quotaLeft,
        expiresAt: info.expiresAt,
        activeDevices: info.activeDevices,
        maxDevices: info.maxDevices,
        meta: info.meta || {},
        updatedAt: Date.now()
      };
      Store.saveAIConfig(cfg);
      if (inp) inp.value = clean;
      renderRedeemStatusCard();
      refreshAITopBadge();
      refreshFastSingleAIBadge();
      if (box) {
        box.innerHTML = `<div class="preview-box" style="border-color:var(--ok);color:var(--ok)">✅ 激活成功！已获得 <strong>${esc(info.planLabel)}</strong>，当前剩余 <strong>${info.quotaLeft}</strong> 点，直接去刷题即可！</div>`;
      }
      if (document.getElementById("modalAI")?.classList.contains("open") && currentBank) {
        openEnhanceModal();
      }
      toast(`🎉 兑换码激活成功！当前剩余 ${info.quotaLeft} 点`, 2800);
    } catch (e) {
      if (box) {
        box.innerHTML = `<div class="warn-banner">❌ ${esc(e.message || "激活失败")}</div>`;
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "✨ 激活"; }
    }
  }

  async function refreshRedeemStatus(showToast) {
    const cfg = Store.getAIConfig();
    if (!isRedeemActive(cfg)) return;
    try {
      const info = await AI.checkRedeemCode(cfg.redeemCode);
      Store.updateRedeemMeta({
        codeHint: info.codeHint,
        planType: info.planType,
        planLabel: info.planLabel,
        quotaTotal: info.quotaTotal,
        quotaUsed: info.quotaUsed,
        quotaLeft: info.quotaLeft,
        expiresAt: info.expiresAt,
        activeDevices: info.activeDevices,
        maxDevices: info.maxDevices,
        meta: info.meta || {}
      });
      renderRedeemStatusCard();
      refreshAITopBadge();
      if (showToast) toast(`⚡ 余额已刷新：剩余 ${info.quotaLeft} / ${info.quotaTotal} 点`);
    } catch (e) {
      if (showToast) toast("⚠️ 刷新失败：" + (e.message || "网络异常"), 3000);
    }
  }

  function unbindRedeemCode() {
    const cfg = Store.getAIConfig();
    cfg.redeemCode = "";
    cfg.redeemMeta = null;
    if (cfg.apiKey || cfg.preset === "ollama") {
      cfg.mode = "byok";
    }
    Store.saveAIConfig(cfg);
    const inp = document.getElementById("cfgRedeemCode");
    if (inp) inp.value = "";
    const box = document.getElementById("redeemMsgBox");
    if (box) box.style.display = "none";
    renderRedeemStatusCard();
    refreshAITopBadge();
    refreshFastSingleAIBadge();
    toast("已在本机退出当前兑换码（云端剩余点数保留不变）");
  }

  function onPresetChange(presetKey) {
    const p = AI.PRESETS[presetKey];
    if (!p) return;
    if (p.baseUrl) document.getElementById("cfgBaseUrl").value = p.baseUrl;
    if (p.model) document.getElementById("cfgModel").value = p.model;
    document.getElementById("cfgPresetHint").textContent = p.hint || "";
  }

  function toggleKeyVisible() {
    const inp = document.getElementById("cfgApiKey");
    inp.type = inp.type === "password" ? "text" : "password";
  }

  function readAICfgForm() {
    const prev = Store.getAIConfig();
    return Object.assign({}, prev, {
      mode: "byok",
      preset: document.getElementById("cfgPreset").value,
      baseUrl: document.getElementById("cfgBaseUrl").value.trim(),
      model: document.getElementById("cfgModel").value.trim(),
      apiKey: document.getElementById("cfgApiKey").value.trim(),
      batchSize: parseInt(document.getElementById("cfgBatchSize").value, 10) || 12
    });
  }

  function saveAICfg() {
    const cfg = readAICfgForm();
    Store.saveAIConfig(cfg);
    refreshAITopBadge();
    refreshFastSingleAIBadge();
    closeModal("modalAICfg");
    if (document.getElementById("modalAI")?.classList.contains("open") && currentBank) {
      openEnhanceModal();
    }
    toast("💾 已切换并保存自有 API Key（仅存本机）！");
  }

  async function testAICfg() {
    const cfg = readAICfgForm();
    const box = document.getElementById("cfgTestResult");
    box.style.display = "";
    box.innerHTML = `<div class="preview-box">⏳ 正在测试连接 ${esc(cfg.model)} ...</div>`;
    try {
      const reply = await AI.testConnection(cfg);
      box.innerHTML = `<div class="preview-box" style="border-color:var(--ok);color:var(--ok)">✅ 连接成功！模型回复：${esc(reply)}</div>`;
    } catch (e) {
      box.innerHTML = `<div class="warn-banner">❌ 连接失败：${esc(e.message)}</div>`;
    }
  }

  // ========= 全局拖拽 & 键盘快捷键 =========
  function bindGlobalEvents() {
    const dz = document.getElementById("dropzone");
    ["dragenter", "dragover"].forEach((ev) => {
      dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("dragover"); });
    });
    ["dragleave", "drop"].forEach((ev) => {
      dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("dragover"); });
    });
    dz.addEventListener("drop", (e) => {
      const f = e.dataTransfer?.files?.[0];
      if (f) handleFileSelect(f);
    });

    // 绑定手机端左右滑动切题与闪卡滑屏
    attachSwipeHandler(
      "quizSwipeStage",
      "quizSwipePill",
      () => { if (curIdx < filtered.length - 1) move(1); else toast("已经是最后一题啦"); },
      () => { if (curIdx > 0) move(-1); else toast("已经是第一题啦"); },
      () => ({
        left: curIdx < filtered.length - 1 ? "松手切下一题 →" : "已到最后一题",
        right: curIdx > 0 ? "← 松手回上一题" : "已是第一题"
      })
    );
    attachSwipeHandler(
      "fcSwipeStage",
      "fcSwipePill",
      () => { if (fcIdx < fcFiltered.length - 1) moveFc(1); else toast("已经是最后一张闪卡啦"); },
      () => { if (fcIdx > 0) moveFc(-1); else toast("已经是第一张闪卡啦"); },
      () => ({
        left: fcIdx < fcFiltered.length - 1 ? "松手看下一张 →" : "已到最后一张",
        right: fcIdx > 0 ? "← 松手看上一张" : "已是第一张"
      })
    );

    // 点击遮罩关闭弹窗
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => {
        if (e.target === bd) bd.classList.remove("open");
      });
    });

    document.addEventListener("keydown", (e) => {
      // 在输入框/弹窗打开时不拦截快捷键
      const tag = (e.target && e.target.tagName) || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (document.querySelector(".modal-backdrop.open")) return;
      if (!currentBank) return;

      if (document.getElementById("viewQuizPure").style.display !== "none") {
        const q = filtered[curIdx];
        if (!q) return;
        const k = e.key.toUpperCase();
        const map = { "1": "A", "2": "B", "3": "C", "4": "D", "5": "E", "6": "F", A: "A", B: "B", C: "C", D: "D", E: "E", F: "F" };
        if (map[k] && !e.ctrlKey && !e.metaKey && !e.altKey && !["blank", "short"].includes(q.type)) {
          pickOpt(map[k]);
        } else if (e.key === "Enter") {
          const alreadyDone = wrongSessionMode ? !!wrongSessionDone[q.id] : !!progress.answers[q.id];
          if (q.type === "multi" && !alreadyDone && !reciteMode && multiDraft.size > 0) {
            submitMulti();
          } else {
            move(1);
          }
        } else if (e.key === "ArrowRight") {
          move(1);
        } else if (e.key === "ArrowLeft") {
          move(-1);
        }
      } else if (document.getElementById("hubViewCards").style.display !== "none" && document.getElementById("viewHub").style.display !== "none") {
        if (e.key === " " || e.key === "Enter") { e.preventDefault(); flipFc(); }
        else if (e.key === "ArrowRight") moveFc(1);
        else if (e.key === "ArrowLeft") moveFc(-1);
      }
    });
  }

  // ========= 启动 =========
  async function init() {
    global.__onOtaEvent = handleOtaEvent;
    global.__onRedeemQuotaUpdated = () => {
      refreshAITopBadge();
      if (document.getElementById("modalAICfg")?.classList.contains("open")) {
        renderRedeemStatusCard();
      }
    };
    document.documentElement.style.setProperty("--fs", (prefs.fs || 17) + "px");
    setTheme(prefs.theme || "warm");
    refreshAITopBadge();
    bindGlobalEvents();
    initPWA();
    await Store.ensureSeedData();
    await switchMainTab("home");
    refreshVersionBadges();
    refreshCloudSyncBadge();
    if (isRedeemActive()) {
      setTimeout(() => refreshRedeemStatus(false), 900);
    }
    if (CloudSync) {
      CloudSync.onStatusChange((snap) => refreshCloudSyncBadge(snap));
      CloudSync.onSynced(async (ev) => {
        if (ev && ev.localChanged) {
          await refreshUIAfterCloudSync();
          refreshCloudSyncBadge();
          if (ev.stage === "done" && (ev.reason === "resume" || ev.reason === "boot")) {
            toast("☁️ 已同步最新刷题进度", 1800);
          }
        }
      });
      global.__onLocalDataChanged = (kind) => CloudSync.scheduleAutoSync(kind);
      if (CloudSync.isBound() && CloudSync.getConfig().autoSync) {
        // 首屏渲染完毕后 150ms 立刻静默拉取最新进度，打开即见
        setTimeout(() => runCloudSyncNow(false, "boot"), 150);
      }
    }
    // 通知安卓原生 OTA 看门狗：当前版本首屏渲染健康，绝不触发回滚
    if (global.AndroidBridge && typeof global.AndroidBridge.markBootHealthy === "function") {
      try { global.AndroidBridge.markBootHealthy(); } catch (e) {}
    }
  }

  global.App = {
    setTheme, cycleTheme, stepFont, setExactFont, goHome, exitHub, switchMainTab, closeSheet,
    openBackupSheet, exportFullBackupUI, handleBackupFileSelect, confirmRestoreBackup,
    openCloudSyncSheet, generateNewSyncCodeUI, bindSyncCodeUI, copySyncCodeUI, toggleSyncCodeMask, toggleAutoSyncUI, unbindCloudSyncUI, runCloudSyncNow,
    checkAppUpdate, applyOtaUpdateNow, openApkDownloadUrl,
    homeQuickStart, openExamDateSheet, setQuickExamDays, saveExamDate, clearExamDate,
    openBankPickerSheet, selectActiveBank, openBankActionsSheet, openCurrentBankActions, renameBankById, cleanImportedTitle,
    openBankManageQs, openBankAppendImport, openPublicBanksSheet, setPublicBankCat, setPublicBankSub, claimPublicBankUI, claimPublicCategoryUI, claimAllPublicBanksUI,
    openBank, openBankPure, openBankAndEnhance,
    switchHubTab, switchTab, syncHubFilterCount, setChapGroupMode, openChapterPure, openChapterActionsSheet, renameChapter, redoChapter, redoWrongBook, redoCurrentGroup,
    enterPureQuiz, exitPureQuiz, switchWrongTagInQuiz, openQuizSheet, closeQuizSheet,
    toggleCurrentStar, editCurrentQuestion, copyCurrentAskAI, redoCurrentQuestion,
    deleteBankById, exportBankById,
    applyFilter, resetFilters, toggleRecite, toggleShuffle, toggleDedup, startMock50, toggleMobileFilters, renderQuiz,
    pickOpt, clearMultiDraft, submitMulti, submitBlank, revealSubjective, rateSubjective, aiGradeShort,
    generateSingleAI, setTutorStyle, saveKillerToQuestion, saveKillerFlashcard, saveQuestionToFlashcard, toggleFastSingleAI,
    runVariantTest, pickVariantOpt, closeVariantTest,
    openTutorSheet, closeTutorSheet, clearTutorChat, sendTutorMsg, saveTutorReplyToNote, copyTutorReply,
    toggleWrongTag, addCustomWrongTag, toggleGuessedWrong,
    openNoteSheet, closeNoteSheet, handleNoteImagePick, removeNoteSheetImg, saveNoteSheet, clearNoteSheet, openNoteImgLightbox,
    redoOne, move, goIdx, toggleJump, openJumpSheet, closeJumpSheet, setJumpFilter, toggleStar, copyAskAI,
    toggleFcTodo, renderFlashcard, flipFc, moveFc, markFc, addManualFlashcard,
    rebuildBasicPlanDays, openDay, jumpWrongQuiz, jumpWrongByTag, resetProgress,
    exportCurrentHTML, exportCurrentJSON,
    openImportModal, closeModal, switchImportMode, handleFileSelect, handlePasteParse, fillSamplePaste,
    runAIExtractFromPending, copyExtractRelayFromPending, confirmImport, toggleMobileDrawer,
    openEnhanceModal, switchAIMode, startFastEnhance, startBatchEnhance, stopBatchEnhance, copyRelayPrompt, applyRelayJSON, toggleAutoPrefetch,
    openAICfgModal, switchAICfgTab, activateRedeemCode, refreshRedeemStatus, unbindRedeemCode, onPresetChange, toggleKeyVisible, saveAICfg, testAICfg,
    triggerPWAInstall, runDeferredPwaInstall, dismissPWABanner, copySiteUrl, openImgLightbox, closeImgLightbox, restoreOfficialBanks,
    openEditQuestion, onEditTypeChange, updateEditOption, addEditOption, removeEditOption,
    toggleEditAns, saveEditQuestion, deleteEditingQuestion, deleteQuestionById,
    openManageQsModal, setMqFilter, renderManageQsList, jumpToQuestionById, purgeDuplicateQuestions
  };

  document.addEventListener("DOMContentLoaded", init);
})(window);
