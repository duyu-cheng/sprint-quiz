/**
 * store.js - 本地多题库存储引擎（IndexedDB + localStorage 偏好）
 * 架构解耦设计：未来升级为云端付费版时，仅需替换此 Adapter 即可对接后端数据库。
 */
(function (global) {
  const DB_NAME = "SprintQuizStudioDB";
  const DB_VERSION = 1;
  const STORE_BANKS = "banks";
  const STORE_PROGRESS = "progress";
  const PREF_KEY = "sqs_prefs_v1";
  const AI_CFG_KEY = "sqs_ai_cfg_v1";
  const DEVICE_ID_KEY = "sqs_device_id_v1";
  const DELETED_OFFICIAL_KEY = "sqs_deleted_official_v1";

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_BANKS)) {
          db.createObjectStore(STORE_BANKS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_PROGRESS)) {
          db.createObjectStore(STORE_PROGRESS, { keyPath: "bankId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function txStore(storeName, mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      try {
        result = fn(store);
      } catch (err) {
        reject(err);
        return;
      }
      if (result && typeof result.onsuccess !== "undefined") {
        result.onsuccess = () => resolve(result.result);
        result.onerror = () => reject(result.error);
      } else {
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
      }
    });
  }

  function genId(prefix) {
    return (prefix || "id") + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  // 默认内置体验题库（涵盖 单选/多选/判断/填空/简答 + 完整题眼/秒选/闪卡/冲刺路线）
  function createDemoBank() {
    const now = Date.now();
    return {
      id: "demo_med_sprint_v1",
      name: "体验示例 · 临床医学综合速通",
      icon: "🩺",
      accent: "#2D6A4F",
      desc: "内置 10 题全题型演示（单选/多选/判断/填空/简答）+ 6 张题眼闪卡 + 5 天路线，帮你秒懂满血刷题效果。",
      createdAt: now,
      updatedAt: now,
      targetDays: 5,
      aiEnhanced: true,
      isDemo: true,
      questions: [
        {
          id: "dm_1", num: 1, set: "示例原题", type: "single", typeLabel: "单选题",
          day: 1, chapter: "常见症状与问诊", shared: "", b1: "",
          stem: "肺结核大咯血最危险的并发症是",
          opts: ["A. 休克", "B. 结核支气管播散", "C. 窒息", "D. 肺部感染", "E. 支气管痉挛"],
          ans: "C",
          origExp: "大咯血时血块极易阻塞气道引起急性窒息，是致死的首位原因。",
          cue: "肺结核大咯血 + 最危险并发症",
          tip: "大咯血致死第一位永远是血块堵气道 → 秒选窒息（不是休克）。",
          warn: "", dup: false, isSupp: false
        },
        {
          id: "dm_2", num: 2, set: "示例原题", type: "single", typeLabel: "A2病例单选",
          day: 1, chapter: "常见症状与问诊", shared: "", b1: "",
          stem: "患者，女，40岁，发热后出现厌油、尿黄，查体巩膜黄染，总胆红素 90μmol/L，结合胆红素 30μmol/L，尿胆红素（+），尿胆原（+），最可能的诊断是",
          opts: ["A. 溶血性黄疸", "B. 肝细胞性黄疸", "C. 完全梗阻性黄疸", "D. 假性黄疸", "E. Gilbert综合征"],
          ans: "B",
          origExp: "",
          cue: "结合+非结合胆红素同升 + 尿胆红素(+)且尿胆原(+)",
          tip: "两尿双阳性（尿胆红素+、尿胆原+）直接锁定肝细胞性黄疸。",
          warn: "", dup: false, isSupp: false
        },
        {
          id: "dm_3", num: 3, set: "示例原题", type: "multi", typeLabel: "多选题",
          day: 2, chapter: "心肺体格检查", shared: "", b1: "",
          stem: "下列哪些属于主动脉瓣关闭不全因脉压增大引起的周围血管征？",
          opts: ["A. 水冲脉", "B. 毛细血管搏动征", "C. 枪击音", "D. Duroziez双重杂音", "E. 奇脉"],
          ans: "ABCD",
          origExp: "奇脉见于大量心包积液、缩窄性心包炎，与脉压增大无关。",
          cue: "主动脉瓣关闭不全 + 周围血管征",
          tip: "水冲、毛细、枪击、双杂音四兄弟全选；看到「奇脉」立刻排除（那是心包压塞）。",
          warn: "", dup: false, isSupp: false
        },
        {
          id: "dm_4", num: 4, set: "示例原题", type: "multi", typeLabel: "多选题",
          day: 2, chapter: "心肺体格检查", shared: "", b1: "",
          stem: "下列哪些情况可引起肺部语音震颤减弱或消失？",
          opts: ["A. 肺气肿", "B. 阻塞性肺不张", "C. 大量胸腔积液", "D. 大量气胸", "E. 大叶性肺炎实变期"],
          ans: "ABCD",
          origExp: "",
          cue: "语音震颤减弱/消失",
          tip: "口诀「气多、水多、堵住了」全减弱；大叶性肺炎实变传声变好 → 增强，排除 E。",
          warn: "", dup: false, isSupp: false
        },
        {
          id: "dm_5", num: 5, set: "示例原题", type: "judge", typeLabel: "判断题",
          day: 2, chapter: "实验室检查", shared: "", b1: "",
          stem: "普通肝素抗凝治疗时，临床最常用的监测指标是凝血酶原时间（PT）及国际标准化比值（INR）。",
          opts: ["A. 正确（√）", "B. 错误（×）"],
          ans: "B",
          origExp: "普通肝素监测 APTT，华法林才监测 PT/INR。",
          cue: "普通肝素监测指标",
          tip: "铁律：普通肝素看 APTT，华法林看 PT/INR → 题干张冠李戴，直接选错！",
          warn: "", dup: false, isSupp: false
        },
        {
          id: "dm_6", num: 6, set: "示例原题", type: "judge", typeLabel: "判断题",
          day: 3, chapter: "实验室检查", shared: "", b1: "",
          stem: "新生儿血清中检测到风疹病毒特异性 IgM 抗体，提示存在宫内感染。",
          opts: ["A. 正确（√）", "B. 错误（×）"],
          ans: "A",
          origExp: "IgM 分子量最大不能通过胎盘，新生儿血中出现 IgM 说明是胎儿自身受感染产生。",
          cue: "新生儿 IgM + 宫内感染",
          tip: "IgM 个头太大过不了胎盘，查到必是宝宝自己感染产生的 → 正确！",
          warn: "", dup: false, isSupp: false
        },
        {
          id: "dm_7", num: 7, set: "示例原题", type: "blank", typeLabel: "填空题",
          day: 3, chapter: "实验室检查", shared: "", b1: "",
          stem: "正常人毛细血管血液中还原血红蛋白超过 ____ g/L 时，皮肤黏膜可出现发绀；慢性粒细胞白血病的特征性染色体是 ____ 染色体。",
          opts: [],
          ans: "50；费城（或Ph）",
          origExp: "还原血红蛋白＞50g/L（5g/dL）即可发绀；CML 特征性标志为 t(9;22) 形成的费城（Ph）染色体。",
          cue: "发绀阈值 + 慢粒标志染色体",
          tip: "死记两个高频数字/名词：发绀 50 g/L，慢粒 Ph（费城）染色体。",
          warn: "", dup: false, isSupp: false
        },
        {
          id: "dm_8", num: 8, set: "示例原题", type: "blank", typeLabel: "填空题",
          day: 3, chapter: "神经与四肢", shared: "", b1: "",
          stem: "痛风患者急性发作最常累及的关节是 ____ 关节。",
          opts: [],
          ans: "第一跖趾",
          origExp: "",
          cue: "痛风最常累及关节",
          tip: "半夜喝啤酒脚大拇指剧痛 → 第一跖趾关节。",
          warn: "", dup: false, isSupp: false
        },
        {
          id: "dm_9", num: 9, set: "示例原题", type: "short", typeLabel: "名词解释",
          day: 4, chapter: "心肺体格检查", shared: "", b1: "",
          stem: "简述什么是 Austin Flint 杂音，并说明它与二尖瓣狭窄杂音的关键鉴别点。",
          opts: [],
          ans: "1. 定义：重度主动脉瓣关闭不全患者，在心尖区闻及的舒张中晚期隆隆样杂音（相对性二尖瓣狭窄所致）。\n2. 鉴别点：无第一心音（S1）亢进，无开瓣音，常伴周围血管征与主动脉瓣区舒张期叹气样杂音。",
          origExp: "",
          cue: "Austin Flint 杂音 + 鉴别二狭",
          tip: "答题必写 3 个采分关键词：「重度主闭」「心尖区舒张期隆隆样」「无S1亢进/无开瓣音」。",
          warn: "", dup: false, isSupp: false
        },
        {
          id: "dm_10", num: 10, set: "示例原题", type: "short", typeLabel: "简答题",
          day: 4, chapter: "常见症状与问诊", shared: "", b1: "",
          stem: "简述书写主诉的基本要求，并举一个规范的主诉示例。",
          opts: [],
          ans: "1. 要素：主要症状（或体征）+ 持续时间。\n2. 要求：简明扼要（一般不超过20字），按时间先后排列，一般不用诊断病名代替症状。\n3. 示例：反复发作性上腹痛2年，加重3天。",
          origExp: "",
          cue: "主诉书写规范",
          tip: "黄金公式：主要症状 + 时间，≤20字，绝不写病名！",
          warn: "", dup: false, isSupp: false
        }
      ],
      flashcards: [
        { cat: "急救与症状", front: "肺结核大咯血最危险并发症？", back: "窒息（第一位致死原因，血块堵塞气道），不是失血性休克！" },
        { cat: "黄疸鉴别", front: "三类黄疸尿液检查速记", back: "• 溶血性：尿胆红素(-)，尿胆原(++)\n• 肝细胞性：尿胆红素(+)，尿胆原(+)\n• 梗阻性：尿胆红素(++)，尿胆原(-)或减少" },
        { cat: "抗凝监测", front: "普通肝素 vs 华法林 怎么监测？", back: "• 普通肝素 → APTT（维持正常 1.5~2.5 倍）\n• 华法林 → PT / INR（维持 2.0~3.0）" },
        { cat: "心脏杂音", front: "Austin Flint vs Graham Steell 杂音", back: "• Austin Flint：主闭 → 心尖区舒张期隆隆样\n• Graham Steell：二狭伴肺动脉高压 → 肺动脉瓣区舒张期吹风样" },
        { cat: "血液阈值", front: "发绀与红细胞关键数字", back: "• 还原血红蛋白 ＞ 50 g/L 出现发绀\n• 慢粒（CML）标志：Ph 染色体 t(9;22)" },
        { cat: "神经与关节", front: "痛风 vs 类风湿 vs 骨关节炎 累及关节", back: "• 痛风：第一跖趾关节\n• 类风湿：近端指间关节（PIP）+ 晨僵＞1h\n• 骨关节炎：远端指间关节（DIP）+ 晨僵＜30min" }
      ],
      plan: [
        { day: 1, title: "常见症状与黄疸速通", focus: "攻克症状与病例单选（高频送分点）", tips: ["先按顺序刷完 Day 1，重点记大咯血窒息与黄疸两尿变化", "错题会自动进入错题本，无需手抄"] },
        { day: 2, title: "心肺查体 + 多选判断防坑", focus: "周围血管征、语音震颤与抗凝监测", tips: ["多选题用「排除法」防漏选，先划掉明显干扰项", "注意区分普通肝素 APTT 与华法林 PT/INR"] },
        { day: 3, title: "实验室与填空数字记忆", focus: "把易混数字和免疫球蛋白拿下", tips: ["填空题支持智能宽松判分，也可手动自评", "背完后切到「题眼闪卡」巩固 5 分钟"] },
        { day: 4, title: "主观题采分关键词演练", focus: "名词解释与简答题结构化背诵", tips: ["先在脑中或输入框列出要点，再点开参考答案核对关键词", "没答全的点「没背熟」自动收录错题本"] },
        { day: 5, title: "全库错题清零 + 随机模考", focus: "考前终极冲刺，只清红区错题", tips: ["点右侧按钮直奔错题本或随机乱序模考", "考前 30 分钟只翻「⚡ 题眼闪卡」"] }
      ]
    };
  }

  function getPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(PREF_KEY) || "null");
      if (p) return p;
    } catch (e) {}
    return { theme: "warm", fs: 17 };
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    } catch (e) {}
  }

  function getDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_ID_KEY);
      if (id && id.length >= 12) return id;
      const bytes = new Uint8Array(10);
      if (global.crypto && typeof global.crypto.getRandomValues === "function") {
        global.crypto.getRandomValues(bytes);
      } else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      id = "ndd_" + Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(DEVICE_ID_KEY, id);
      return id;
    } catch (e) {
      return "ndd_fallback_" + Date.now().toString(36);
    }
  }

  function getAIConfig() {
    const defaults = {
      mode: "redeem", // "redeem"（8位兑换码免配中转）| "byok"（自带 API Key）
      redeemCode: "",
      redeemMeta: null,
      preset: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "",
      batchSize: 12
    };
    try {
      const c = JSON.parse(localStorage.getItem(AI_CFG_KEY) || "null");
      if (c && typeof c === "object") {
        const merged = Object.assign({}, defaults, c);
        if (!c.mode) {
          // 兼容老用户：已配过自有 Key 或 ollama 则默认沿用 byok，未配过则默认展示兑换码页
          merged.mode = (c.apiKey || c.preset === "ollama") ? "byok" : "redeem";
        }
        return merged;
      }
    } catch (e) {}
    return defaults;
  }

  function saveAIConfig(cfg) {
    try {
      localStorage.setItem(AI_CFG_KEY, JSON.stringify(cfg));
    } catch (e) {}
  }

  function updateRedeemMeta(patch) {
    const cfg = getAIConfig();
    if (!patch) {
      cfg.redeemMeta = null;
    } else {
      cfg.redeemMeta = Object.assign({}, cfg.redeemMeta || {}, patch, { updatedAt: Date.now() });
    }
    saveAIConfig(cfg);
    return cfg;
  }

  async function listBanks() {
    const list = await txStore(STORE_BANKS, "readonly", (s) => s.getAll());
    return (list || []).sort((a, b) => {
      const ao = a.isOfficial ? (a.officialOrder || 99) : 1000;
      const bo = b.isOfficial ? (b.officialOrder || 99) : 1000;
      if (ao !== bo) return ao - bo;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  async function getBank(id) {
    return txStore(STORE_BANKS, "readonly", (s) => s.get(id));
  }

  const DELETED_BANKS_KEY = "sqs_deleted_banks_v1";

  function notifyLocalChange(kind) {
    if (typeof global.__onLocalDataChanged === "function") {
      try { global.__onLocalDataChanged(kind); } catch (e) {}
    }
  }

  function getDeletedBanksMap() {
    try {
      const obj = JSON.parse(localStorage.getItem(DELETED_BANKS_KEY) || "{}");
      return obj && typeof obj === "object" ? obj : {};
    } catch (e) {
      return {};
    }
  }

  function saveDeletedBanksMap(map) {
    try {
      localStorage.setItem(DELETED_BANKS_KEY, JSON.stringify(map || {}));
    } catch (e) {}
  }

  async function saveBank(bank, opts) {
    const silent = !!(opts && opts.silent);
    if (!silent || !bank.updatedAt) bank.updatedAt = Date.now();
    if (!bank.createdAt) bank.createdAt = bank.updatedAt;
    if (!bank.id) bank.id = genId("bank");
    const delMap = getDeletedBanksMap();
    if (delMap[bank.id]) {
      delete delMap[bank.id];
      saveDeletedBanksMap(delMap);
    }
    await txStore(STORE_BANKS, "readwrite", (s) => s.put(bank));
    if (!silent) notifyLocalChange("bank");
    return bank;
  }

  async function putBankRaw(bank) {
    if (!bank || !bank.id) return null;
    if (!bank.updatedAt) bank.updatedAt = Date.now();
    if (!bank.createdAt) bank.createdAt = bank.updatedAt;
    const delMap = getDeletedBanksMap();
    if (delMap[bank.id]) {
      delete delMap[bank.id];
      saveDeletedBanksMap(delMap);
    }
    await txStore(STORE_BANKS, "readwrite", (s) => s.put(bank));
    return bank;
  }

  function getDeletedOfficialSet() {
    try {
      return new Set(JSON.parse(localStorage.getItem(DELETED_OFFICIAL_KEY) || "[]"));
    } catch (e) {
      return new Set();
    }
  }

  function saveDeletedOfficialSet(set) {
    try {
      localStorage.setItem(DELETED_OFFICIAL_KEY, JSON.stringify([...set]));
    } catch (e) {}
  }

  async function deleteBank(id, opts) {
    const silent = !!(opts && opts.silent);
    const deletedAt = (opts && opts.deletedAt) || Date.now();
    const existing = await getBank(id);
    if (existing && existing.isOfficial) {
      const delSet = getDeletedOfficialSet();
      delSet.add(id);
      saveDeletedOfficialSet(delSet);
    }
    const delMap = getDeletedBanksMap();
    delMap[id] = deletedAt;
    saveDeletedBanksMap(delMap);
    await txStore(STORE_BANKS, "readwrite", (s) => s.delete(id));
    await txStore(STORE_PROGRESS, "readwrite", (s) => s.delete(id));
    if (!silent) notifyLocalChange("bank");
  }

  async function deleteBankRaw(id, deletedAt) {
    return deleteBank(id, { silent: true, deletedAt: deletedAt || Date.now() });
  }

  async function getProgress(bankId) {
    const rec = await txStore(STORE_PROGRESS, "readonly", (s) => s.get(bankId));
    return rec || {
      bankId,
      answers: {},
      wrongSet: {},
      wrongTags: {},
      wrongTagsMeta: {},
      notes: {},
      stars: {},
      starsMeta: {},
      fcKnown: {},
      fcMeta: {},
      deletedAnswersTs: {},
      streak: 0,
      updatedAt: 0
    };
  }

  async function saveProgress(prog, opts) {
    const silent = !!(opts && opts.silent);
    if (!silent || !prog.updatedAt) prog.updatedAt = Date.now();
    await txStore(STORE_PROGRESS, "readwrite", (s) => s.put(prog));
    if (!silent) notifyLocalChange("progress");
    return prog;
  }

  function mergeProgressObjects(localRaw, remoteRaw) {
    const a = localRaw || {};
    const b = remoteRaw || {};
    const bankId = a.bankId || b.bankId || "";
    const resetAt = Math.max(Number(a.resetAt) || 0, Number(b.resetAt) || 0);

    // 合并重做删除时间戳
    const deletedAnswersTs = {};
    const aDel = a.deletedAnswersTs || {};
    const bDel = b.deletedAnswersTs || {};
    for (const qid of new Set([...Object.keys(aDel), ...Object.keys(bDel)])) {
      const ts = Math.max(Number(aDel[qid]) || 0, Number(bDel[qid]) || 0);
      if (ts > 0) deletedAnswersTs[qid] = ts;
    }

    // 按题号时间戳合并答案
    const answers = {};
    const aAns = a.answers || {};
    const bAns = b.answers || {};
    for (const qid of new Set([...Object.keys(aAns), ...Object.keys(bAns)])) {
      const ra = aAns[qid];
      const rb = bAns[qid];
      let winner = null;
      if (ra && !rb) winner = ra;
      else if (!ra && rb) winner = rb;
      else if (ra && rb) {
        const ta = Number(ra.ts) || 0;
        const tb = Number(rb.ts) || 0;
        winner = tb > ta ? rb : ra;
      }
      if (!winner) continue;
      const winTs = Number(winner.ts) || 0;
      const delTs = deletedAnswersTs[qid] || 0;
      if (delTs > 0 && delTs >= winTs) continue;
      if (resetAt > 0 && winTs > 0 && winTs < resetAt) continue;
      answers[qid] = winner;
    }

    // 错题本与胜出答案对齐（支持 G1 蒙对标错：win.guessed === true 保留在错题本）
    const wrongSet = {};
    const aWrong = a.wrongSet || {};
    const bWrong = b.wrongSet || {};
    for (const qid of new Set([...Object.keys(aWrong), ...Object.keys(bWrong), ...Object.keys(answers)])) {
      const win = answers[qid];
      if (win) {
        if (win.correct === false || win.guessed === true) {
          wrongSet[qid] = true;
        }
        // win.correct === true 且非蒙对，则自动移出错题本
      } else if (aWrong[qid] || bWrong[qid]) {
        if (!(resetAt > 0 && !(aWrong[qid] && bWrong[qid]))) {
          wrongSet[qid] = true;
        }
      }
    }

    // 错因标签双向合并（按每题时间戳取最新）
    const wrongTags = {};
    const wrongTagsMeta = {};
    const aWTM = a.wrongTagsMeta || {};
    const bWTM = b.wrongTagsMeta || {};
    const aWT = a.wrongTags || {};
    const bWT = b.wrongTags || {};
    for (const qid of new Set([...Object.keys(aWT), ...Object.keys(bWT), ...Object.keys(aWTM), ...Object.keys(bWTM)])) {
      const ma = aWTM[qid] || (Array.isArray(aWT[qid]) && aWT[qid].length ? { tags: aWT[qid], ts: 1 } : null);
      const mb = bWTM[qid] || (Array.isArray(bWT[qid]) && bWT[qid].length ? { tags: bWT[qid], ts: 1 } : null);
      let win = null;
      if (ma && !mb) win = ma;
      else if (!ma && mb) win = mb;
      else if (ma && mb) win = (Number(mb.ts) || 0) > (Number(ma.ts) || 0) ? mb : ma;
      if (win) {
        const cleanTags = Array.isArray(win.tags)
          ? [...new Set(win.tags.map((x) => String(x || "").trim()).filter(Boolean))]
          : [];
        wrongTagsMeta[qid] = { tags: cleanTags, ts: Number(win.ts) || 1 };
        if (cleanTags.length) wrongTags[qid] = cleanTags;
      }
    }

    // 个人笔记双向合并（文字按时间戳同步；本地压缩插图不因云端精简载荷丢失）
    const notes = {};
    const aN = a.notes || {};
    const bN = b.notes || {};
    for (const qid of new Set([...Object.keys(aN), ...Object.keys(bN)])) {
      const na = aN[qid];
      const nb = bN[qid];
      let win = null;
      if (na && !nb) win = na;
      else if (!na && nb) win = nb;
      else if (na && nb) win = (Number(nb.ts) || 0) > (Number(na.ts) || 0) ? nb : na;
      if (!win) continue;
      const text = String(win.text || "");
      // 图片优先取胜出方；若胜出方来自云端（未携带 imgs）且另一方本地有图且未清空，则保留本地图
      let imgs = Array.isArray(win.imgs) ? win.imgs.filter((u) => typeof u === "string" && u) : null;
      if (imgs === null) {
        const other = win === na ? nb : na;
        const otherImgs = (other && Array.isArray(other.imgs)) ? other.imgs.filter((u) => typeof u === "string" && u) : [];
        imgs = (win.cleared === true) ? [] : otherImgs;
      }
      const ts = Number(win.ts) || 1;
      if (text.trim() || imgs.length || win.cleared === true) {
        const rec = { text, ts };
        if (imgs.length) rec.imgs = imgs.slice(0, 2);
        if (win.cleared === true && !text.trim() && !imgs.length) rec.cleared = true;
        notes[qid] = rec;
      }
    }

    // 收藏夹双向合并（带取消收藏时间戳）
    const stars = {};
    const starsMeta = {};
    const aSM = a.starsMeta || {};
    const bSM = b.starsMeta || {};
    const aS = a.stars || {};
    const bS = b.stars || {};
    for (const qid of new Set([...Object.keys(aS), ...Object.keys(bS), ...Object.keys(aSM), ...Object.keys(bSM)])) {
      const ma = aSM[qid] || (aS[qid] ? { on: true, ts: 1 } : null);
      const mb = bSM[qid] || (bS[qid] ? { on: true, ts: 1 } : null);
      let win = null;
      if (ma && !mb) win = ma;
      else if (!ma && mb) win = mb;
      else if (ma && mb) win = (Number(mb.ts) || 0) > (Number(ma.ts) || 0) ? mb : ma;
      if (win) {
        starsMeta[qid] = { on: !!win.on, ts: Number(win.ts) || 1 };
        if (win.on) stars[qid] = true;
      }
    }

    // 闪卡掌握状态双向合并
    const fcKnown = {};
    const fcMeta = {};
    const aFM = a.fcMeta || {};
    const bFM = b.fcMeta || {};
    const aF = a.fcKnown || {};
    const bF = b.fcKnown || {};
    for (const idx of new Set([...Object.keys(aF), ...Object.keys(bF), ...Object.keys(aFM), ...Object.keys(bFM)])) {
      const ma = aFM[idx] || (aF[idx] ? { on: true, ts: 1 } : null);
      const mb = bFM[idx] || (bF[idx] ? { on: true, ts: 1 } : null);
      let win = null;
      if (ma && !mb) win = ma;
      else if (!ma && mb) win = mb;
      else if (ma && mb) win = (Number(mb.ts) || 0) > (Number(ma.ts) || 0) ? mb : ma;
      if (win) {
        fcMeta[idx] = { on: !!win.on, ts: Number(win.ts) || 1 };
        if (win.on) fcKnown[idx] = true;
      }
    }

    const aUp = Number(a.updatedAt) || 0;
    const bUp = Number(b.updatedAt) || 0;
    const streak = bUp > aUp
      ? (Number(b.streak) || 0)
      : (aUp > bUp ? (Number(a.streak) || 0) : Math.max(Number(a.streak) || 0, Number(b.streak) || 0));

    const out = {
      bankId,
      answers,
      wrongSet,
      wrongTags,
      wrongTagsMeta,
      notes,
      stars,
      starsMeta,
      fcKnown,
      fcMeta,
      deletedAnswersTs,
      streak,
      updatedAt: Math.max(aUp, bUp)
    };
    if (resetAt > 0) out.resetAt = resetAt;
    return out;
  }

  const DAILY_STATS_KEY = "sqs_daily_stats_v1";

  function todayStr() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${m}-${day}`;
  }

  function getTodayCount() {
    try {
      const rec = JSON.parse(localStorage.getItem(DAILY_STATS_KEY) || "null");
      if (rec && rec.date === todayStr()) return Number(rec.count) || 0;
    } catch (e) {}
    return 0;
  }

  function bumpTodayCount() {
    const today = todayStr();
    const cur = getTodayCount() + 1;
    try {
      localStorage.setItem(DAILY_STATS_KEY, JSON.stringify({ date: today, count: cur }));
    } catch (e) {}
    return cur;
  }

  const PUBLIC_CATALOG_KEY = "sqs_public_catalog_v1";

  function getCachedPublicCatalog() {
    try {
      const raw = localStorage.getItem(PUBLIC_CATALOG_KEY);
      if (raw) {
        const obj = JSON.parse(raw);
        if (obj && Array.isArray(obj.banks)) return obj;
      }
    } catch (e) {}
    return { version: "", banks: [] };
  }

  /**
   * 获取公共题库目录（banks/manifest.json），结果自动缓存到本机，首屏 0ms 秒读
   */
  async function fetchPublicCatalog() {
    if (!/^https?:$/i.test(location.protocol)) {
      return { version: "local", banks: [] };
    }
    try {
      const resp = await fetch("banks/manifest.json", { cache: "no-cache" });
      if (!resp.ok) return getCachedPublicCatalog();
      const manifest = await resp.json();
      const data = {
        version: manifest.version || "",
        categories: Array.isArray(manifest.categories) ? manifest.categories : [],
        banks: Array.isArray(manifest.banks) ? manifest.banks : []
      };
      try { localStorage.setItem(PUBLIC_CATALOG_KEY, JSON.stringify(data)); } catch (e) {}
      return data;
    } catch (e) {
      return getCachedPublicCatalog();
    }
  }

  /**
   * 按需领取单个公共题库（保留既有进度，不强塞无关科目）
   */
  async function claimPublicBank(bankId) {
    const catalog = await fetchPublicCatalog();
    const item = catalog.banks.find((x) => x.id === bankId);
    if (!item) throw new Error("未在公共题库目录中找到该科目");
    const rel = String(item.file || "").replace(/^\/+/, "");
    const urls = [rel];
    if (!/^https?:\/\//i.test(rel)) {
      urls.push("https://api.nuandeng.top/ota/" + rel);
      urls.push("https://duyu-cheng.github.io/sprint-quiz/" + rel);
    }
    let bankData = null;
    let lastStatus = 0;
    const expectedMin = Number(item.count) || 0;
    for (const u of urls) {
      try {
        const resp = await fetch(u, { cache: "no-cache" });
        if (resp && resp.ok) {
          const parsed = await resp.json();
          if (parsed && Array.isArray(parsed.questions)) {
            if (!bankData || parsed.questions.length > (bankData.questions || []).length) {
              bankData = parsed;
            }
            if (!expectedMin || parsed.questions.length >= expectedMin) break;
          }
        } else if (resp) {
          lastStatus = resp.status;
        }
      } catch (e) {}
    }
    if (!bankData) throw new Error("拉取题库文件失败（HTTP " + (lastStatus || "网络异常") + "）");
    bankData.isOfficial = true;
    bankData.officialOrder = item.order || 99;
    bankData.officialVersion = catalog.version;
    const delSet = getDeletedOfficialSet();
    if (delSet.has(bankId)) {
      delSet.delete(bankId);
      saveDeletedOfficialSet(delSet);
    }
    await saveBank(bankData);
    return bankData;
  }

  /**
   * 一键领取全部公共题库（仅当用户主动触发时调用）
   */
  async function syncOfficialBanks(forceRestore) {
    const catalog = await fetchPublicCatalog();
    if (forceRestore) saveDeletedOfficialSet(new Set());
    let synced = 0;
    for (const item of catalog.banks) {
      try {
        await claimPublicBank(item.id);
        synced++;
      } catch (e) {
        console.warn("Official bank fetch failed:", item.file, e);
      }
    }
    return { synced, total: catalog.banks.length };
  }

  /**
   * v4.0 题库方案 1：默认不再强塞 4 科，保持新用户首页 100% 干净；
   * 已有本地题库的老用户数据全部完好保留。
   */
  async function ensureSeedData() {
    // 清理旧版 10 题占位演示库（如果用户还有的话，保留真实题库）
    return true;
  }

  // ========= v4.5 全量数据备份与一键恢复 =========
  async function getAllProgress() {
    const list = await txStore(STORE_PROGRESS, "readonly", (s) => s.getAll());
    return list || [];
  }

  function getDailyStatsRaw() {
    try {
      return JSON.parse(localStorage.getItem(DAILY_STATS_KEY) || "null");
    } catch (e) {
      return null;
    }
  }

  function saveDailyStatsRaw(rec) {
    try {
      if (rec && rec.date) {
        localStorage.setItem(DAILY_STATS_KEY, JSON.stringify({ date: rec.date, count: Number(rec.count) || 0 }));
      }
    } catch (e) {}
  }

  async function getBackupSummary() {
    const bankList = await listBanks();
    const progList = await getAllProgress();
    const progMap = new Map(progList.map((p) => [p.bankId, p]));
    let totalQuestions = 0;
    let totalFlashcards = 0;
    let totalDone = 0;
    let totalWrong = 0;
    let totalStars = 0;
    for (const b of bankList) {
      totalQuestions += (b.questions || []).length;
      totalFlashcards += (b.flashcards || []).length;
      const p = progMap.get(b.id);
      if (p) {
        totalDone += Object.keys(p.answers || {}).length;
        totalWrong += Object.keys(p.wrongSet || {}).length;
        totalStars += Object.keys(p.stars || {}).length;
      }
    }
    return {
      bankCount: bankList.length,
      totalQuestions,
      totalFlashcards,
      totalDone,
      totalWrong,
      totalStars
    };
  }

  async function exportFullBackup(opts) {
    const options = opts || {};
    const bankList = await listBanks();
    const progList = await getAllProgress();
    const summary = await getBackupSummary();
    const data = {
      banks: bankList,
      progressList: progList,
      prefs: getPrefs(),
      dailyStats: getDailyStatsRaw(),
      deletedOfficial: [...getDeletedOfficialSet()]
    };
    if (options.includeApiKey) {
      data.aiConfig = getAIConfig();
    }
    return {
      format: "nuandeng-full-backup",
      schemaVersion: "1.0",
      appVersion: "4.7",
      exportedAt: new Date().toISOString(),
      includesApiKey: !!options.includeApiKey,
      summary,
      data
    };
  }

  function parseBackupPayload(input) {
    let obj = input;
    if (typeof input === "string") {
      try {
        obj = JSON.parse(input);
      } catch (e) {
        throw new Error("备份文件不是有效的 JSON 格式");
      }
    }
    if (!obj || typeof obj !== "object") {
      throw new Error("备份文件内容为空或损坏");
    }
    if (obj.format !== "nuandeng-full-backup" || !obj.data || !Array.isArray(obj.data.banks)) {
      if (Array.isArray(obj.questions)) {
        throw new Error("这是单个题库 JSON，请前往「题库 → + 导入题库」导入；全量恢复请选择「暖灯全量数据备份-*.json」");
      }
      throw new Error("无法识别为暖灯全量备份文件，请确认选择了正确的 .json 备份");
    }
    return obj;
  }

  async function importFullBackup(rawInput, mode) {
    const payload = parseBackupPayload(rawInput);
    const restoreMode = mode === "replace" ? "replace" : "merge";
    const data = payload.data;
    const bankList = Array.isArray(data.banks) ? data.banks : [];
    const progList = Array.isArray(data.progressList) ? data.progressList : [];

    if (restoreMode === "replace") {
      await txStore(STORE_BANKS, "readwrite", (s) => s.clear());
      await txStore(STORE_PROGRESS, "readwrite", (s) => s.clear());
    }

    let banksRestored = 0;
    let totalQuestions = 0;
    const restoredBankIds = new Set();
    for (const b of bankList) {
      if (!b || !b.id) continue;
      await txStore(STORE_BANKS, "readwrite", (s) => s.put(b));
      restoredBankIds.add(b.id);
      banksRestored++;
      totalQuestions += Array.isArray(b.questions) ? b.questions.length : 0;
    }

    let progressRestored = 0;
    for (const p of progList) {
      if (!p || !p.bankId) continue;
      if (restoreMode === "replace") {
        await txStore(STORE_PROGRESS, "readwrite", (s) => s.put(p));
      } else {
        const cur = await getProgress(p.bankId);
        const merged = mergeProgressObjects(cur, p);
        merged.bankId = p.bankId;
        await txStore(STORE_PROGRESS, "readwrite", (s) => s.put(merged));
      }
      progressRestored++;
    }

    if (data.prefs && typeof data.prefs === "object") {
      if (restoreMode === "replace") {
        savePrefs(data.prefs);
      } else {
        savePrefs(Object.assign({}, getPrefs(), data.prefs));
      }
    }

    if (data.dailyStats && data.dailyStats.date === todayStr()) {
      const curCnt = getTodayCount();
      const bakCnt = Number(data.dailyStats.count) || 0;
      const nextCnt = restoreMode === "replace" ? bakCnt : Math.max(curCnt, bakCnt);
      try {
        localStorage.setItem(DAILY_STATS_KEY, JSON.stringify({ date: todayStr(), count: nextCnt }));
      } catch (e) {}
    }

    if (restoreMode === "replace") {
      saveDeletedOfficialSet(new Set(Array.isArray(data.deletedOfficial) ? data.deletedOfficial : []));
    } else {
      const delSet = getDeletedOfficialSet();
      restoredBankIds.forEach((id) => delSet.delete(id));
      saveDeletedOfficialSet(delSet);
    }

    let aiRestored = false;
    if (data.aiConfig && typeof data.aiConfig === "object") {
      const curAi = getAIConfig();
      const curHasAny = !!(curAi.apiKey || curAi.redeemCode);
      if (restoreMode === "replace" || !curHasAny) {
        saveAIConfig(data.aiConfig);
        aiRestored = true;
      }
    }

    return { banksRestored, progressRestored, totalQuestions, aiRestored };
  }

  global.AppStore = {
    genId,
    getDeviceId,
    getPrefs,
    savePrefs,
    getAIConfig,
    saveAIConfig,
    updateRedeemMeta,
    getTodayCount,
    bumpTodayCount,
    listBanks,
    getBank,
    saveBank,
    putBankRaw,
    deleteBank,
    deleteBankRaw,
    getDeletedBanksMap,
    saveDeletedBanksMap,
    getDeletedOfficialSet,
    saveDeletedOfficialSet,
    getProgress,
    saveProgress,
    mergeProgressObjects,
    getAllProgress,
    getDailyStatsRaw,
    saveDailyStatsRaw,
    getBackupSummary,
    exportFullBackup,
    parseBackupPayload,
    importFullBackup,
    getCachedPublicCatalog,
    fetchPublicCatalog,
    claimPublicBank,
    syncOfficialBanks,
    ensureSeedData,
    createDemoBank
  };
})(window);
