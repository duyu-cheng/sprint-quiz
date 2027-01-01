/**
 * ai.js - AI 智能增强引擎（支持 BYOK 自带 API Key 自动化 + 零 Key 免费提示词接力）
 * 支持所有 OpenAI 兼容接口：DeepSeek / 硅基流动 / 通义千问 / 智谱 / Gemini / 本地 Ollama / 自定义中转
 */
(function (global) {
  const PRESETS = {
    deepseek: {
      label: "DeepSeek 官方（极便宜·中文解析强）",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      hint: "300题全套加工约 0.3~0.6 元，支持浏览器直连。"
    },
    siliconflow: {
      label: "硅基流动 SiliconFlow（国内快·常有免费额度）",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "Qwen/Qwen2.5-72B-Instruct",
      hint: "新账号自带赠送额度，支持 DeepSeek-V3 / Qwen2.5 等模型。"
    },
    qwen: {
      label: "阿里云千问 AI 平台（qwen-plus · 推荐）",
      baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1",
      model: "qwen-plus",
      hint: "中文解析与口诀极稳；也支持 https://dashscope.aliyuncs.com/compatible-mode/v1。"
    },
    qwen_flash: {
      label: "阿里云千问极速省钱版（qwen-flash）",
      baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1",
      model: "qwen-flash",
      hint: "超快超便宜，刷几百道题补解析只需几毛钱。"
    },
    zhipu: {
      label: "智谱清言 BigModel（glm-4-flash 免费友好）",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-4-flash",
      hint: "GLM-4-Flash 长期免费/极低价，适合学生批量刷题加工。"
    },
    gemini: {
      label: "Google Gemini（OpenAI 兼容接口）",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-flash",
      hint: "长上下文极强，适合大段原题一键抽取与计划编排。"
    },
    ollama: {
      label: "本地 Ollama（完全离线 0 费用）",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5:7b",
      hint: "需本地运行 Ollama 并开启 OLLAMA_ORIGINS=* 允许浏览器访问。"
    },
    custom: {
      label: "自定义 OpenAI 兼容接口",
      baseUrl: "",
      model: "",
      hint: "填入任意兼容 /chat/completions 的 Base URL、模型名与 API Key。"
    }
  };

  function safeParseJSON(text) {
    let s = String(text || "").trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    // 尝试提取最外层 { ... } 或 [ ... ]
    const firstObj = s.indexOf("{");
    const firstArr = s.indexOf("[");
    let start = -1;
    let end = -1;
    if (firstArr >= 0 && (firstObj < 0 || firstArr < firstObj)) {
      start = firstArr;
      end = s.lastIndexOf("]");
    } else if (firstObj >= 0) {
      start = firstObj;
      end = s.lastIndexOf("}");
    }
    const candidate = (start >= 0 && end > start) ? s.slice(start, end + 1) : (start >= 0 ? s.slice(start) : s);
    // 清理常见尾随逗号
    const cleaned = candidate.replace(/,\s*([}\]])/g, "$1");
    try {
      return JSON.parse(cleaned);
    } catch (e) {
      // 容错抢救：如果输出数组被截断，逐个提取完整的顶层 {...} JSON 对象
      if (firstArr >= 0 && (firstObj < 0 || firstArr < firstObj)) {
        const recovered = [];
        let depth = 0, inStr = false, esc = false, objStart = -1;
        const src = s.slice(firstArr);
        for (let i = 0; i < src.length; i++) {
          const ch = src[i];
          if (esc) { esc = false; continue; }
          if (ch === "\\" && inStr) { esc = true; continue; }
          if (ch === '"') { inStr = !inStr; continue; }
          if (inStr) continue;
          if (ch === "{") {
            if (depth === 0) objStart = i;
            depth++;
          } else if (ch === "}") {
            depth--;
            if (depth === 0 && objStart >= 0) {
              try {
                recovered.push(JSON.parse(src.slice(objStart, i + 1).replace(/,\s*([}\]])/g, "$1")));
              } catch (_) {}
              objStart = -1;
            }
          }
        }
        if (recovered.length > 0) return recovered;
      }
      throw e;
    }
  }

  function sleepMs(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) return reject(new Error("已手动停止 AI 任务"));
      const t = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new Error("已手动停止 AI 任务"));
        }, { once: true });
      }
    });
  }

  const RELAY_API_BASE = "https://api.nuandeng.top";

  function isRedeemMode(cfg) {
    return !!(cfg && cfg.mode === "redeem" && String(cfg.redeemCode || "").trim());
  }

  function normalizeRedeemCode(raw) {
    return String(raw || "").trim().toUpperCase().replace(/[\s\-_]+/g, "");
  }

  function getClientDeviceId() {
    if (global.AppStore && typeof global.AppStore.getDeviceId === "function") {
      return global.AppStore.getDeviceId();
    }
    return "";
  }

  function syncQuotaFromHeaders(resp) {
    if (!resp || !resp.headers) return;
    const leftStr = resp.headers.get("X-ND-Quota-Left");
    if (leftStr === null || leftStr === "") return;
    const patch = {
      quotaLeft: Math.max(0, parseInt(leftStr, 10) || 0),
    };
    const totalStr = resp.headers.get("X-ND-Quota-Total");
    if (totalStr) patch.quotaTotal = Math.max(0, parseInt(totalStr, 10) || 0);
    const expStr = resp.headers.get("X-ND-Expires-At");
    if (expStr !== null && expStr !== "") patch.expiresAt = Number(expStr) || 0;
    const lblStr = resp.headers.get("X-ND-Plan-Label");
    if (lblStr) {
      try { patch.planLabel = decodeURIComponent(lblStr); } catch (_) { patch.planLabel = lblStr; }
    }
    const costStr = resp.headers.get("X-ND-Points-Cost");
    if (costStr) patch.lastCost = Number(costStr) || 0;
    if (global.AppStore && typeof global.AppStore.updateRedeemMeta === "function") {
      global.AppStore.updateRedeemMeta(patch);
    }
    if (typeof global.__onRedeemQuotaUpdated === "function") {
      try { global.__onRedeemQuotaUpdated(patch); } catch (_) {}
    }
  }

  async function checkRedeemCode(rawCode) {
    const clean = normalizeRedeemCode(rawCode);
    if (clean.length < 8) {
      throw new Error("请输入完整的 8 位兑换码（字母与数字）");
    }
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 14000) : null;
    try {
      const resp = await fetch(RELAY_API_BASE + "/api/redeem/status", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-ND-Device": getClientDeviceId()
        },
        body: JSON.stringify({ code: clean }),
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.ok === false) {
        throw new Error(data.error || `兑换码校验失败（HTTP ${resp.status}）`);
      }
      return data;
    } catch (e) {
      if (e && e.name === "AbortError") {
        throw new Error("连接云端超时，请检查网络后重试");
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const noThinkingRejectedEndpoints = new Set();

  function getSuggestedFastModel(cfg) {
    if (!cfg) return "";
    if (isRedeemMode(cfg)) return "nd-fast";
    if (cfg.fastModel && String(cfg.fastModel).trim()) return String(cfg.fastModel).trim();
    const base = String(cfg.baseUrl || "");
    const model = String(cfg.model || "");
    if (/qianwen|dashscope/i.test(base) || /^qwen/i.test(model)) return "qwen-flash";
    if (/bigmodel\.cn/i.test(base) || /^glm/i.test(model)) return "glm-4-flash";
    if (/generativelanguage\.googleapis/i.test(base) || /^gemini/i.test(model)) return "gemini-2.5-flash";
    if (/siliconflow/i.test(base)) return "Qwen/Qwen2.5-7B-Instruct";
    return "";
  }

  function shouldDisableThinking(cfg, modelName, endpoint) {
    if (isRedeemMode(cfg)) return false; // 中转服务端自动处理，无需前端传私有字段
    if (noThinkingRejectedEndpoints.has(endpoint)) return false;
    const base = String((cfg && cfg.baseUrl) || "");
    const m = String(modelName || (cfg && cfg.model) || "");
    if (/qwq|reasoner|thinking/i.test(m)) return false;
    return /qianwen|dashscope/i.test(base) || /^qwen/i.test(m);
  }

  function resolveCallTarget(cfg, options, extraHeaders) {
    const useRedeem = isRedeemMode(cfg);
    if (useRedeem) {
      const code = normalizeRedeemCode(cfg.redeemCode);
      if (code.length < 8) throw new Error("请先在「AI 配置」输入 8 位兑换码");
      const headers = Object.assign(
        {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + code,
          "X-ND-Device": getClientDeviceId()
        },
        extraHeaders || {}
      );
      if (options && options.action) headers["X-ND-Action"] = String(options.action);
      const modelName = (options && options.modelOverride) ? options.modelOverride : "nd-smart";
      return {
        useRedeem: true,
        endpoint: RELAY_API_BASE + "/api/ai/v1/chat/completions",
        headers,
        modelName
      };
    }
    if (!cfg || !cfg.baseUrl) throw new Error("请先在「AI 配置」激活 8 位兑换码或填写 API Key");
    if (!cfg.apiKey && cfg.preset !== "ollama") throw new Error("请先在「AI 配置」激活 8 位兑换码或填写 API Key");
    const headers = Object.assign({ "Content-Type": "application/json" }, extraHeaders || {});
    if (cfg.apiKey) headers["Authorization"] = "Bearer " + cfg.apiKey.trim();
    const modelName = (options && options.modelOverride) || cfg.model || "deepseek-chat";
    return {
      useRedeem: false,
      endpoint: cfg.baseUrl.replace(/\/+$/, "") + "/chat/completions",
      headers,
      modelName
    };
  }

  async function chatCompletion(cfg, messages, opts) {
    const options = opts || {};
    const target = resolveCallTarget(cfg, options);
    const { endpoint, headers, modelName, useRedeem } = target;

    const buildBody = (allowNoThink) => {
      const b = {
        model: modelName,
        messages,
        temperature: options.temperature ?? 0.3
      };
      if (options.maxTokens) b.max_tokens = options.maxTokens;
      if (allowNoThink && shouldDisableThinking(cfg, modelName, endpoint)) {
        b.enable_thinking = false;
      }
      return b;
    };

    const maxRetries = options.retries ?? 2;
    const timeoutMs = options.timeoutMs ?? 45000;
    let lastErr = null;
    let triedNoThinkFallback = false;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (options.signal && options.signal.aborted) {
        throw new Error("已手动停止 AI 任务");
      }
      const ctrl = new AbortController();
      const onParentAbort = () => ctrl.abort();
      if (options.signal) options.signal.addEventListener("abort", onParentAbort, { once: true });
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const body = buildBody(!triedNoThinkFallback);

      try {
        const resp = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (options.signal) options.signal.removeEventListener("abort", onParentAbort);
        if (useRedeem) syncQuotaFromHeaders(resp);

        if (!resp.ok) {
          let rawDetail = "";
          let parsedErr = null;
          try {
            parsedErr = await resp.json();
            rawDetail = parsedErr?.error?.message || parsedErr?.message || JSON.stringify(parsedErr).slice(0, 180);
          } catch (e) {}
          if (useRedeem && resp.status === 402 && parsedErr?.error?.quotaLeft !== undefined) {
            if (global.AppStore && typeof global.AppStore.updateRedeemMeta === "function") {
              global.AppStore.updateRedeemMeta({ quotaLeft: Number(parsedErr.error.quotaLeft) || 0 });
            }
            if (typeof global.__onRedeemQuotaUpdated === "function") {
              try { global.__onRedeemQuotaUpdated({ quotaLeft: Number(parsedErr.error.quotaLeft) || 0 }); } catch (_) {}
            }
          }
          if (resp.status === 400 && body.enable_thinking === false && !triedNoThinkFallback) {
            noThinkingRejectedEndpoints.add(endpoint);
            triedNoThinkFallback = true;
            attempt--;
            continue;
          }
          const errMsg = useRedeem && rawDetail
            ? rawDetail
            : ("AI 接口返回错误：" + `HTTP ${resp.status}` + (rawDetail ? " - " + rawDetail : ""));
          const err = new Error(errMsg);
          // 鉴权/余额/禁用等确定性错误不重试
          if ([400, 401, 402, 403, 404].includes(resp.status)) throw err;
          throw Object.assign(err, { retryable: true });
        }

        const data = await resp.json();
        const content = data?.choices?.[0]?.message?.content;
        if (!content) throw Object.assign(new Error("AI 返回内容为空"), { retryable: true });
        return content;
      } catch (err) {
        clearTimeout(timer);
        if (options.signal) options.signal.removeEventListener("abort", onParentAbort);
        if (options.signal && options.signal.aborted) {
          throw new Error("已手动停止 AI 任务");
        }
        const isTimeout = err.name === "AbortError";
        const retryable = isTimeout || err.retryable || err.name === "TypeError";
        lastErr = isTimeout
          ? new Error("请求超时（网络较慢），正在自动重试...")
          : err;
        if (retryable && attempt < maxRetries) {
          await sleepMs(900 * (attempt + 1), options.signal);
          continue;
        }
        if (err.name === "TypeError") {
          throw new Error("网络请求中断或跨域受限：" + err.message);
        }
        throw lastErr;
      }
    }
    throw lastErr || new Error("AI 请求失败");
  }

  /**
   * 流式 SSE 请求（单题精讲 & 多轮追问专用：0.8~1.5s 出首字，卡顿自动回退非流式）
   */
  async function chatCompletionStream(cfg, messages, opts) {
    const options = opts || {};
    const target = resolveCallTarget(cfg, options, { "Accept": "text/event-stream, application/json" });
    const { endpoint, headers, modelName, useRedeem } = target;
    const stallTimeoutMs = options.stallTimeoutMs ?? 20000;
    const onDelta = typeof options.onDelta === "function" ? options.onDelta : null;

    const doStreamAttempt = async (allowNoThink) => {
      const body = {
        model: modelName,
        messages,
        temperature: options.temperature ?? 0.3,
        stream: true
      };
      if (options.maxTokens) body.max_tokens = options.maxTokens;
      if (allowNoThink && shouldDisableThinking(cfg, modelName, endpoint)) {
        body.enable_thinking = false;
      }

      const ctrl = new AbortController();
      const onParentAbort = () => ctrl.abort();
      if (options.signal) options.signal.addEventListener("abort", onParentAbort, { once: true });

      let stallTimer = null;
      const resetStall = () => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => ctrl.abort(), stallTimeoutMs);
      };
      resetStall();

      try {
        const resp = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: ctrl.signal
        });
        if (useRedeem) syncQuotaFromHeaders(resp);

        if (!resp.ok) {
          let rawDetail = "";
          let parsedErr = null;
          try {
            parsedErr = await resp.json();
            rawDetail = parsedErr?.error?.message || parsedErr?.message || JSON.stringify(parsedErr).slice(0, 180);
          } catch (e) {}
          if (useRedeem && resp.status === 402 && parsedErr?.error?.quotaLeft !== undefined) {
            if (global.AppStore && typeof global.AppStore.updateRedeemMeta === "function") {
              global.AppStore.updateRedeemMeta({ quotaLeft: Number(parsedErr.error.quotaLeft) || 0 });
            }
            if (typeof global.__onRedeemQuotaUpdated === "function") {
              try { global.__onRedeemQuotaUpdated({ quotaLeft: Number(parsedErr.error.quotaLeft) || 0 }); } catch (_) {}
            }
          }
          if (resp.status === 400 && body.enable_thinking === false) {
            noThinkingRejectedEndpoints.add(endpoint);
            return { retryNoThink: true };
          }
          const errMsg = useRedeem && rawDetail
            ? rawDetail
            : ("AI 接口返回错误：" + `HTTP ${resp.status}` + (rawDetail ? " - " + rawDetail : ""));
          const err = new Error(errMsg);
          if ([400, 401, 402, 403, 404].includes(resp.status)) err.fatal = true;
          throw err;
        }

        const ctype = (resp.headers.get("content-type") || "").toLowerCase();
        // 部分中转忽略 stream:true 直接返回 JSON，无缝兼容
        if (ctype.includes("application/json") || !resp.body || typeof resp.body.getReader !== "function") {
          const data = await resp.json();
          const content = data?.choices?.[0]?.message?.content || "";
          if (!content) throw new Error("AI 返回内容为空");
          if (onDelta) onDelta(content, content);
          return { text: content };
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buf = "";
        let full = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          resetStall();
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() || "";
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith(":")) continue;
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            try {
              const obj = JSON.parse(payload);
              const piece = obj?.choices?.[0]?.delta?.content;
              if (typeof piece === "string" && piece.length) {
                full += piece;
                if (onDelta) onDelta(piece, full);
              }
            } catch (_) {}
          }
        }
        // 处理流末尾残余行
        if (buf.trim().startsWith("data:")) {
          const payload = buf.trim().slice(5).trim();
          if (payload && payload !== "[DONE]") {
            try {
              const obj = JSON.parse(payload);
              const piece = obj?.choices?.[0]?.delta?.content;
              if (typeof piece === "string" && piece.length) {
                full += piece;
                if (onDelta) onDelta(piece, full);
              }
            } catch (_) {}
          }
        }
        if (!full.trim()) throw new Error("AI 流式返回为空");
        return { text: full };
      } finally {
        if (stallTimer) clearTimeout(stallTimer);
        if (options.signal) options.signal.removeEventListener("abort", onParentAbort);
      }
    };

    try {
      const r1 = await doStreamAttempt(true);
      if (r1 && r1.retryNoThink) {
        const r2 = await doStreamAttempt(false);
        return r2.text;
      }
      return r1.text;
    } catch (err) {
      if (options.signal && options.signal.aborted) throw new Error("已手动停止 AI 任务");
      if (err && err.fatal) throw err;
      // 某些中转或弱网下流式失败，无缝降级为普通请求（保留超时收紧）
      return await chatCompletion(cfg, messages, Object.assign({}, options, {
        retries: 1,
        timeoutMs: Math.min(options.timeoutMs || 32000, 35000)
      }));
    }
  }

  function decodePartialJsonString(src, startIdx) {
    let out = "";
    let i = startIdx;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '"') return { value: out, end: i + 1, complete: true };
      if (ch === "\\") {
        if (i + 1 >= src.length) return { value: out, end: src.length, complete: false };
        const nx = src[i + 1];
        if (nx === "n") { out += "\n"; i += 2; }
        else if (nx === "r") { i += 2; }
        else if (nx === "t") { out += "\t"; i += 2; }
        else if (nx === '"' || nx === "\\" || nx === "/") { out += nx; i += 2; }
        else if (nx === "u" && i + 5 < src.length) {
          const hex = src.slice(i + 2, i + 6);
          const code = parseInt(hex, 16);
          out += isNaN(code) ? "" : String.fromCharCode(code);
          i += 6;
        } else {
          out += nx;
          i += 2;
        }
      } else {
        out += ch;
        i++;
      }
    }
    return { value: out, end: i, complete: false };
  }

  function extractPartialKillerFields(rawText) {
    const s = String(rawText || "");
    const res = {
      killer: "",
      plain: "",
      snipe: "",
      masterTen: [],
      refAns: "",
      ansMatch: true,
      confidence: "高",
      warn: ""
    };

    const strField = (key) => {
      const re = new RegExp(`"${key}"\\s*:\\s*"`);
      const m = re.exec(s);
      if (!m) return "";
      return decodePartialJsonString(s, m.index + m[0].length).value;
    };

    res.killer = strField("killer");
    res.plain = strField("plain");
    res.snipe = strField("snipe");
    res.refAns = strField("refAns");
    res.confidence = strField("confidence") || "高";
    res.warn = strField("warn");

    const am = /"ansMatch"\s*:\s*(true|false)/.exec(s);
    if (am) res.ansMatch = am[1] === "true";

    const mt = /"masterTen"\s*:\s*\[/.exec(s);
    if (mt) {
      let i = mt.index + mt[0].length;
      while (i < s.length) {
        while (i < s.length && /[\s,]/.test(s[i])) i++;
        if (i >= s.length || s[i] === "]") break;
        if (s[i] === '"') {
          const dec = decodePartialJsonString(s, i + 1);
          if (dec.value.trim()) res.masterTen.push(dec.value.trim());
          i = dec.end;
          if (!dec.complete) break;
        } else {
          break;
        }
      }
    }
    return res;
  }

  async function testConnection(cfg) {
    const reply = await chatCompletion(
      cfg,
      [
        { role: "system", content: "你是连接测试助手，只回复 OK 两个字母。" },
        { role: "user", content: "ping" }
      ],
      { temperature: 0, maxTokens: 16, action: "ping" }
    );
    return reply.trim();
  }

  /**
   * 1. AI 万能拆题（专治乱排版 Word/PDF/OCR 原始文本）
   */
  async function extractQuestionsWithAI(rawText, cfg, onProgress, signal) {
    const clean = String(rawText || "").trim();
    if (!clean) throw new Error("原始文本为空");

    // 按段落切分，每片约 3200 字符
    const chunks = splitTextIntoChunks(clean, 3200);
    const allQuestions = [];

    for (let i = 0; i < chunks.length; i++) {
      if (signal && signal.aborted) throw new Error("已停止抽取");
      if (onProgress) {
        onProgress({
          stage: "extract",
          current: i + 1,
          total: chunks.length,
          message: `AI 正在智能拆题：第 ${i + 1} / ${chunks.length} 段（已识别 ${allQuestions.length} 题）...`
        });
      }

      const sysPrompt = `你是专业大学试题结构化解析引擎。请从用户给出的原始考试/题库文本中，尽可能完整、准确地抽取出每一道试题，严格输出合法 JSON 数组（不要输出任何多余解释文字）。
支持的 type 取值：
- "single": 单选题（opts 为 ["A. ...", "B. ...", ...]；ans 为单个大写字母如 "C"）
- "multi": 多选题（opts 同上；ans 为连续大写字母如 "ACD"）
- "judge": 判断题（opts 为 ["A. 正确（√）", "B. 错误（×）"]；ans 为 "A" 表示正确、"B" 表示错误）
- "blank": 填空题（opts 为 []；stem 用 ____ 标出空位；ans 多个空用中文分号；分隔）
- "short": 简答题/名词解释/论述/病例分析（opts 为 []；ans 为清晰的参考要点）

每道题字段：
{"type":"single|multi|judge|blank|short","typeLabel":"如单选题/多选题/判断题/填空题/名词解释/简答题","chapter":"推断所属章节或模块","shared":"若有共用病例/背景则填，否则空串","stem":"完整题干（去除题号，勿泄露答案）","opts":[],"ans":"标准答案（若原文无答案则根据专业知识准确补全）","origExp":"原文解析，无则空串","cue":"一句话题眼（≤20字）","tip":"一句话秒选口诀或得分要点（≤55字）"}`;

      const content = await chatCompletion(
        cfg,
        [
          { role: "system", content: sysPrompt },
          { role: "user", content: `以下是第 ${i + 1}/${chunks.length} 段原始题库文本，请抽取全部题目并输出 JSON 数组：\n\n${chunks[i]}` }
        ],
        { temperature: 0.2, signal, action: "extract", modelOverride: isRedeemMode(cfg) ? "nd-fast" : "" }
      );

      try {
        const parsed = safeParseJSON(content);
        const arr = Array.isArray(parsed) ? parsed : (parsed.questions || []);
        arr.forEach((item) => allQuestions.push(item));
      } catch (e) {
        console.warn("AI chunk JSON parse failed:", e, content);
      }
    }

    return allQuestions;
  }

  /**
   * 2. 一键满血加工 2.0：
   *    - 倒置提速：前 8 秒先并行生成「冲刺路线 + 高频闪卡」并立刻断点保存；
   *    - 4 路并发：250 题耗时压缩至 20~45 秒；
   *    - 三层防崩：单批自动重试 2 次 -> 失败自动对半拆分抢救 -> 极端失败跳过并汇总，绝不中断！
   *    - 支持双模型分流（opts.batchModel，如批量用 qwen-flash 提速省钱）。
   */
  async function enhanceBankWithAI(bank, cfg, options, onProgress, onCheckpoint, signal) {
    const opts = Object.assign({
      enrichQuestions: true,
      onlyMissing: true,
      generateCards: true,
      generatePlan: true,
      targetDays: bank.targetDays || 7,
      cardCount: 25,
      concurrency: 4,
      batchModel: ""
    }, options);

    const effCfg = opts.batchModel ? Object.assign({}, cfg, { model: opts.batchModel }) : cfg;
    const suggestedFast = !opts.batchModel ? getSuggestedFastModel(effCfg) : "";
    const fastCfg = suggestedFast ? Object.assign({}, effCfg, { model: suggestedFast }) : effCfg;
    const defaultBatchSize = isRedeemMode(cfg) ? 15 : (Number(cfg.batchSize) || 12);
    const batchSize = Math.max(5, Math.min(20, defaultBatchSize));
    const resultSummary = { updatedQs: 0, failedQs: 0, cardsCount: 0, planDays: 0, fastErrors: [] };

    const chapCounts = {};
    bank.questions.forEach((q) => {
      chapCounts[q.chapter] = (chapCounts[q.chapter] || 0) + 1;
    });
    const sampleCues = bank.questions
      .slice(0, 75)
      .map((q) => `[${q.chapter}] ${q.cue || q.stem.slice(0, 38)} => ${q.tip || q.ans}`)
      .join("\n");

    // Step 1（前 5~10 秒极速产出）：并行先出「闪卡 + 冲刺路线」，带实时心跳、子步推进与明确报错防卡死！
    const fastTasks = [];
    const fastTotal = (opts.generateCards ? 1 : 0) + (opts.generatePlan ? 1 : 0);
    let fastDone = 0;
    let cardsFinished = false;
    let planFinished = false;
    const fastStartTs = Date.now();
    const emitFastProgress = (customMsg) => {
      if (!onProgress || !fastTotal) return;
      const elapsed = Math.max(1, Math.round((Date.now() - fastStartTs) / 1000));
      const pct = fastDone === 0 ? 8 : (fastDone < fastTotal ? 12 : 14);
      let msg = customMsg;
      if (!msg) {
        if (fastDone === 0) {
          msg = `⚡ 正在生成高频闪卡与冲刺路线（${fastCfg.model}，已耗时 ${elapsed}s）...`;
        } else if (cardsFinished && !planFinished) {
          msg = `✅ 闪卡已生成，正在收尾冲刺路线（已耗时 ${elapsed}s）...`;
        } else if (planFinished && !cardsFinished) {
          msg = `✅ 冲刺路线已生成，正在收尾闪卡（已耗时 ${elapsed}s）...`;
        } else {
          msg = `✅ 闪卡与冲刺路线已就绪（耗时 ${elapsed}s），准备继续...`;
        }
      }
      onProgress({ stage: "fast", current: fastDone, total: fastTotal, pct, message: msg });
    };

    if (opts.generateCards) {
      const targetCardCnt = Math.max(8, Math.min(25, Number(opts.cardCount) || 20));
      fastTasks.push((async () => {
        const cardPrompt = `你是高校期末考前速记专家。请基于《${bank.name}》题库高频考点，提炼 ${targetCardCnt} 张极简「题眼/秒选闪卡」。
严格返回 JSON 数组，每张卡格式：
{"cat":"模块名(3~6字)","front":"正面：核心题眼或简短设问(≤24字)","back":"背面：秒选结论或易错防坑口诀(≤48字)"}
只输出合法 JSON 数组，不要多余解释。`;
        const cardContent = await chatCompletion(
          fastCfg,
          [
            { role: "system", content: cardPrompt },
            { role: "user", content: `章节题量：${JSON.stringify(chapCounts)}\n考点抽样：\n${sampleCues.slice(0, 3200)}` }
          ],
          { temperature: 0.3, maxTokens: 2000, timeoutMs: 28000, retries: 1, signal, action: "cards", modelOverride: isRedeemMode(cfg) ? "nd-fast" : "" }
        );
        const cards = safeParseJSON(cardContent);
        if (Array.isArray(cards) && cards.length) {
          bank.flashcards = cards
            .filter((c) => c && c.front && c.back)
            .map((c) => ({
              cat: String(c.cat || "高频核心").trim(),
              front: String(c.front).trim(),
              back: String(c.back).trim()
            }));
          resultSummary.cardsCount = bank.flashcards.length;
        }
      })().catch((e) => {
        if (signal && signal.aborted) throw e;
        console.warn("Flashcards generation failed:", e);
        resultSummary.fastErrors.push("闪卡：" + (e.message || "请求超时"));
      }).finally(() => {
        cardsFinished = true;
        fastDone++;
        emitFastProgress();
      }));
    }

    if (opts.generatePlan) {
      fastTasks.push((async () => {
        const days = Math.max(2, Math.min(14, Number(opts.targetDays) || 7));
        const studyDays = days >= 3 ? days - 1 : days;
        const chapNames = Object.keys(chapCounts);
        const planPrompt = `你是期末冲刺复习规划师。请为《${bank.name}》（共 ${bank.questions.length} 题）设计 ${days} 天冲刺路线。
规则：
1. 前 ${studyDays} 天按提分性价比把全部章节分配完（每章归入 1..${studyDays} 某一天）。
2. 若总天数 >= 3，第 ${days} 天固定为「全库错题清零 & 随机模考」。
严格输出 JSON 对象（不要多余文字）：
{"chapterDayMap":{"章节名":1},"plan":[{"day":1,"title":"主题(≤12字)","focus":"核心目标(≤24字)","tips":["实操建议1"]}]}`;
        const planContent = await chatCompletion(
          fastCfg,
          [
            { role: "system", content: planPrompt },
            { role: "user", content: `章节题量：${JSON.stringify(chapCounts)}\n章节列表：${JSON.stringify(chapNames)}` }
          ],
          { temperature: 0.25, maxTokens: 1100, timeoutMs: 25000, retries: 1, signal, action: "plan", modelOverride: isRedeemMode(cfg) ? "nd-fast" : "" }
        );
        const planObj = safeParseJSON(planContent);
        if (planObj && Array.isArray(planObj.plan) && planObj.plan.length) {
          if (planObj.chapterDayMap && typeof planObj.chapterDayMap === "object") {
            bank.questions.forEach((q) => {
              const mappedDay = Number(planObj.chapterDayMap[q.chapter]);
              if (mappedDay >= 1 && mappedDay <= studyDays) q.day = mappedDay;
            });
          }
          bank.targetDays = days;
          bank.plan = planObj.plan.map((p, idx) => ({
            day: Number(p.day) || (idx + 1),
            title: String(p.title || `Day ${idx + 1} 冲刺`).trim(),
            focus: String(p.focus || "").trim(),
            tips: Array.isArray(p.tips) ? p.tips.map(String) : []
          }));
          resultSummary.planDays = bank.plan.length;
        }
      })().catch((e) => {
        if (signal && signal.aborted) throw e;
        console.warn("Plan generation failed:", e);
        resultSummary.fastErrors.push("冲刺路线：" + (e.message || "请求超时"));
      }).finally(() => {
        planFinished = true;
        fastDone++;
        emitFastProgress();
      }));
    }

    if (fastTasks.length) {
      emitFastProgress();
      const hb = setInterval(() => {
        if (signal && signal.aborted) return;
        if (fastDone < fastTotal) emitFastProgress();
      }, 1000);
      try {
        await Promise.all(fastTasks);
      } finally {
        clearInterval(hb);
      }
      if (onCheckpoint) await onCheckpoint(bank);
      if (!opts.enrichQuestions && resultSummary.fastErrors.length >= fastTotal) {
        throw new Error(
          `AI 请求未成功（${resultSummary.fastErrors[0]}）。题库本体已安全导入，可先直接刷题或检查网络/API Key 后重试。`
        );
      }
    }

    // Step 2：4 路并发批量加工题眼与秒选（带自动对半拆批抢救 + 永不中断容错）
    if (opts.enrichQuestions) {
      const targets = bank.questions.filter((q) =>
        opts.onlyMissing ? (!q.cue || !q.tip || !q.ans) : true
      );
      const batches = [];
      for (let i = 0; i < targets.length; i += batchSize) {
        batches.push(targets.slice(i, i + batchSize));
      }

      const sysPrompt = `你是资深高校期末冲刺提分教练，擅长写「极简 2 行秒懂解析」（拒绝枯燥官话）。
请针对输入的每道题，严格返回合法 JSON 数组，每个元素包含：
- "id": 原题 id（必须完全一致）
- "chapter": 更精准的简短章节名（若原 chapter 已清晰请保持）
- "ans": 若原 ans 为空务必补全准确答案；若原 ans 非空则保持不变
- "cue": 🎯 题眼（≤22字，一针见血点出题干得分关键词）
- "tip": 💡 秒选口诀/一句人话（≤65字，通俗记忆法或排错逻辑，绝不写废话）
- "warn": ⚠️ 若原标答明显有误/有争议则简短提醒（≤40字），无问题必须为空串 ""
只输出合法 JSON 数组，不要任何多余说明。`;

      async function processSlice(slice, allowSplit) {
        if (signal && signal.aborted) throw new Error("已暂停 AI 加工，已完成部分已自动保存！");
        const compactInput = slice.map((q) => ({
          id: q.id,
          type: q.type,
          chapter: q.chapter,
          shared: q.shared ? q.shared.slice(0, 160) : "",
          stem: q.stem,
          opts: q.opts,
          ans: q.ans,
          origExp: q.origExp ? q.origExp.slice(0, 120) : ""
        }));
        try {
          const content = await chatCompletion(
            effCfg,
            [
              { role: "system", content: sysPrompt },
              { role: "user", content: `科目：《${bank.name}》\n待加工题目 JSON：\n${JSON.stringify(compactInput)}` }
            ],
            { temperature: 0.25, signal, timeoutMs: 32000, retries: 1, action: "batch", modelOverride: isRedeemMode(cfg) ? "nd-fast" : "" }
          );
          const enriched = safeParseJSON(content);
          const list = Array.isArray(enriched) ? enriched : (enriched.questions || []);
          const map = {};
          list.forEach((item) => { if (item && item.id) map[item.id] = item; });

          let hitCnt = 0;
          slice.forEach((q) => {
            const hit = map[q.id];
            if (!hit) return;
            if (hit.cue) q.cue = String(hit.cue).trim();
            if (hit.tip) q.tip = String(hit.tip).trim();
            if (hit.chapter && (q.chapter === "综合章节" || !q.chapter)) {
              q.chapter = String(hit.chapter).trim();
            } else if (hit.chapter && !opts.onlyMissing) {
              q.chapter = String(hit.chapter).trim();
            }
            if (!q.ans && hit.ans) {
              q.ans = q.type === "judge"
                ? (global.AppParser.normalizeJudgeAns(hit.ans) || String(hit.ans).trim())
                : String(hit.ans).trim();
            }
            if (typeof hit.warn === "string") q.warn = hit.warn.trim();
            hitCnt++;
          });
          resultSummary.updatedQs += hitCnt;
          resultSummary.failedQs += Math.max(0, slice.length - hitCnt);
          bank.aiEnhanced = true;
        } catch (err) {
          if (signal && signal.aborted) throw err;
          if (/HTTP\s*(401|402|403|404)\b/.test(String(err && err.message))) throw err;
          // 自动对半拆分抢救（解决长批 JSON 截断或偶发解析失败）
          if (allowSplit && slice.length >= 6) {
            const mid = Math.ceil(slice.length / 2);
            await processSlice(slice.slice(0, mid), false);
            await processSlice(slice.slice(mid), false);
            return;
          }
          // 极端失败：跳过该小批不中断整个任务
          console.warn("Batch skipped after retries:", err);
          resultSummary.failedQs += slice.length;
        }
      }

      const totalBatches = batches.length;
      let nextIdx = 0;
      let doneBatches = 0;
      let saveChain = Promise.resolve();
      const isIOS = typeof navigator !== "undefined" && /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
      const maxConc = isIOS ? Math.min(3, opts.concurrency || 4) : (opts.concurrency || 4);
      const workers = Math.max(1, Math.min(maxConc, totalBatches));

      if (totalBatches > 0 && onProgress) {
        onProgress({
          stage: "questions",
          current: 0,
          total: totalBatches,
          pct: 15,
          message: `🚀 ${workers} 路并发加速加工中：共 ${targets.length} 题（${totalBatches} 批，模型 ${effCfg.model}）...`
        });
      }

      async function workerLoop() {
        while (nextIdx < totalBatches) {
          if (signal && signal.aborted) throw new Error("已暂停 AI 加工，已完成部分已自动保存！");
          const idx = nextIdx++;
          await processSlice(batches[idx], true);
          doneBatches++;
          if (onCheckpoint) {
            saveChain = saveChain.then(() => onCheckpoint(bank));
            await saveChain;
          }
          if (onProgress) {
            const pct = Math.min(98, 15 + Math.round((doneBatches / Math.max(1, totalBatches)) * 83));
            const failNote = resultSummary.failedQs ? `（跳过异常 ${resultSummary.failedQs} 题）` : "";
            onProgress({
              stage: "questions",
              current: doneBatches,
              total: totalBatches,
              pct,
              message: `🚀 ${workers} 路并发加工：已完成 ${doneBatches} / ${totalBatches} 批（已补 ${resultSummary.updatedQs} 题）${failNote}...`
            });
          }
        }
      }

      if (totalBatches > 0) {
        await Promise.all(Array.from({ length: workers }, () => workerLoop()));
      }
    }

    if (onProgress) {
      const doneMsg = resultSummary.failedQs > 0
        ? `✅ 加工完成！已补 ${resultSummary.updatedQs} 题，${resultSummary.failedQs} 题偶发异常可随时重跑补齐。`
        : "🎉 AI 满血加工全部完成！";
      onProgress({ stage: "done", current: 1, total: 1, pct: 100, message: doneMsg });
    }
    return { bank, summary: resultSummary };
  }

  /**
   * 老师讲题人设风格（彻底告别枯燥长作文）
   */
  const TUTOR_STYLES = {
    killer: {
      id: "killer",
      label: "⚡ 考场秒杀派",
      short: "⚡ 秒杀派",
      desc: "口诀 + 生活比喻 + 狙击错选 + 做一通十（默认推荐）",
      tone: "你是极受欢迎的高校期末冲刺大神，最痛恨教科书官话长作文！说话极简、带画面感和接地气生活比喻（如警察破案、炒菜、打游戏、谈恋爱），让学生 5 秒扫完顿悟、考场条件反射秒选。"
    },
    humor: {
      id: "humor",
      label: "🤣 段子人话派",
      short: "🤣 段子派",
      desc: "拟人化、谐音梗、搞笑记忆，笑完就记住",
      tone: "你是自带相声属性的宝藏学长老师，严禁端着架子念教科书！擅长把抽象名词拟人化、编超好记的谐音梗和搞笑大白话，让学生看完噗嗤一笑就死死记住考点。"
    },
    logic: {
      id: "logic",
      label: "📐 理科链路派",
      short: "📐 逻辑派",
      desc: "极简箭头推导 A→B→C + 核心公式与边界条件",
      tone: "你是顶级理科/逻辑教练，拒绝一切废话铺垫，擅长用极简因果箭头链路（A→B→C）、核心公式和一句话边界条件讲透本质区别。"
    }
  };

  function formatQuestionContext(q, bankName, userChoice, wrongTags) {
    const lines = [
      `科目：《${bankName || "期末复习"}》`,
      `题型：${q.typeLabel || q.type}`
    ];
    if (q.chapter) lines.push(`章节：${q.chapter}`);
    if (q.shared) lines.push(`共用病例/材料：${q.shared}`);
    lines.push(`题干：${q.stem}`);
    if (q.opts && q.opts.length) lines.push(`选项：\n${q.opts.join("\n")}`);
    lines.push(`题库标答：${q.ans || "（暂无标答，请独立推导）"}`);
    if (userChoice) {
      const isWrong = q.ans && String(userChoice).toUpperCase() !== String(q.ans).toUpperCase();
      lines.push(`学生刚才的作答：${userChoice}${isWrong ? "（做错了！请重点狙击这个误选）" : "（答对了）"}`);
    }
    if (Array.isArray(wrongTags) && wrongTags.length) {
      lines.push(`学生自标错因：${wrongTags.join("、")}（请务必针对该错因重点开药：如“概念混淆”重点对比易混概念，“题干看漏/审题粗心”标出陷阱关键词，“蒙对”讲清锁定正解的铁律）`);
    }
    if (q.origExp) lines.push(`原题自带解析：${q.origExp}`);
    return lines.join("\n");
  }

  /**
   * 3. 懒加载单题「4 格秒懂 AI 精讲」（流式逐格渲染 + 精简去冗余 token + 关思考链）
   */
  async function explainQuestionKiller(q, bankName, cfg, opts = {}) {
    const styleObj = TUTOR_STYLES[opts.style] || TUTOR_STYLES.killer;
    const userChoice = opts.userChoice || "";
    const isWrong = !!(userChoice && q.ans && String(userChoice).toUpperCase() !== String(q.ans).toUpperCase());

    const sysPrompt = `${styleObj.tone}
针对下面这道高校试题，输出「4 格秒懂精讲」，严格只返回合法 JSON（按以下字段顺序输出，禁止任何长篇废话）：
{
  "killer": "⚡ 秒杀大招（≤28字！点出题干1~2个得分关键词直接锁答案或顺口口诀）",
  "plain": "🧠 一句人话（≤65字！禁止抄教科书定义！用生活类比/画面感或极简箭头讲透原因）",
  "snipe": "${isWrong
    ? `🎯 狙击错选 ${userChoice}（≤52字！只聚焦对比 ${userChoice} 与正确答案的1个本质区别）`
    : "🎯 防坑排雷（≤52字！点出最易误选的1个干扰项及排除法）"}",
  "masterTen": [
    "换考法1（≤32字带答案：问「...」→ 秒选【...】）",
    "换考法2（≤32字带答案：同考点高频考法）"
  ],
  "refAns": "你推导的答案（单选A/多选ACD/判断A或B/填空简答核心答案）",
  "ansMatch": true或false（与题库标答是否一致；无标答填true）,
  "confidence": "高"或"中"或"低",
  "warn": "原标答明显有误/有争议才写（≤38字），无问题填空串"
}
只输出 JSON 对象，不要任何前后多余文字。`;

    const messages = [
      { role: "system", content: sysPrompt },
      { role: "user", content: formatQuestionContext(q, bankName, userChoice, opts.wrongTags) }
    ];

    const callOpts = {
      temperature: 0.35,
      maxTokens: 560,
      modelOverride: opts.modelOverride || "",
      action: "single",
      signal: opts.signal
    };

    const buildCardBack = (killer, plain, snipe, masterTen) => {
      const lines = [];
      if (killer) lines.push(`⚡ 秒杀大招：${killer}`);
      if (plain) lines.push(`🧠 一句人话：${plain}`);
      if (snipe) lines.push(`🎯 防坑排雷：${snipe}`);
      if (Array.isArray(masterTen) && masterTen.length) {
        lines.push("🚀 做一通十：");
        masterTen.forEach((t) => lines.push(`• ${t}`));
      }
      return lines.join("\n").trim();
    };

    let content = "";
    if (typeof opts.onPartial === "function") {
      let lastEmit = 0;
      content = await chatCompletionStream(cfg, messages, Object.assign({}, callOpts, {
        stallTimeoutMs: 18000,
        onDelta: (_piece, full) => {
          const now = Date.now();
          if (now - lastEmit < 75) return;
          lastEmit = now;
          const partial = extractPartialKillerFields(full);
          if (partial.killer || partial.plain || partial.snipe || partial.masterTen.length) {
            opts.onPartial({
              streaming: true,
              style: styleObj.id,
              styleShort: styleObj.short,
              userChoice: isWrong ? userChoice : "",
              refAns: partial.refAns || q.ans || "",
              ansMatch: partial.ansMatch,
              confidence: partial.confidence || "高",
              killer: partial.killer,
              plain: partial.plain,
              snipe: partial.snipe,
              masterTen: partial.masterTen,
              cardFront: "",
              cardBack: "",
              warn: partial.warn
            });
          }
        }
      }));
    } else {
      content = await chatCompletion(cfg, messages, Object.assign({}, callOpts, {
        timeoutMs: 32000,
        retries: 1
      }));
    }

    let parsed = null;
    try {
      parsed = safeParseJSON(content);
    } catch (_) {
      // 若偶发被截断或末尾括号缺失，降级使用字段提取器兜底，绝不让用户白等！
      parsed = extractPartialKillerFields(content);
      if (!parsed.killer && !parsed.plain) throw new Error("AI 返回格式异常，请重试");
    }

    const killer = String(parsed.killer || "").trim();
    const plain = String(parsed.plain || "").trim();
    const snipe = String(parsed.snipe || "").trim();
    const masterTen = Array.isArray(parsed.masterTen) ? parsed.masterTen.map((s) => String(s).trim()).filter(Boolean) : [];
    const fallbackFront = (q.cue && q.cue.length >= 5) ? q.cue : String(q.stem || "").replace(/\s+/g, " ").trim().slice(0, 40);

    return {
      streaming: false,
      style: styleObj.id,
      styleShort: styleObj.short,
      userChoice: isWrong ? userChoice : "",
      refAns: String(parsed.refAns || q.ans || "").trim(),
      ansMatch: parsed.ansMatch !== false,
      confidence: String(parsed.confidence || "高").trim(),
      killer,
      plain,
      snipe,
      masterTen,
      cardFront: String(parsed.cardFront || fallbackFront).trim(),
      cardBack: String(parsed.cardBack || buildCardBack(killer, plain, snipe, masterTen)).trim(),
      warn: String(parsed.warn || "").trim()
    };
  }

  /**
   * 3b. 同考点变式小题生成（真·做一通十即时验收）
   */
  async function generateVariantQuestion(q, bankName, cfg, killerDraft) {
    const masterHint = killerDraft && Array.isArray(killerDraft.masterTen) && killerDraft.masterTen.length
      ? `\n刚刚总结的「做一通十」扩展考点：\n${killerDraft.masterTen.join("\n")}`
      : "";
    const sysPrompt = `你是高校期末出题教练。请基于下面这道原题的核心考点，现场出 1 道「换了问法/挖了同类坑」的 4 选 1 单选变式小题，用来立刻检验学生是否真的“做一道通十道”。
严格只返回合法 JSON：
{
  "stem": "新题干（与原题不能完全一样，换个角度或考同一知识全家桶的兄弟概念）",
  "opts": ["A. 选项1", "B. 选项2", "C. 选项3", "D. 选项4"],
  "ans": "A或B或C或D",
  "explain": "一句话人话核对（≤55字，点出怎么用刚学的秒杀大招秒选）"
}`;
    const content = await chatCompletion(
      cfg,
      [
        { role: "system", content: sysPrompt },
        { role: "user", content: formatQuestionContext(q, bankName, "") + masterHint }
      ],
      { temperature: 0.5, action: "variant" }
    );
    const d = safeParseJSON(content);
    return {
      stem: String(d.stem || "").trim(),
      opts: Array.isArray(d.opts) ? d.opts.map(String) : [],
      ans: String(d.ans || "").trim().toUpperCase().replace(/[^A-D]/g, "").slice(0, 1) || "A",
      explain: String(d.explain || "").trim()
    };
  }

  /**
   * 3c. 多轮「问 AI 老师」互动答疑（自动附带本题上下文，问到懂为止）
   */
  async function askTutorChat(q, bankName, history, userMsg, cfg, opts = {}) {
    const styleObj = TUTOR_STYLES[opts.style] || TUTOR_STYLES.killer;
    const killerCtx = opts.killerDraft
      ? `\n本题已生成的精讲：\n- 秒杀：${opts.killerDraft.killer || ""}\n- 人话：${opts.killerDraft.plain || ""}\n- 排雷：${opts.killerDraft.snipe || ""}`
      : (q.cue || q.tip ? `\n题库已有提示：题眼「${q.cue || ""}」；秒选「${q.tip || ""}」` : "");

    const sysPrompt = `${styleObj.tone}
你现在正在一对一辅导学生搞懂下面这道题，学生可能会连续追问直到彻底理解。
回答原则：
1. 说人话！优先用生活中的形象例子、对比表格或 1-2-3 极简要点回答，禁止照搬枯燥教材大长段；
2. 每次回复尽量控制在 160 字以内，重点用 **加粗** 标出，手机上一眼好读；
3. 如果学生说“还是不懂”，立刻换一个更接地气的类比重新讲，千万别重复上一遍的原话。

【当前题目完整上下文】：
${formatQuestionContext(q, bankName, opts.userChoice || "", opts.wrongTags)}${killerCtx}`;

    const messages = [{ role: "system", content: sysPrompt }];
    (history || []).slice(-10).forEach((m) => {
      if (m && (m.role === "user" || m.role === "assistant") && m.content) {
        messages.push({ role: m.role, content: m.content });
      }
    });
    messages.push({ role: "user", content: userMsg });

    if (typeof opts.onPartial === "function") {
      let lastEmit = 0;
      return await chatCompletionStream(cfg, messages, {
        temperature: 0.45,
        maxTokens: 450,
        modelOverride: opts.modelOverride || "",
        action: "tutor",
        stallTimeoutMs: 18000,
        onDelta: (_piece, full) => {
          const now = Date.now();
          if (now - lastEmit < 65) return;
          lastEmit = now;
          opts.onPartial(full);
        }
      });
    }
    return await chatCompletion(cfg, messages, {
      temperature: 0.45,
      maxTokens: 450,
      modelOverride: opts.modelOverride || "",
      action: "tutor",
      timeoutMs: 30000,
      retries: 1
    });
  }

  /**
   * 兼容旧版单题调用
   */
  async function explainSingleQuestion(q, bankName, cfg) {
    const k = await explainQuestionKiller(q, bankName, cfg, {});
    return {
      ans: k.refAns,
      cue: k.killer,
      tip: k.plain,
      detail: k.snipe,
      warn: k.warn
    };
  }

  /**
   * 4. 简答题 AI 智能批改打分
   */
  async function gradeShortAnswer(q, userAnswer, cfg) {
    const sysPrompt = `你是严格但友善的高校阅卷老师。请对比「参考答案」给「学生作答」打分（0~100分），严格输出 JSON：
{"score":85,"pass":true,"matched":["答对的得分点1"],"missed":["遗漏或写错的关键词1"],"comment":"一句话改进建议（≤60字）"}`;

    const content = await chatCompletion(
      cfg,
      [
        { role: "system", content: sysPrompt },
        { role: "user", content: `题目：${q.stem}\n参考答案：${q.ans}\n学生作答：${userAnswer}` }
      ],
      { temperature: 0.2, action: "grade" }
    );
    return safeParseJSON(content);
  }

  /**
   * 5. 零 Key 提示词接力（免费网页 AI 闭环）
   */
  function splitTextIntoChunks(text, maxChars) {
    const paras = String(text || "").split(/\n+/);
    const chunks = [];
    let buf = "";
    for (const p of paras) {
      if ((buf.length + p.length + 1) > maxChars && buf.length > 0) {
        chunks.push(buf);
        buf = p;
      } else {
        buf += (buf ? "\n" : "") + p;
      }
    }
    if (buf) chunks.push(buf);
    return chunks.length ? chunks : [""];
  }

  function buildExtractRelayPrompt(rawText, subjectName) {
    return `请把下面这份《${subjectName || "期末复习"}》原始题库整理成标准 JSON，直接输出一个 JSON 代码块（不要写额外废话），格式如下：
\`\`\`json
{
  "name": "${subjectName || "我的期末冲刺"}",
  "questions": [
    {
      "type": "single|multi|judge|blank|short",
      "typeLabel": "单选题/多选题/判断题/填空题/简答题/名词解释",
      "chapter": "所属章节名",
      "shared": "如有共用病例填这里，否则空串",
      "stem": "完整题干（去除原题号）",
      "opts": ["A. 选项1", "B. 选项2", "C. 选项3", "D. 选项4"],
      "ans": "单选如C，多选如ACD，判断A对/B错，填空多空用；隔开，简答写要点",
      "origExp": "原文解析，无则空串",
      "cue": "一句话题眼（≤20字）",
      "tip": "一句话秒选口诀或得分要点（≤60字）",
      "warn": "如发现原答案有争议则提醒，否则空串"
    }
  ],
  "flashcards": [
    {"cat": "模块名", "front": "高频考点提问", "back": "核心速记口诀/答案"}
  ]
}
\`\`\`
要求：保留全部原题，不要省略！

【以下是原始题库内容】：
${rawText}`;
  }

  function buildEnhanceRelayPrompt(bank, startIdx, count, includeMeta) {
    const slice = bank.questions.slice(startIdx, startIdx + count).map((q) => ({
      id: q.id,
      type: q.type,
      chapter: q.chapter,
      stem: q.stem,
      opts: q.opts,
      ans: q.ans
    }));
    const metaPart = includeMeta
      ? `,\n  "flashcards": [{"cat":"模块","front":"正面高频提问","back":"背面口诀/速记"}] (请生成15~25张高频闪卡),\n  "plan": [{"day":1,"title":"主题","focus":"重点","tips":["建议1","建议2"]}] (请规划 ${bank.targetDays || 7} 天冲刺路线)`
      : "";

    return `请帮我为《${bank.name}》的这批题目生成「🎯题眼(cue)」「💡一句话秒选/口诀(tip)」「章节归类(chapter)」「争议提醒(warn)」，如果某题 ans 为空请顺手补全答案。
请严格输出一个 JSON 代码块（id 必须与输入完全一致）：
\`\`\`json
{
  "updates": [
    {"id": "原题id", "chapter": "章节名", "ans": "答案", "cue": "≤20字题眼", "tip": "≤60字秒选口诀", "warn": ""}
  ]${metaPart}
}
\`\`\`

【待加工题目（第 ${startIdx + 1} ~ ${startIdx + slice.length} 题）】：
${JSON.stringify(slice)}`;
  }

  function mergeEnhanceRelayJSON(bank, jsonText) {
    const data = safeParseJSON(jsonText);
    let updatedQ = 0;
    let addedCards = 0;
    let updatedPlan = false;

    const updates = Array.isArray(data) ? data : (data.updates || data.questions || []);
    const map = {};
    updates.forEach((u) => { if (u && u.id) map[u.id] = u; });

    bank.questions.forEach((q) => {
      const hit = map[q.id];
      if (!hit) return;
      if (hit.cue) q.cue = String(hit.cue).trim();
      if (hit.tip) q.tip = String(hit.tip).trim();
      if (hit.chapter) q.chapter = String(hit.chapter).trim();
      if (!q.ans && hit.ans) q.ans = String(hit.ans).trim();
      if (typeof hit.warn === "string") q.warn = hit.warn.trim();
      updatedQ++;
    });

    if (data && Array.isArray(data.flashcards) && data.flashcards.length) {
      const existingFronts = new Set((bank.flashcards || []).map((f) => f.front));
      bank.flashcards = bank.flashcards || [];
      data.flashcards.forEach((c) => {
        if (c && c.front && c.back && !existingFronts.has(c.front)) {
          bank.flashcards.push({
            cat: String(c.cat || "高频题眼").trim(),
            front: String(c.front).trim(),
            back: String(c.back).trim()
          });
          addedCards++;
        }
      });
    }

    if (data && Array.isArray(data.plan) && data.plan.length) {
      bank.plan = data.plan.map((p, idx) => ({
        day: Number(p.day) || (idx + 1),
        title: String(p.title || `Day ${idx + 1}`).trim(),
        focus: String(p.focus || "").trim(),
        tips: Array.isArray(p.tips) ? p.tips.map(String) : []
      }));
      bank.targetDays = bank.plan.length;
      updatedPlan = true;
    }

    if (updatedQ > 0 || addedCards > 0 || updatedPlan) {
      bank.aiEnhanced = true;
    }
    return { updatedQ, addedCards, updatedPlan };
  }

  global.AppAI = {
    RELAY_API_BASE,
    PRESETS,
    TUTOR_STYLES,
    isRedeemMode,
    normalizeRedeemCode,
    checkRedeemCode,
    getSuggestedFastModel,
    safeParseJSON,
    testConnection,
    extractQuestionsWithAI,
    enhanceBankWithAI,
    explainQuestionKiller,
    generateVariantQuestion,
    askTutorChat,
    explainSingleQuestion,
    gradeShortAnswer,
    splitTextIntoChunks,
    buildExtractRelayPrompt,
    buildEnhanceRelayPrompt,
    mergeEnhanceRelayJSON
  };
})(window);
