/**
 * parser.js - 万能大学生题库多格式解析引擎
 * 支持：Word(.docx含表格), Excel(.xlsx/.xls/.csv), PDF(.pdf按行重构+扫描件检测),
 *       TXT/Markdown(.txt/.md), JSON(.json), 诊断学模板HTML(.html), 以及直接粘贴文本。
 * 题型支持：单选(single/case/b1)、多选(multi)、判断(judge)、填空(blank)、简答/名词解释(short)。
 */
(function (global) {
  // 按需懒加载大体积解析库（首屏零负担，导题时秒拉并由 SW 永久缓存）
  const _vendorPromises = {};
  function loadScriptOnce(src) {
    if (_vendorPromises[src]) return _vendorPromises[src];
    if (typeof document === "undefined") {
      return Promise.reject(new Error("当前环境无法动态加载脚本：" + src));
    }
    _vendorPromises[src] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        delete _vendorPromises[src];
        reject(new Error("加载解析组件失败，请检查网络后重试：" + src));
      };
      document.head.appendChild(s);
    });
    return _vendorPromises[src];
  }

  async function ensureVendorLib(kind) {
    if (kind === "xlsx") {
      if (!global.XLSX) await loadScriptOnce("vendor/xlsx.full.min.js");
      if (!global.XLSX) throw new Error("未加载 Excel / Word 解析库 (xlsx.full.min.js)");
      return global.XLSX;
    }
    if (kind === "mammoth") {
      if (!global.mammoth) await loadScriptOnce("vendor/mammoth.browser.min.js");
      if (!global.mammoth) throw new Error("未加载 Word 解析库 (mammoth.browser.min.js)");
      return global.mammoth;
    }
    if (kind === "pdf") {
      if (!global.pdfjsLib) await loadScriptOnce("vendor/pdf.min.js");
      if (!global.pdfjsLib) throw new Error("未加载 PDF 解析库 (pdf.min.js)");
      if (!global.pdfjsLib.GlobalWorkerOptions.workerSrc) {
        global.pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
      }
      return global.pdfjsLib;
    }
  }

  const TYPE_LABELS = {
    single: "单选题",
    multi: "多选题",
    judge: "判断题",
    blank: "填空题",
    short: "简答题",
    case: "病例题",
    b1: "配伍题"
  };

  function normalizeFullWidth(str) {
    if (!str) return "";
    return String(str)
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/\u00A0/g, " ")
      .replace(/．/g, ".")
      .replace(/[Ａ-Ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 65248))
      .replace(/[ａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 65248))
      .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 65248));
  }

  function cleanStr(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function normalizeStemForDup(stem) {
    return String(stem || "")
      .replace(/[\s\p{P}\p{S}_（）()【】\[\]]+/gu, "")
      .toLowerCase();
  }

  // 识别题型关键词
  function detectTypeFromLabel(label) {
    const t = String(label || "").toLowerCase();
    if (!t) return null;
    if (/多选|多项|x型|不定项|multi/i.test(t)) return "multi";
    if (/判断|是非|对错|正误|judge|true|false/i.test(t)) return "judge";
    if (/填空|补全|blank|fill/i.test(t)) return "blank";
    if (/简答|名词解释|论述|问答|主观|病例分析|计算题|材料分析|辨析|short|essay/i.test(t)) return "short";
    if (/b1|配伍|共用备选/i.test(t)) return "b1";
    if (/a3|a4|共用题干|病例/i.test(t)) return "case";
    if (/单选|单项|a1|a2|选择|single|choice/i.test(t)) return "single";
    return null;
  }

  function normalizeJudgeAns(raw) {
    const s = String(raw || "").trim().toUpperCase();
    if (/^(对|正确|是|√|✓|✔|T|TRUE|Y|YES|A)$/i.test(s)) return "A";
    if (/^(错|错误|否|×|✕|✗|✘|F|FALSE|N|NO|B)$/i.test(s)) return "B";
    return "";
  }

  function normalizeChoiceAns(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    // 1. 纯括号包裹的答案，如 "(E)" / "【ABC】"
    const wrappedM = s.match(/^[（(\[【]\s*([A-F](?:[\s,，、;；]*[A-F])*)\s*[）)\]】]/i);
    if (wrappedM) {
      const letters = wrappedM[1].toUpperCase().match(/[A-F]/g);
      if (letters) return [...new Set(letters)].sort().join("");
    }
    // 2. 先剥离括号内补充说明（如 "E (CD28)" / "B (CD3)" / "A (BCR)" / "A (CD4/CD8)"），防止把专业缩写误当成多选字母
    const noParen = s.replace(/[（(\[【][^）)\]】]*[）)\]】]/g, " ").trim();
    // 3. 优先提取行首选项字母串（如 "E" / "ABDE" / "A、B、C" / "C:选项正文"）
    const leadM = noParen.match(/^([A-F](?:[\s,，、;；]*[A-F])*)(?=$|[\s:：\.、，,;；\-\u4e00-\u9fa5])/i);
    if (leadM) {
      const letters = leadM[1].toUpperCase().match(/[A-F]/g);
      if (letters) return [...new Set(letters)].sort().join("");
    }
    // 4. 兜底：仅抓取独立出现的选项字母块（绝不从 CD28 / BCR / HBV / IgA 等英文词中误扣字母）
    const isolated = noParen.match(/(?:^|[^A-Za-z0-9])([A-F]{1,6})(?=$|[^A-Za-z0-9])/gi);
    if (isolated) {
      const picked = isolated
        .map((tok) => tok.replace(/[^A-Fa-f]/g, "").toUpperCase())
        .filter(Boolean)
        .join("");
      if (picked) return [...new Set(picked.split(""))].sort().join("");
    }
    return "";
  }

  function finalizeQuestion(q, idx) {
    const opts = Array.isArray(q.opts) ? q.opts.map((o) => String(o || "").trim()).filter(Boolean) : [];
    let type = q.type || detectTypeFromLabel(q.typeLabel) || "";
    let ans = String(q.ans || "").trim();

    // 规范选项前缀 A. B. C.
    const cleanOpts = opts.map((o, i) => {
      const L = String.fromCharCode(65 + i);
      const stripped = o.replace(/^[A-Z][\.．、\)\）\s]\s*/i, "").trim();
      return `${L}. ${stripped}`;
    });

    // 自动推断题型
    const judgeNorm = normalizeJudgeAns(ans);
    if (type === "judge" || (!cleanOpts.length && judgeNorm && /^(对|错|正确|错误|√|×|✓|✗|T|F|TRUE|FALSE)$/i.test(ans))) {
      type = "judge";
      ans = judgeNorm || ans;
    } else if (cleanOpts.length === 2 && /正确|对|√/.test(cleanOpts[0]) && /错误|错|×/.test(cleanOpts[1])) {
      type = "judge";
      ans = judgeNorm || normalizeChoiceAns(ans);
    } else if (cleanOpts.length >= 2) {
      const cAns = normalizeChoiceAns(ans);
      if (cAns) ans = cAns;
      if (!type || type === "single" || type === "case" || type === "b1") {
        if (ans.length >= 2) type = "multi";
        else if (!type) type = "single";
      }
      if (type === "multi" && cAns) ans = cAns;
    } else {
      // 无选项：判断是填空还是简答
      if (!type || type === "single" || type === "multi") {
        const hasBlankSlot = /_{2,}|（\s*）|\(\s*\)|【\s*】/.test(q.stem || "");
        if (hasBlankSlot && ans.length <= 80 && !/\n/.test(ans)) {
          type = "blank";
        } else {
          type = "short";
        }
      }
    }

    let finalOpts = cleanOpts;
    if (type === "judge") {
      finalOpts = ["A. 正确（√）", "B. 错误（×）"];
      if (ans && !["A", "B"].includes(ans)) {
        const jn = normalizeJudgeAns(ans);
        if (jn) ans = jn;
      }
    } else if (type === "blank" || type === "short") {
      finalOpts = [];
      if (type === "blank" && ans) {
        // 清理学习通填空题前缀 "第一空：；脾经；第二空：；肝经" -> "脾经；肝经"
        const cleanedBlank = ans
          .replace(/第[一二三四五六七八九十\d]+空\s*[:：]\s*[;；]?\s*/g, "")
          .replace(/[;；]{2,}/g, "；")
          .replace(/^[;；\s]+|[;；\s]+$/g, "");
        if (cleanedBlank) ans = cleanedBlank;
      }
    }

    const typeLabel = q.typeLabel || TYPE_LABELS[type] || "单选题";

    return {
      id: q.id || ("q_" + (idx + 1)),
      num: q.num || (idx + 1),
      set: q.set || "导入题库",
      type,
      typeLabel,
      day: Number(q.day) || 1,
      chapter: cleanStr(q.chapter) || "综合章节",
      topic: cleanStr(q.topic) || "",
      shared: String(q.shared || "").trim(),
      b1: String(q.b1 || "").trim(),
      stem: String(q.stem || "").trim(),
      opts: finalOpts,
      ans,
      origExp: /^(暂无解析|无解析|暂无|无)$/i.test(String(q.origExp || "").trim()) ? "" : String(q.origExp || "").trim(),
      cue: String(q.cue || "").trim(),
      tip: String(q.tip || "").trim(),
      warn: String(q.warn || "").trim(),
      qImg: String(q.qImg || "").trim(),
      solImg: String(q.solImg || "").trim(),
      dup: false,
      isSupp: !!q.isSupp
    };
  }

  // 标记重复题 + 分配默认 N 天冲刺路线
  function postProcessQuestions(questions, targetDays) {
    const seen = new Set();
    const cleaned = [];
    for (let i = 0; i < questions.length; i++) {
      const fq = finalizeQuestion(questions[i], i);
      if (!fq.stem) continue;
      const key = normalizeStemForDup(fq.stem);
      if (key.length >= 6 && seen.has(key)) {
        fq.dup = true;
      } else if (key.length >= 6) {
        seen.add(key);
      }
      fq.num = cleaned.length + 1;
      if (!fq.id || fq.id.startsWith("q_")) fq.id = "q_" + fq.num;
      cleaned.push(fq);
    }

    const days = Math.max(1, Math.min(14, Number(targetDays) || 7));
    const hasCustomDays = cleaned.some((q) => q.day > 1);
    if (!hasCustomDays && cleaned.length > 0) {
      // 按章节聚集后均分到前 (days - 1) 天，最后 1 天留给错题+模拟（若 days>=3）
      const studyDays = days >= 3 ? days - 1 : days;
      const perDay = Math.max(1, Math.ceil(cleaned.length / studyDays));
      cleaned.forEach((q, idx) => {
        q.day = Math.min(studyDays, Math.floor(idx / perDay) + 1);
      });
    }
    return cleaned;
  }

  function generateBasicPlan(questions, targetDays) {
    const days = Math.max(1, Math.min(14, Number(targetDays) || 7));
    const maxQDay = questions.reduce((m, q) => Math.max(m, q.day || 1), 1);
    const totalDays = Math.max(days, maxQDay);
    const plan = [];

    for (let d = 1; d <= totalDays; d++) {
      const dayQs = questions.filter((q) => q.day === d);
      if (dayQs.length > 0) {
        const chaps = [...new Set(dayQs.map((q) => q.chapter))];
        const types = [...new Set(dayQs.map((q) => q.typeLabel))];
        const title = chaps.length <= 2 ? chaps.join(" & ") : `${chaps[0]} 等 ${chaps.length} 模块`;
        plan.push({
          day: d,
          title,
          focus: `本天共 ${dayQs.length} 题 · 含 ${types.slice(0, 3).join(" / ")}`,
          tips: [
            `建议先顺序刷完今日 ${dayQs.length} 题，卡壳题顺手点「☆ 标难」`,
            `做完后立刻切到「仅看错题」清零本天红题（也可点「✨ AI 一键满血加工」生成精准冲刺策略）`
          ]
        });
      } else if (d === totalDays) {
        plan.push({
          day: d,
          title: "全库错题清零 & 随机模考",
          focus: "考前终极检验，集中攻克红区与收藏难题",
          tips: [
            "优先把「📕 错题统计」里的待消灭错题全部清零",
            "开启全库随机乱序模考检验真实正确率，考前只翻「⚡ 题眼闪卡」"
          ]
        });
      } else {
        plan.push({
          day: d,
          title: "阶段复盘与错题扫尾",
          focus: "查漏补缺，强化高频易混考点",
          tips: ["回刷前几天标难和做错的题目", "把高频错点整理或用 AI 生成题眼闪卡背诵"]
        });
      }
    }
    return plan;
  }

  // 从行内题干提取嵌入括号里的答案，如 "下列说法正确的是（ C ）" 或 "(ABCD)" 或 "(√)"
  function extractInlineAnswer(stem, typeHint) {
    let ans = "";
    let newStem = stem;
    // 匹配括号内的纯选项字母或判断符号
    const m = stem.match(/[（(]\s*([A-F]{1,6}|[√×✓✗✔✘对错]|正确|错误)\s*[）)]/);
    if (m) {
      const raw = m[1].trim();
      const isJudgeSym = /^[√×✓✗✔✘对错]|^(正确|错误)$/.test(raw);
      if (isJudgeSym || typeHint !== "blank") {
        ans = raw;
        newStem = stem.replace(m[0], "（   ）");
      }
    }
    return { stem: newStem, ans };
  }

  // 将同一行里的多个选项拆开，如 "A. 心脏  B. 肺部  C. 肝脏  D. 肾脏"
  function splitInlineOptions(line) {
    // 检查是否包含至少一个 A-F 选项头
    const re = /(?:^|\s{1,})([A-F])[\.、\)\）]\s*/g;
    const matches = [];
    let m;
    while ((m = re.exec(line)) !== null) {
      matches.push({ letter: m[1], index: m.index, len: m[0].length });
    }
    if (!matches.length) return null;
    // 确保是按字母顺序开头（比如 A 开头，或接着上一个选项）
    const out = [];
    for (let i = 0; i < matches.length; i++) {
      const start = matches[i].index + matches[i].len;
      const end = i + 1 < matches.length ? matches[i + 1].index : line.length;
      const text = line.slice(start, end).trim();
      out.push({ letter: matches[i].letter, text });
    }
    return out;
  }

  // 解析文末/章节末的集中答案区（如 "1.A 2.BC 3.D" 或 "1-5: ABCDA"）
  function extractTrailingAnswerMap(text) {
    const map = {};
    // 找最后的"参考答案/答案汇总/标准答案"块
    const idx = text.search(/\n\s*(?:【?\s*(?:参考答案|标准答案|答案汇总|答案与解析|试题答案)\s*】?)\s*(?:\n|$)/);
    if (idx < 0) return { bodyText: text, ansMap: map };
    // 只在文档后半段才视为集中答案区
    if (idx < text.length * 0.35) return { bodyText: text, ansMap: map };

    const tail = text.slice(idx);
    // 模式 1: "1-5 ABCDA" / "1~5: A B C D A"
    const rangeRe = /(\d+)\s*[-~～]\s*(\d+)\s*[:：\.、\s]\s*([A-F√×对错\s]{2,20})/g;
    let rm;
    while ((rm = rangeRe.exec(tail)) !== null) {
      const s = parseInt(rm[1], 10);
      const e = parseInt(rm[2], 10);
      const chars = rm[3].replace(/\s+/g, "").split("");
      if (e - s + 1 === chars.length) {
        chars.forEach((c, k) => { map[s + k] = c; });
      }
    }
    // 模式 2: "1. A" / "1、ABCD" / "(1) 对"
    const itemRe = /(?:^|[\s，,;；])[(（]?(\d{1,4})[)）]?[\.、:：\s]\s*([A-F]{1,6}|[√×✓✗对错]|正确|错误)(?=[\s，,;；]|$)/g;
    let im;
    while ((im = itemRe.exec(tail)) !== null) {
      const n = parseInt(im[1], 10);
      if (!map[n]) map[n] = im[2].trim();
    }

    if (Object.keys(map).length >= 3) {
      return { bodyText: text.slice(0, idx), ansMap: map };
    }
    return { bodyText: text, ansMap: {} };
  }

  /**
   * 强力纯文本题库解析器（支持单选/多选/判断/填空/简答/共用题干/文末答案回填）
   */
  function parsePlainText(rawText, options) {
    const opts = options || {};
    const text = normalizeFullWidth(rawText);
    const { bodyText, ansMap } = extractTrailingAnswerMap(text);
    const lines = bodyText
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^[•·●○▪▫■□]+$/.test(l));

    const questions = [];
    let currentChapter = opts.defaultChapter || "综合章节";
    let currentTypeHint = null;
    let currentTypeLabel = "";
    let currentShared = "";
    let cur = null;
    let lastOrigNum = 0;
    let readingField = "stem"; // stem | opts | ans | exp | meta_skip | my_ans_skip

    function pushCurrent() {
      if (!cur) return;
      // 如果题干里有行内括号答案且还没拿到答案，尝试提取
      if (!cur.ans && cur.stem) {
        const inline = extractInlineAnswer(cur.stem, cur.type);
        if (inline.ans) {
          cur.stem = inline.stem;
          cur.ans = inline.ans;
        }
      }
      // 如果还没答案，查文末答案映射
      if (!cur.ans && cur.origNum && ansMap[cur.origNum]) {
        cur.ans = ansMap[cur.origNum];
      }
      // 如果无教师公布标准答案，但存在「我的作答：X」，自动作为参考答案回填并标注提醒
      if (!cur.ans && cur._myAnsFallback) {
        cur.ans = cur._myAnsFallback;
        cur.warn = cur.warn || "原卷仅显示「我的作答」未公布标准答案，已暂填为参考答案，刷题时请留意核对。";
      }
      delete cur._myAnsFallback;
      if (cur.stem && cur.stem.length >= 2) {
        questions.push(cur);
      }
      cur = null;
      readingField = "stem";
    }

    // 过滤 PDF 页眉页脚与学习通/超星/Word 表单导出噪音行
    const pageNoiseRe = /^(?:.{0,30}第\s*\d+\s*页\s*(?:[\/／]\s*)?(?:共\s*\d+\s*页)?|[-—–]\s*\d+\s*[-—–]|Page\s*\d+(?:\s*of\s*\d+)?|\d+(?:\.\d+)?\s*分|AI\s*(?:讲解|解析|答疑)|智能分析|未提交|已提交|窗体顶端|窗体底端|学习通(?:作业|考试|章节检测).{0,20}汇总|共\s*\d+\s*份\s*[·•\-—].*|题量\s*[:：]\s*\d+.*|作答时间\s*[:：].*|最终成绩.*|本次成绩.*|查看作答记录.*)$/i;
    // 学习通作业头部标识（上一行通常是章节名）
    const cxMetaHeaderRe = /^题量\s*[:：]\s*\d+/;
    // 知识点块头（学习通每题答案下方附带的知识点标签，避免污染答案或下一题）
    const kpHeaderRe = /^【?\s*知识点\s*】?\s*[:：]?/;
    // 章节标题模式（兼容 "导论练习题" / "绪论" / "第一章练习题" 等）
    const chapterRe = /^(?:第[一二三四五六七八九十百\d]+[章节篇单元讲部分]|Chapter\s*\d+|模块[一二三四五六七八九十\d]+|专题[一二三四五六七八九十\d]+|(?:导论|绪论|总论|前言)\s*(?:练习题|习题|试题|测试)?)\s*[:：、.\s]*(.*)$/i;
    // 大题型标题模式，如 "一、单项选择题" / "一 . 单选题（共14题，70分）" / "（二）多选题" / "【判断题】"
    const sectionTypeRe = /^(?:[一二三四五六七八九十]+\s*[、.．\s]\s*|[(（][一二三四五六七八九十\d]+[)）]\s*|【)?\s*(单项选择|单选题|多项选择|多选题|不定项选择|判断题|是非题|填空题|简答题|名词解释|论述题|问答题|病例分析题?|计算题|A1型题|A2型题|A3\/?A4型题|B1型题)(?:】|\s*[\(（].*[\)）]|\s*$)/i;
    // 共用题干提示
    const sharedHintRe = /^(?:[(（]?\s*\d+\s*[-~～至]\s*\d+\s*题\s*共用(?:题干|病例|备选答案)[)）]?|共用(?:题干|病例)[:：]?)(.*)$/;
    // 题号开头：1. / 1、 / (1) / （1） / 【1】 / 第1题 / 甚至允许 "6 3." 轻微空格错位或仅题号换行
    const qStartRe = /^(?:第\s*(\d{1,4})\s*题[\.、:：\s]*|[(（【](\d{1,4})[)）】][\.、\s]*|(\d{1,4})\s*[\.、\)）]\s*)(.*)$/;
    // 答案行（兼容学习通多选 "我的答案:ABD:xx; yy;正确答案:ABD:xx; yy;" / 跨行后的 "...;正确答案:C:...;" / 理科 "解："）
    const ansLineRe = /^(?:[;；:：、\s]*)(?:我的(?:答案|作答)\s*[:：].*?)?(?:【?\s*(?:参考答案|标准答案|正确答案|答案|答|解|解答|Answer)\s*】?)\s*[:：]\s*(.*)$/i;
    const ansLineLooseRe = /^(?:【\s*(?:参考答案|标准答案|正确答案|答案)\s*】)\s*(.*)$/i;
    const cxWrappedAnsRe = /(?:^|[;；\s])(?:正确答案|参考答案|标准答案)\s*[:：]\s*(.*)$/i;
    const cxMyAnsOnlyRe = /^我的(?:答案|作答)\s*[:：]\s*(.*)$/;
    // 解析行
    const expLineRe = /^(?:【?\s*(?:答案解析|试题解析|名师解析|解析|详解|分析|Explanation)\s*】?)\s*[:：]?\s*(.*)$/i;
    // 题眼/秒选行（如果导入的是已经带题眼的文本）
    const cueLineRe = /^(?:🎯\s*)?(?:【?\s*题眼\s*】?)\s*[:：]\s*(.+)$/;
    const tipLineRe = /^(?:💡\s*)?(?:【?\s*(?:秒选|口诀|速记)\s*】?)\s*[:：]\s*(.+)$/;
    // 答案后的括号注释行（如 "（注：该题各选项后半部分在视频中被截断...）"）
    const noteLineRe = /^[（(\[【]?\s*(?:注|说明|提示|备注)\s*[:：]/;

    const headingSet = opts.headingSet instanceof Set ? opts.headingSet : new Set();

    function stripBullet(s) {
      return String(s || "").replace(/^[•·●○▪▫■□\-\*]+\s*/, "");
    }

    function isOptionALine(s) {
      return /^A[\.、\)\）]\s*\S/.test(stripBullet(s));
    }

    function isAnyOptionLine(s) {
      return /^[A-F][\.、\)\）]\s*\S/.test(stripBullet(s));
    }

    function looksLikeChapterHeading(s) {
      const t = String(s || "").trim();
      if (t.length < 2 || t.length > 24) return false;
      if (/[？?。；;!！:：,，|｜]/.test(t)) return false;
      if (/_{2,}|[（(]\s*[）)]|【\s*】/.test(t)) return false;
      if (/共\s*\d+\s*[题份]|仅教师公布|依据原题|含参考答案|原文整理|答案速查表|参考答案表|标准答案表|答案汇总/.test(t)) return false;
      if (/(?:是|有|为|指|包括|称为|属于|除外|有关|无关|下列|关于|哪项|哪种|哪些|叙述|描述|特点|区别|作用|原因|功能|错误|正确)$/.test(t)) return false;
      if (/^(?:下列|关于|有关|哪项|哪种|哪些|下述|以下|属于|不属于|下列哪)/.test(t)) return false;
      if (isAnyOptionLine(t) || noteLineRe.test(t) || ansLineRe.test(t) || ansLineLooseRe.test(t)) return false;
      return true;
    }

    function startNewQuestion(origNum, restText) {
      pushCurrent();
      let qType = currentTypeHint;
      let qTypeLabel = currentTypeLabel;
      let cleanRest = String(restText || "").trim();
      const tagM = cleanRest.match(/^[【\[\(（]\s*(单选|多选|判断|填空|简答|名词解释|论述|不定项|A1|A2|A3|A4|B1)题?(?:\s*[,，、;；\s]\s*[^】\]\)）]{1,24})?\s*[】\]\)）]\s*(.*)$/);
      if (tagM) {
        qType = detectTypeFromLabel(tagM[1]);
        qTypeLabel = tagM[1].endsWith("题") || tagM[1] === "名词解释" ? tagM[1] : tagM[1] + "题";
        cleanRest = tagM[2];
      }
      if (origNum > 0) lastOrigNum = origNum;
      cur = {
        origNum: origNum || 0,
        set: opts.setName || "导入题库",
        type: qType,
        typeLabel: qTypeLabel,
        chapter: currentChapter,
        shared: currentShared,
        b1: "",
        stem: cleanRest,
        opts: [],
        ans: "",
        origExp: "",
        cue: "",
        tip: "",
        warn: ""
      };
      readingField = "stem";
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const nextLine = lines[i + 1] || "";
      const next2Line = lines[i + 2] || "";

      // 0.0 学习通/超星章节头识别：紧邻 "题量: xx" 或汇总插件 "1. 学生学习页面\n单选题" 上方的短标题行
      if (cxMetaHeaderRe.test(nextLine) && line.length >= 2 && line.length <= 36 && !pageNoiseRe.test(line) && !ansLineRe.test(line)) {
        pushCurrent();
        currentChapter = stripBullet(line).replace(/^#+\s*/, "").trim();
        currentShared = "";
        continue;
      }
      // 0.0b 学习通汇总导出插件分段标题：如 "1. 学生学习页面" / "2. 课后作业"（紧邻题型标题行，绝不当成简答题）
      const cxGroupM = line.match(/^(\d{1,3})\s*[\.、\)）]\s*(.{2,36})$/);
      if (cxGroupM) {
        const grpNum = cxGroupM[1];
        const grpTitle = cxGroupM[2].trim();
        const isGenericPageTitle = /^(?:学生学习页面|章节检测|作业详情|课程作业|课后作业|在线作业|随堂测验|单元测试)$/.test(grpTitle);
        const followedByTypeHeader = sectionTypeRe.test(nextLine) && !/[？?。]|_{2,}|[（(]\s*[）)]/.test(grpTitle) && !isOptionALine(nextLine);
        if (isGenericPageTitle || followedByTypeHeader) {
          pushCurrent();
          currentChapter = isGenericPageTitle ? `第 ${grpNum} 份作业` : `${grpNum}. ${grpTitle}`;
          currentShared = "";
          continue;
        }
      }

      // 0. 忽略页眉页脚与学习通表单噪音行
      if (pageNoiseRe.test(line)) continue;

      // 0.5 知识点块头（跳过后续知识点标签行，避免污染答案/解析）
      if (cur && kpHeaderRe.test(line)) {
        readingField = "meta_skip";
        continue;
      }

      // 1. 显式章节标题
      if (chapterRe.test(line) && line.length <= 45) {
        pushCurrent();
        currentChapter = line.replace(/^#+\s*/, "").trim();
        currentShared = "";
        continue;
      }

      // 2. 大题型标题
      const stMatch = line.match(sectionTypeRe);
      if (stMatch && line.length <= 40) {
        pushCurrent();
        const rawLabel = stMatch[1];
        currentTypeHint = detectTypeFromLabel(rawLabel);
        currentTypeLabel = rawLabel.endsWith("题") || rawLabel === "名词解释" ? rawLabel : rawLabel + "题";
        currentShared = "";
        continue;
      }

      // 3. 共用题干/病例
      const shMatch = line.match(sharedHintRe);
      if (shMatch) {
        pushCurrent();
        currentShared = (shMatch[1] || "").trim() || line;
        continue;
      }

      // 4. 显式答案行（兼容学习通 "正确答案:ABC:选项文字;" / 跨行 "我的答案:...\n...;正确答案:ABC:..." / "答案：E (CD28)" / 同行 "答案：C 解析：..."）
      let aMatch = line.match(ansLineRe) || line.match(ansLineLooseRe);
      if (!aMatch && cur && readingField === "my_ans_skip") {
        aMatch = line.match(cxWrappedAnsRe);
      }
      if (aMatch && cur) {
        const val = aMatch[1].trim();
        const inlineExpSplit = val.split(/\s*(?:【?\s*(?:答案解析|解析|详解)\s*】?)\s*[:：]\s*/);
        let rawAns = inlineExpSplit[0].trim();
        // 学习通格式 "C:是科学的世界观;" / "A. 由中间向两侧" / "ABC:选项1; 选项2;" -> 只提取前导纯选项字母
        const cxChoiceM = rawAns.match(/^([A-F]{1,6})\s*[:：\.．、]/i);
        if (cxChoiceM && cur.opts.length >= 2) {
          rawAns = cxChoiceM[1].toUpperCase();
        }
        // 容错：若当前题已有答案且紧跟着又出现一条独立“答案：X”行（原文档漏放上一题答案并堆叠到下一题后）
        if (cur.ans && cur.opts.length >= 2 && questions.length > 0 && !questions[questions.length - 1].ans) {
          questions[questions.length - 1].ans = rawAns;
          questions[questions.length - 1].warn = questions[questions.length - 1].warn || "原文档相邻两题答案行合并排在一起，已自动回填，刷题时建议核对。";
        } else {
          cur.ans = rawAns;
        }
        if (inlineExpSplit[1]) {
          cur.origExp = (cur.origExp ? cur.origExp + "\n" : "") + inlineExpSplit[1].trim();
          readingField = "exp";
        } else {
          readingField = "ans";
        }
        continue;
      }

      // 4.5 学习通跨行 "我的答案:..." 或未公布标答时的 "我的作答:A"（截断选项防污染，无标答时留作兜底参考）
      const myAnsM = cur ? line.match(cxMyAnsOnlyRe) : null;
      if (myAnsM && cur) {
        const myVal = (myAnsM[1] || "").trim();
        if (myVal && !cur.ans && !cur._myAnsFallback) {
          const cxChoiceM = myVal.match(/^([A-F]{1,6})(?=$|[\s:：\.．、])/i);
          cur._myAnsFallback = (cxChoiceM && cur.opts.length >= 2) ? cxChoiceM[1].toUpperCase() : myVal;
        }
        readingField = "my_ans_skip";
        continue;
      }

      // 5. 显式解析行 & 答案后的“（注：...）”备注行
      const eMatch = line.match(expLineRe);
      if (eMatch && cur) {
        const expVal = eMatch[1].trim();
        if (expVal) cur.origExp = (cur.origExp ? cur.origExp + "\n" : "") + expVal;
        readingField = "exp";
        continue;
      }
      if (cur && readingField === "ans" && noteLineRe.test(line)) {
        cur.origExp = (cur.origExp ? cur.origExp + "\n" : "") + line;
        readingField = "exp";
        continue;
      }

      // 6. 题眼 / 秒选行
      const cMatch = line.match(cueLineRe);
      if (cMatch && cur) {
        cur.cue = cMatch[1].trim();
        continue;
      }
      const tMatch = line.match(tipLineRe);
      if (tMatch && cur) {
        cur.tip = tMatch[1].trim();
        continue;
      }

      // 7. 选项行（兼容同行 "• A. xxx" / 标号换行 "• A.\nxxx" / 学习通未提交版裸字母换行 "A\nxxx"）
      const lineNoBullet = stripBullet(line);
      if (cur && readingField !== "meta_skip" && readingField !== "my_ans_skip") {
        // 7a. 同行选项：A. xxx / • A. xxx / A. xxx  B. yyy
        if (/^[A-F][\.、\)\）]\s*\S/.test(lineNoBullet)) {
          const splitOpts = splitInlineOptions(lineNoBullet);
          if (splitOpts && splitOpts.length) {
            const existingLetters = new Set(cur.opts.map((o) => o[0]));
            const isDuplicateRestart = existingLetters.has(splitOpts[0].letter) && cur.opts.length >= 2;
            if (!isDuplicateRestart) {
              splitOpts.forEach((so) => {
                if (cur.opts.length < 6) {
                  cur.opts.push(`${so.letter}. ${so.text}`);
                }
              });
              readingField = "opts";
              continue;
            }
          }
        }

        // 7b. 选项标号与内容分占两行（如 "A.\n春秋时期" 或 "• B.\n西汉末年"）
        const splitLabelM = lineNoBullet.match(/^([A-F])[\.、\)\）]$/);
        if (splitLabelM && nextLine) {
          const letter = splitLabelM[1];
          const existingLetters = new Set(cur.opts.map((o) => o[0]));
          const nextClean = stripBullet(nextLine);
          const nextIsValidOptText =
            nextClean &&
            !/^[A-F](?:[\.、\)\）])?$/.test(nextClean) &&
            !ansLineRe.test(nextLine) &&
            !cxMyAnsOnlyRe.test(nextLine) &&
            !pageNoiseRe.test(nextLine) &&
            !sectionTypeRe.test(nextLine);
          if (!existingLetters.has(letter) && cur.opts.length < 6 && nextIsValidOptText) {
            cur.opts.push(`${letter}. ${nextClean}`);
            readingField = "opts";
            i++;
            continue;
          }
        }

        // 7c. 学习通未提交版裸字母换行选项（如 "A\n胃\nB\n大肠\nC\n小肠..."，严格按 A->B->C 顺序校验防误伤英文）
        const bareLabelM = lineNoBullet.match(/^([A-F])$/);
        if (bareLabelM && nextLine && cur.opts.length < 6) {
          const letter = bareLabelM[1];
          const expectedLetter = String.fromCharCode(65 + cur.opts.length);
          const nextClean = stripBullet(nextLine);
          const nextIsValidOptText =
            nextClean &&
            !/^[A-F](?:[\.、\)\）])?$/.test(nextClean) &&
            !ansLineRe.test(nextLine) &&
            !cxMyAnsOnlyRe.test(nextLine) &&
            !pageNoiseRe.test(nextLine) &&
            !sectionTypeRe.test(nextLine) &&
            !qStartRe.test(nextLine);
          if (letter === expectedLetter && nextIsValidOptText) {
            let confirmed = cur.opts.length > 0;
            if (!confirmed) {
              // 首个裸字母 A：向后 6 行内必须能看到对应的裸字母 B，杜绝误判普通英文句首 "A"
              for (let k = i + 2; k <= Math.min(lines.length - 1, i + 7); k++) {
                const lk = stripBullet(lines[k]);
                if (lk === "B") { confirmed = true; break; }
                if (qStartRe.test(lines[k]) || sectionTypeRe.test(lines[k]) || ansLineRe.test(lines[k])) break;
              }
            }
            if (confirmed) {
              cur.opts.push(`${letter}. ${nextClean}`);
              readingField = "opts";
              i++;
              continue;
            }
          }
        }
      }

      // 8. 新题目开头（有题号，含 PDF 空格/漏点容错）
      let qMatch = line.match(qStartRe);
      if (!qMatch) {
        // 容错1：数字中间被 PDF 拆出空格，如 "6 3. 环境..."
        const spacedNumM = line.match(/^(\d)\s+(\d{1,3})\s*[\.、\)）]\s*(.*)$/);
        if (spacedNumM) {
          const joinedNum = parseInt(spacedNumM[1] + spacedNumM[2], 10);
          if (!cur || !cur.origNum || Math.abs(joinedNum - cur.origNum) <= 5) {
            qMatch = [line, null, null, String(joinedNum), spacedNumM[3]];
          }
        }
      }
      if (!qMatch) {
        // 容错2：PDF 蓝色圆标题号无点号，如 "1 婴儿病痫方..." / "116 二人上马" / "175 请列举..."
        const bareNumM = line.match(/^(\d{1,4})\s+([^\d\s].+)$/);
        if (bareNumM && !isAnyOptionLine(line) && !ansLineRe.test(line) && !cxMyAnsOnlyRe.test(line)) {
          const candNum = parseInt(bareNumM[1], 10);
          const candRest = bareNumM[2].trim();
          const isStrictSeq = lastOrigNum > 0 && candNum === lastOrigNum + 1;
          const hasExplicitTag = /^[【\[\(（]\s*(单选|多选|判断|填空|简答|名词解释|论述|不定项)/.test(candRest);
          const looksLikeNewQ =
            isStrictSeq ||
            hasExplicitTag ||
            isOptionALine(nextLine) ||
            (candNum === 1 && (!cur || readingField === "ans" || readingField === "exp") && (isOptionALine(nextLine) || isOptionALine(next2Line) || ansLineRe.test(nextLine)));
          if (looksLikeNewQ && candRest.length >= 2) {
            qMatch = [line, null, null, bareNumM[1], candRest];
          }
        }
      }
      if (qMatch) {
        const qNum = parseInt(qMatch[1] || qMatch[2] || qMatch[3], 10);
        const rest = (qMatch[4] || "").trim();
        const hasExplicitTypeTag = /^[【\[\(（]\s*(单选|多选|判断|填空|简答|名词解释|论述|不定项|A1|A2|A3|A4|B1)/.test(rest);
        // 避免把简答题/计算题答案里的 "(1) xxx" / "1. xxx" 误判为新题目（仅限无选项的主观题且不带题型标签）：
        const isAnswerSubPoint =
          cur &&
          !hasExplicitTypeTag &&
          cur.opts.length === 0 &&
          (readingField === "ans" || readingField === "exp") &&
          qNum <= 10 &&
          (cur.origNum && cur.origNum > qNum);

        if (!isAnswerSubPoint) {
          startNewQuestion(qNum, rest);
          continue;
        }
      }

      // 8.5 隐式章节标题识别（如 Word 中不带“第X章”的 "抗原" / "抗体" / "适应性免疫" / "超敏反应"）
      const atBoundary = !cur || readingField === "ans" || readingField === "exp" || readingField === "meta_skip";
      if (atBoundary && !isOptionALine(nextLine)) {
        const isStyledHeading = headingSet.has(line) && line.length <= 30;
        const isPlainChapter = looksLikeChapterHeading(line);
        const nextQM = nextLine.match(qStartRe);
        const nextQNum = nextQM ? parseInt(nextQM[1] || nextQM[2] || nextQM[3], 10) : 0;
        const prevWasSubjective = !!(cur && cur.opts.length === 0);
        const nextStartsQuestion =
          (nextQM && (!prevWasSubjective || nextQNum === 1 || isStyledHeading)) ||
          sectionTypeRe.test(nextLine) ||
          (nextLine && !isAnyOptionLine(nextLine) && !ansLineRe.test(nextLine) && isOptionALine(next2Line));
        if ((isStyledHeading || isPlainChapter) && nextStartsQuestion) {
          pushCurrent();
          currentChapter = line.replace(/^#+\s*/, "").trim();
          currentShared = "";
          continue;
        }
      }

      // 8.6 无题号题目识别（兼容学习通/教师整理文档中直接“题干 + A. 选项”而无数字编号的题目）
      const canStartUnnumbered = atBoundary || (cur && cur.opts.length >= 2);
      if (canStartUnnumbered && !noteLineRe.test(line) && !isAnyOptionLine(line) && readingField !== "meta_skip") {
        // 情况 1：下一行直接是选项 A.（最常见，如 "免疫的现代概念是\nA.机体..." 或 漏答案后的下一道无题号题）
        if (isOptionALine(nextLine)) {
          startNewQuestion(0, line);
          continue;
        }
        // 情况 2：跨 2 行的无题号长题干（当前处于边界，且下下行为选项 A.）
        if (atBoundary && nextLine && !isAnyOptionLine(nextLine) && !ansLineRe.test(nextLine) && !qStartRe.test(nextLine) && isOptionALine(next2Line)) {
          startNewQuestion(0, line);
          continue;
        }
        // 情况 3：单行内“无题号题干 + A. B. C.”同行排布
        if (atBoundary && /\s+A[\.、\)\）]\s*\S/.test(line)) {
          const inlineUnnum = line.match(/^(.+?)\s+(A[\.、\)\）]\s*.+)$/);
          if (inlineUnnum) {
            startNewQuestion(0, inlineUnnum[1].trim());
            const splitOpts = splitInlineOptions(inlineUnnum[2]);
            if (splitOpts) {
              splitOpts.forEach((so) => cur.opts.push(`${so.letter}. ${so.text}`));
              readingField = "opts";
            }
            continue;
          }
        }
      }

      // 9. 续行拼接
      if (cur) {
        if (readingField === "meta_skip" || readingField === "my_ans_skip") {
          continue;
        }
        if (readingField === "exp") {
          cur.origExp += (cur.origExp ? "\n" : "") + line;
        } else if (readingField === "ans") {
          // 已经拿到了选择题规范字母答案（如学习通多行选项文本续行）时，不再把余下汉字拼进 ans
          if (!(cur.opts.length >= 2 && /^[A-F]{1,6}$/.test(cur.ans))) {
            cur.ans += (cur.ans ? "\n" : "") + line;
          }
        } else if (readingField === "opts" && cur.opts.length > 0) {
          // 可能是选项跨行，或者同行末尾粘了答案
          cur.opts[cur.opts.length - 1] += " " + line;
        } else {
          // 如果题干同一行里直接跟了 A. B. C. D.
          const inlineO = line.match(/^(.+?)\s+(A[\.、\)\）]\s*.+)$/);
          if (inlineO) {
            cur.stem += " " + inlineO[1].trim();
            const splitOpts = splitInlineOptions(inlineO[2]);
            if (splitOpts) {
              splitOpts.forEach((so) => cur.opts.push(`${so.letter}. ${so.text}`));
              readingField = "opts";
            }
          } else {
            cur.stem += (cur.stem ? "\n" : "") + line;
          }
        }
      } else if (currentShared) {
        currentShared += "\n" + line;
      }
    }

    pushCurrent();
    return {
      questions: postProcessQuestions(questions, opts.targetDays),
      rawText: text
    };
  }

  /**
   * 解析表格二维数组（Excel / CSV / Word表格 通用）
   */
  function parseTableRows(rows, options) {
    const opts = options || {};
    if (!rows || rows.length === 0) return [];
    // 找到表头行（前5行内搜索包含“题干/题目/答案/选项”的行）
    let headerIdx = -1;
    let colMap = {};

    const matchers = {
      type: /^(题型|类型|试题类型|题目类型|type)$/i,
      chapter: /^(章节|分类|模块|知识点|科目|单元|chapter|category)$/i,
      stem: /^(题干|题目|问题|试题|试题内容|题目内容|question|stem|title)$/i,
      optAll: /^(选项|备选项|options)$/i,
      optA: /^(选项?a|a选项|a)$/i,
      optB: /^(选项?b|b选项|b)$/i,
      optC: /^(选项?c|c选项|c)$/i,
      optD: /^(选项?d|d选项|d)$/i,
      optE: /^(选项?e|e选项|e)$/i,
      optF: /^(选项?f|f选项|f)$/i,
      ans: /^(答案|正确答案|标准答案|参考答案|answer|ans)$/i,
      origExp: /^(解析|答案解析|试题解析|详解|原解析|explanation|exp)$/i,
      cue: /^(题眼|考点|关键词|cue)$/i,
      tip: /^(秒选|口诀|速记|tip)$/i,
      shared: /^(共用题干|病例|材料|背景|shared)$/i,
      day: /^(天数|day|第几天)$/i
    };

    for (let r = 0; r < Math.min(5, rows.length); r++) {
      const row = rows[r] || [];
      const tempMap = {};
      let hits = 0;
      row.forEach((cell, cIdx) => {
        const key = String(cell || "").trim().replace(/\s+/g, "");
        if (!key) return;
        for (const [field, re] of Object.entries(matchers)) {
          if (re.test(key) && tempMap[field] === undefined) {
            tempMap[field] = cIdx;
            hits++;
            break;
          }
        }
      });
      if (hits >= 2 && (tempMap.stem !== undefined || tempMap.ans !== undefined)) {
        headerIdx = r;
        colMap = tempMap;
        break;
      }
    }

    // 如果完全没有表头，但列数>=3，尝试把每行拼成纯文本交给 parsePlainText
    if (headerIdx < 0) {
      const flatText = rows
        .map((r) => (r || []).map((c) => String(c || "").trim()).filter(Boolean).join(" "))
        .filter(Boolean)
        .join("\n");
      return parsePlainText(flatText, opts).questions;
    }

    const questions = [];
    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const getVal = (f) => (colMap[f] !== undefined ? String(row[colMap[f]] ?? "").trim() : "");
      const stem = getVal("stem");
      if (!stem) continue;

      let qOpts = [];
      ["optA", "optB", "optC", "optD", "optE", "optF"].forEach((k, idx) => {
        const v = getVal(k);
        if (v) {
          const L = String.fromCharCode(65 + idx);
          qOpts.push(`${L}. ${v.replace(/^[A-F][\.、\)\）]\s*/i, "")}`);
        }
      });
      if (!qOpts.length && colMap.optAll !== undefined) {
        const rawOpt = getVal("optAll");
        if (rawOpt) {
          const split = splitInlineOptions(normalizeFullWidth(rawOpt).replace(/\n+/g, " "));
          if (split && split.length) {
            qOpts = split.map((s) => `${s.letter}. ${s.text}`);
          } else {
            qOpts = rawOpt.split(/\n+|\||；|;/).map((s) => s.trim()).filter(Boolean);
          }
        }
      }

      const rawType = getVal("type");
      questions.push({
        set: opts.setName || "Excel导入",
        type: detectTypeFromLabel(rawType),
        typeLabel: rawType || "",
        chapter: getVal("chapter") || opts.defaultChapter || "综合章节",
        shared: getVal("shared"),
        stem,
        opts: qOpts,
        ans: getVal("ans"),
        origExp: getVal("origExp"),
        cue: getVal("cue"),
        tip: getVal("tip"),
        day: parseInt(getVal("day"), 10) || 1
      });
    }

    return postProcessQuestions(questions, opts.targetDays);
  }

  /**
   * 纯前端 MS-DOC (Word 97-2003 OLE2) 文本提取器（基于内置 XLSX.CFB，零服务端依赖）
   */
  function extractBinaryDocText(u8Input) {
    if (!global.XLSX || !global.XLSX.CFB) {
      throw new Error("缺少 OLE2 解析组件，请将文件另存为 .docx 后重试");
    }
    const cfb = global.XLSX.CFB.read(u8Input, { type: "array" });
    const wdEntry = global.XLSX.CFB.find(cfb, "WordDocument");
    if (!wdEntry || !wdEntry.content) {
      throw new Error("该 .doc 文件内部缺少 Word 正文流，请用 WPS 另存为 .docx 或复制文本导入");
    }
    const wd = new Uint8Array(wdEntry.content);
    const wdv = new DataView(wd.buffer, wd.byteOffset, wd.byteLength);
    const flags = wdv.getUint16(10, true);
    if (flags & 0x0100) {
      throw new Error("该 .doc 文件已设置密码/加密保护，请先解除保护或复制全文切到「粘贴文本」导入");
    }
    const tblName = (flags & 0x0200) ? "1Table" : "0Table";
    const ccpText = wdv.getUint32(0x004C, true);
    const fcClx = wdv.getUint32(0x01A2, true);
    const lcbClx = wdv.getUint32(0x01A6, true);
    const tblEntry = global.XLSX.CFB.find(cfb, tblName);
    if (!tblEntry || !tblEntry.content) {
      throw new Error("未能读取 Word 文本索引表，请用 WPS 另存为 .docx 后导入");
    }
    const tbl = new Uint8Array(tblEntry.content);
    const tdv = new DataView(tbl.buffer, tbl.byteOffset, tbl.byteLength);

    let pos = fcClx;
    const end = Math.min(tbl.length, fcClx + lcbClx);
    while (pos < end && tbl[pos] === 0x01) {
      const cbGrpprl = tdv.getInt16(pos + 1, true);
      pos += 3 + cbGrpprl;
    }
    if (pos >= end || tbl[pos] !== 0x02) {
      throw new Error("未能定位 Word 文本分片表 (Pcdt)，请另存为 .docx 后导入");
    }
    const lcbPcdt = tdv.getUint32(pos + 1, true);
    const plcStart = pos + 5;
    const n = Math.floor((lcbPcdt - 4) / 12);
    const cps = [];
    for (let i = 0; i <= n; i++) {
      cps.push(tdv.getUint32(plcStart + i * 4, true));
    }
    const pcdBase = plcStart + (n + 1) * 4;
    const utf16Dec = new TextDecoder("utf-16le");
    let out = "";
    for (let i = 0; i < n; i++) {
      const cpStart = cps[i];
      const cpEnd = Math.min(cps[i + 1], ccpText || cps[i + 1]);
      if (cpEnd <= cpStart) continue;
      const len = cpEnd - cpStart;
      const fcCompressed = tdv.getUint32(pcdBase + i * 8 + 2, true);
      const isAnsi = (fcCompressed & 0x40000000) !== 0;
      const fc = fcCompressed & 0x3FFFFFFF;
      if (isAnsi) {
        const byteOff = fc >>> 1;
        const slice = wd.subarray(byteOff, byteOff + len);
        let chunk = "";
        for (let k = 0; k < slice.length; k++) chunk += String.fromCharCode(slice[k]);
        out += chunk;
      } else {
        const slice = wd.subarray(fc, fc + len * 2);
        out += utf16Dec.decode(slice);
      }
      if (ccpText && cpEnd >= ccpText) break;
    }
    return out
      .replace(/\x13[^\x14\x15]*\x14/g, "")
      .replace(/\x13[^\x15]*\x15/g, "")
      .replace(/[\x13\x14\x15\x01\x08]/g, "")
      .replace(/\x07/g, "\n")
      .replace(/[\r\v\f]/g, "\n")
      .replace(/\n{3,}/g, "\n\n");
  }

  function extractRtfText(u8) {
    const raw = new TextDecoder("latin1").decode(u8);
    return raw
      .replace(/\\par\b/g, "\n")
      .replace(/\\line\b/g, "\n")
      .replace(/\\tab\b/g, " ")
      .replace(/\\u(-?\d+)\??/g, (_, n) => {
        const code = parseInt(n, 10);
        return String.fromCharCode(code < 0 ? code + 65536 : code);
      })
      .replace(/\{\\[^{}]*\}/g, "")
      .replace(/\\[a-z]+-?\d*\s?/gi, "")
      .replace(/[{}]/g, "");
  }

  function stripHtmlToLines(html) {
    return String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"');
  }

  /**
   * 入口：解析任意上传的文件（File 对象）
   */
  async function parseFile(file, options) {
    const opts = Object.assign({ targetDays: 7, setName: file.name.replace(/\.[^.]+$/, "") }, options);
    const name = file.name || "";
    const ext = name.split(".").pop().toLowerCase();

    // 1. JSON 文件
    if (ext === "json") {
      const txt = await file.text();
      return parseJSONText(txt, opts);
    }

    // 2. 诊断学/冲刺站模板 HTML 文件（直接提取内置 APP_DATA）
    if (ext === "html" || ext === "htm") {
      const txt = await file.text();
      const m = txt.match(/const\s+APP_DATA\s*=\s*(\{[\s\S]*?\});\s*(?:\n|const\s|let\s|var\s)/);
      if (m) {
        return parseJSONText(m[1], opts);
      }
      // 退化为去标签纯文本
      const div = document.createElement("div");
      div.innerHTML = txt;
      const plain = div.innerText || div.textContent || "";
      const res = parsePlainText(plain, opts);
      return buildParseResult(res.questions, [], [], res.rawText, opts);
    }

    // 3. Excel / CSV 文件
    if (["xlsx", "xls", "csv"].includes(ext)) {
      await ensureVendorLib("xlsx");
      const buf = await file.arrayBuffer();
      const wb = global.XLSX.read(buf, { type: "array" });
      let allQuestions = [];
      let rawPreview = [];
      wb.SheetNames.forEach((sheetName) => {
        const ws = wb.Sheets[sheetName];
        const rows = global.XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
        if (!rows || !rows.length) return;
        const parsed = parseTableRows(rows, Object.assign({}, opts, {
          defaultChapter: wb.SheetNames.length > 1 ? sheetName : "综合章节"
        }));
        allQuestions = allQuestions.concat(parsed);
        rawPreview.push(`--- Sheet: ${sheetName} ---\n` + rows.slice(0, 40).map((r) => r.join("\t")).join("\n"));
      });
      allQuestions = postProcessQuestions(allQuestions, opts.targetDays);
      return buildParseResult(allQuestions, [], [], rawPreview.join("\n\n"), opts);
    }

    // 4. Word (.docx) 文件（支持段落 + Word表格双模式自动择优 + 标题样式章名提取）
    if (ext === "docx") {
      await ensureVendorLib("mammoth");
      const buf = await file.arrayBuffer();
      const [rawRes, htmlRes] = await Promise.all([
        global.mammoth.extractRawText({ arrayBuffer: buf }),
        global.mammoth.convertToHtml({ arrayBuffer: buf })
      ]);
      const rawText = normalizeFullWidth(rawRes.value || "");

      // 提取 Word 标题标签 (h1/h2/h3) 作为辅助章节名线索（排除封面总标题）
      const headingSet = new Set();
      let tableQuestions = [];
      if (htmlRes.value) {
        const doc = new DOMParser().parseFromString(htmlRes.value, "text/html");
        doc.querySelectorAll("h1,h2,h3").forEach((h) => {
          const txt = cleanStr(normalizeFullWidth(h.textContent || ""));
          if (txt.length >= 2 && txt.length <= 28 && !/(?:题库|复习整理|习题集|期末冲刺|答案速查表|参考答案表|依据原题|共\s*\d+\s*题)$/.test(txt) && !/[|｜]/.test(txt)) {
            headingSet.add(txt);
          }
        });
        // 同时检测 Word 表格里是否有结构化题库
        doc.querySelectorAll("table").forEach((tbl) => {
          const rows = [];
          tbl.querySelectorAll("tr").forEach((tr) => {
            const cells = [];
            tr.querySelectorAll("th,td").forEach((td) => cells.push(td.textContent.trim()));
            if (cells.some(Boolean)) rows.push(cells);
          });
          if (rows.length >= 2) {
            tableQuestions = tableQuestions.concat(parseTableRows(rows, opts));
          }
        });
      }

      const textParsed = parsePlainText(rawText, Object.assign({}, opts, { headingSet }));
      const bestQs = tableQuestions.length > textParsed.questions.length ? tableQuestions : textParsed.questions;
      return buildParseResult(bestQs, [], [], rawText, opts);
    }

    if (ext === "doc") {
      const buf = await file.arrayBuffer();
      const u8 = new Uint8Array(buf);
      const isZip = u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4B && u8[2] === 0x03 && u8[3] === 0x04;
      const isOle2 = u8.length >= 8 && u8[0] === 0xD0 && u8[1] === 0xCF && u8[2] === 0x11 && u8[3] === 0xE0;

      // 情况 1：实为 .docx 改后缀的 .doc
      if (isZip) {
        await ensureVendorLib("mammoth");
        const rawRes = await global.mammoth.extractRawText({ arrayBuffer: buf });
        const rawText = normalizeFullWidth(rawRes.value || "");
        const res = parsePlainText(rawText, opts);
        return buildParseResult(res.questions, [], [], rawText, opts);
      }

      // 情况 2：真正的 Word 97-2003 二进制 OLE2 .doc（利用内置 XLSX.CFB 纯前端读取 Piece Table）
      if (isOle2) {
        await ensureVendorLib("xlsx");
        const rawText = normalizeFullWidth(extractBinaryDocText(u8));
        const res = parsePlainText(rawText, opts);
        return buildParseResult(res.questions, [], [], rawText, opts);
      }

      // 情况 3：RTF / HTML / MHTML / 纯文本伪装的 .doc
      let headStr = "";
      try { headStr = new TextDecoder("utf-8", { fatal: false }).decode(u8.subarray(0, 512)); } catch (e) {}
      if (/^\{\\rtf/i.test(headStr.trim())) {
        const rtfText = normalizeFullWidth(extractRtfText(u8));
        const res = parsePlainText(rtfText, opts);
        return buildParseResult(res.questions, [], [], rtfText, opts);
      }
      let decoded = "";
      try {
        decoded = new TextDecoder("utf-8", { fatal: true }).decode(u8);
      } catch (e) {
        try { decoded = new TextDecoder("gb18030").decode(u8); } catch (e2) { decoded = new TextDecoder("utf-8").decode(u8); }
      }
      if (/<html|<!doctype|<body|<p[\s>]|<table/i.test(decoded.slice(0, 2000))) {
        const plain = stripHtmlToLines(decoded);
        const res = parsePlainText(plain, opts);
        return buildParseResult(res.questions, [], [], plain, opts);
      }
      const res = parsePlainText(decoded, opts);
      return buildParseResult(res.questions, [], [], res.rawText, opts);
    }

    // 5. PDF (.pdf) 文件（按 Y 坐标精准还原换行 + 扫描版检测）
    if (ext === "pdf") {
      await ensureVendorLib("pdf");
      const buf = await file.arrayBuffer();
      const pdf = await global.pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
      const pageTexts = [];
      let totalChars = 0;

      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const content = await page.getTextContent();
        // 按 Y 坐标聚类成行，同行按 X 坐标排序并根据真实字距决定是否补空格（防止 "63." 被拆成 "6 3."）
        const lineBuckets = [];
        content.items.forEach((item) => {
          const str = item.str || "";
          if (!str) return;
          const x = item.transform[4];
          const y = item.transform[5];
          const fs = Math.abs(item.transform[0]) || Math.abs(item.transform[3]) || 11;
          const w = Number(item.width) || 0;
          // 兼容理科化学/数学上下标（如 Ө、+、-、2 往往比正文基线偏移 3~5.5px）
          const tol = fs < 9 ? 6.2 : Math.max(4.5, fs * 0.45);
          let bucket = lineBuckets.find((b) => Math.abs(b.y - y) < tol);
          if (!bucket) {
            bucket = { y, fs, items: [] };
            lineBuckets.push(bucket);
          } else if (fs > bucket.fs) {
            bucket.y = y;
            bucket.fs = fs;
          }
          bucket.items.push({ x, w, fs, str });
        });
        lineBuckets.sort((a, b) => b.y - a.y);
        const pageStr = lineBuckets
          .map((b) => {
            b.items.sort((a, b2) => a.x - b2.x);
            let lineOut = "";
            let prevEnd = null;
            let prevFs = 11;
            for (const it of b.items) {
              if (prevEnd !== null) {
                const gap = it.x - prevEnd;
                if (gap > prevFs * 1.4) {
                  lineOut += "  ";
                } else if (gap > prevFs * 0.25) {
                  lineOut += " ";
                }
              }
              lineOut += it.str;
              prevEnd = it.x + it.w;
              prevFs = it.fs || prevFs;
            }
            return lineOut.replace(/[ \t]{3,}/g, "  ").trim();
          })
          .filter(Boolean)
          .join("\n");
        totalChars += pageStr.length;
        pageTexts.push(pageStr);
      }

      const fullText = pageTexts.join("\n");
      const isScannedPdf = pdf.numPages > 0 && (totalChars / pdf.numPages) < 25;
      const res = parsePlainText(fullText, opts);
      const out = buildParseResult(res.questions, [], [], fullText, opts);
      out.isScannedPdf = isScannedPdf;
      out.pdfPages = pdf.numPages;
      return out;
    }

    // 6. TXT / MD / 其他纯文本
    const txt = await file.text();
    const res = parsePlainText(txt, opts);
    return buildParseResult(res.questions, [], [], res.rawText, opts);
  }

  /**
   * 解析 JSON 字符串（支持本系统导出包 / diagnostics.html APP_DATA / 通用题目数组）
   */
  function parseJSONText(jsonText, options) {
    const opts = options || {};
    // 容错去除 Markdown ```json 代码块包裹
    let cleaned = String(jsonText || "").trim();
    const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) cleaned = fence[1].trim();

    let data;
    try {
      data = JSON.parse(cleaned);
    } catch (e) {
      throw new Error("JSON 格式无效，请检查内容是否完整：" + e.message);
    }

    let rawQuestions = [];
    let flashcards = [];
    let plan = [];
    let meta = {};

    if (Array.isArray(data)) {
      rawQuestions = data;
    } else if (data && typeof data === "object") {
      rawQuestions = data.questions || data.items || data.list || [];
      flashcards = Array.isArray(data.flashcards) ? data.flashcards : [];
      plan = Array.isArray(data.plan) ? data.plan : [];
      meta = {
        name: data.name || data.title || "",
        icon: data.icon || "",
        desc: data.desc || "",
        targetDays: data.targetDays || (plan.length || opts.targetDays || 7),
        aiEnhanced: !!data.aiEnhanced,
        chapterLabel: data.chapterLabel || "",
        topicLabel: data.topicLabel || "",
        topicOrder: Array.isArray(data.topicOrder) ? data.topicOrder : []
      };
    }

    const mapped = rawQuestions.map((q) => {
      // 兼容旧版 diagnostics.html 的 type="A1"/"A2"/"A3"/"A4"/"B1"/"多选"
      let t = q.type || "";
      let tLabel = q.typeLabel || "";
      if (["A1", "A2"].includes(t)) {
        tLabel = t + "单选";
        t = "single";
      } else if (["A3", "A4"].includes(t)) {
        tLabel = t + "病例题";
        t = "case";
      } else if (t === "B1") {
        tLabel = "B1配伍题";
        t = "b1";
      } else if (t === "多选") {
        tLabel = "多选题";
        t = "multi";
      } else if (!["single", "multi", "judge", "blank", "short", "case", "b1"].includes(t)) {
        t = detectTypeFromLabel(t) || "";
      }

      return {
        id: q.id,
        num: q.num,
        set: q.set || opts.setName || "导入题库",
        type: t,
        typeLabel: tLabel,
        day: q.day || 1,
        chapter: q.chapter || q.chap || q.category || "综合章节",
        topic: q.topic || q.textbookChapter || "",
        shared: q.shared || "",
        b1: q.b1 || "",
        stem: String(q.stem || q.question || q.title || "").replace(/\[\[.*?\]\]/g, " ____ "),
        opts: q.opts || q.options || [],
        ans: Array.isArray(q.ans || q.answer) ? (q.ans || q.answer).join("") : (q.ans ?? q.answer ?? ""),
        origExp: q.origExp || q.exp || q.solText || q.explanation || q.analysis || "",
        cue: q.cue || "",
        tip: q.tip || "",
        warn: q.warn || "",
        qImg: q.qImg || "",
        solImg: q.solImg || "",
        isSupp: !!q.isSupp
      };
    });

    const questions = postProcessQuestions(mapped, meta.targetDays || opts.targetDays);
    return buildParseResult(questions, flashcards, plan, cleaned, opts, meta);
  }

  function buildParseResult(questions, flashcards, plan, rawText, opts, meta) {
    const finalPlan = plan && plan.length ? plan : generateBasicPlan(questions, opts.targetDays || 7);
    const stats = summarizeQuestions(questions);
    return {
      questions,
      flashcards: flashcards || [],
      plan: finalPlan,
      rawText: rawText || "",
      meta: meta || {},
      stats,
      isScannedPdf: false
    };
  }

  function summarizeQuestions(questions) {
    const byType = { single: 0, multi: 0, judge: 0, blank: 0, short: 0, case: 0, b1: 0 };
    let withAns = 0;
    let withCue = 0;
    let dups = 0;
    questions.forEach((q) => {
      byType[q.type] = (byType[q.type] || 0) + 1;
      if (q.ans) withAns++;
      if (q.cue || q.tip) withCue++;
      if (q.dup) dups++;
    });
    return {
      total: questions.length,
      byType,
      withAns,
      withCue,
      dups,
      ansRate: questions.length ? Math.round((withAns / questions.length) * 100) : 0
    };
  }

  global.AppParser = {
    TYPE_LABELS,
    ensureVendorLib,
    parseFile,
    parsePlainText,
    parseJSONText,
    postProcessQuestions,
    generateBasicPlan,
    summarizeQuestions,
    normalizeJudgeAns,
    normalizeChoiceAns
  };
})(window);
