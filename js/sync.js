/**
 * sync.js - 暖灯多设备云同步引擎（专属口令 · 分层增量 · 时间戳双向合并）
 * - 进度层（做题记录 / 错题 / 收藏 / 闪卡 / 每日刷题数）：仅几 KB，0.5s 静默双向合并
 * - 题库层（自定义导入题库 / AI 精讲 / 改名章节）：按内容指纹比对，仅传有变更的题库
 * - 隐私安全：口令仅以 SHA-256 隔离数据，绝不自动上传用户的 AI API Key
 */
(function (global) {
  const Store = global.AppStore;
  const SYNC_CFG_KEY = "sqs_cloud_sync_v1";
  const DEFAULT_API_BASE = "https://api.nuandeng.top";
  const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

  let syncing = false;
  let autoTimer = null;
  let pendingChange = false;
  let statusListeners = [];

  function getConfig() {
    try {
      const raw = JSON.parse(localStorage.getItem(SYNC_CFG_KEY) || "null");
      if (raw && typeof raw === "object") {
        return {
          syncKey: String(raw.syncKey || "").trim(),
          autoSync: raw.autoSync !== false,
          apiBase: String(raw.apiBase || DEFAULT_API_BASE).replace(/\/+$/, ""),
          lastSyncAt: Number(raw.lastSyncAt) || 0,
          lastSummary: raw.lastSummary || null,
          lastError: raw.lastError || ""
        };
      }
    } catch (e) {}
    return {
      syncKey: "",
      autoSync: true,
      apiBase: DEFAULT_API_BASE,
      lastSyncAt: 0,
      lastSummary: null,
      lastError: ""
    };
  }

  function saveConfig(patch) {
    const next = Object.assign(getConfig(), patch || {});
    next.apiBase = String(next.apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
    try {
      localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(next));
    } catch (e) {}
    emitStatus();
    return next;
  }

  function normalizeSyncCode(raw) {
    return String(raw || "")
      .trim()
      .toUpperCase()
      .replace(/[\s]+/g, "");
  }

  function generateSyncCode() {
    const rand = new Uint8Array(12);
    if (global.crypto && typeof global.crypto.getRandomValues === "function") {
      global.crypto.getRandomValues(rand);
    } else {
      for (let i = 0; i < rand.length; i++) rand[i] = Math.floor(Math.random() * 256);
    }
    let chars = "";
    for (let i = 0; i < rand.length; i++) {
      chars += ALPHABET[rand[i] % ALPHABET.length];
    }
    return `ND-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  }

  function isBound() {
    return normalizeSyncCode(getConfig().syncKey).length >= 8;
  }

  function isSyncing() {
    return syncing;
  }

  function onStatusChange(fn) {
    if (typeof fn === "function") statusListeners.push(fn);
  }

  function emitStatus(extra) {
    const snap = Object.assign({ syncing, bound: isBound() }, getConfig(), extra || {});
    for (const fn of statusListeners) {
      try { fn(snap); } catch (e) {}
    }
  }

  // 快速确定性双 32-bit FNV-1a 内容指纹（排除易变的 updatedAt 字段）
  function computeBankHash(bank) {
    const payload = JSON.stringify({
      id: bank.id,
      name: bank.name || "",
      icon: bank.icon || "",
      targetDays: bank.targetDays || 7,
      isOfficial: !!bank.isOfficial,
      officialOrder: bank.officialOrder || 0,
      questions: bank.questions || [],
      flashcards: bank.flashcards || [],
      plan: bank.plan || []
    });
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < payload.length; i++) {
      const c = payload.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (c + (i & 255));
      h2 = Math.imul(h2, 0x01000193);
    }
    return (
      ((h1 >>> 0).toString(16).padStart(8, "0")) +
      ((h2 >>> 0).toString(16).padStart(8, "0")) +
      "_" +
      payload.length.toString(36)
    );
  }

  async function apiFetch(path, opts, cfg) {
    const base = (cfg && cfg.apiBase) || DEFAULT_API_BASE;
    const syncKey = normalizeSyncCode(cfg && cfg.syncKey);
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutMs = (opts && opts.timeoutMs) || 18000;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const headers = Object.assign(
        {
          "Content-Type": "application/json",
          "X-Sync-Key": syncKey
        },
        (opts && opts.headers) || {}
      );
      const resp = await fetch(base + path, {
        method: (opts && opts.method) || "GET",
        headers,
        body: opts && opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.ok === false) {
        throw new Error(data.error || `云端同步请求失败（HTTP ${resp.status}）`);
      }
      return data;
    } catch (e) {
      if (e && e.name === "AbortError") {
        throw new Error("连接云端超时，请稍后重试（不影响离线刷题）");
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function testHealth(apiBase) {
    const base = String(apiBase || getConfig().apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
    const resp = await fetch(base + "/api/health?t=" + Date.now(), { cache: "no-store" });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    return resp.json();
  }

  /**
   * 执行一次完整的分层双向云同步
   */
  async function syncNow(options) {
    const opts = options || {};
    const cfg = getConfig();
    const syncKey = normalizeSyncCode(cfg.syncKey);
    if (syncKey.length < 8) {
      throw new Error("请先生成或绑定同步口令（至少 8 位）");
    }
    if (syncing) {
      return { skipped: true, reason: "already_syncing" };
    }

    syncing = true;
    pendingChange = false;
    emitStatus({ step: "正在连接云端比对..." });
    const report = (msg) => {
      if (typeof opts.onProgress === "function") opts.onProgress(msg);
      emitStatus({ step: msg });
    };

    try {
      // 1. 收集本地题库摘要与删除墓碑
      const localBanks = await Store.listBanks();
      const localBankMap = new Map();
      const clientBanksMeta = {};
      for (const b of localBanks) {
        const hash = computeBankHash(b);
        localBankMap.set(b.id, { bank: b, hash });
        clientBanksMeta[b.id] = {
          hash,
          updatedAt: Number(b.updatedAt) || Number(b.createdAt) || 1,
          deleted: false
        };
      }
      const deletedMap = Store.getDeletedBanksMap();
      for (const [id, delTs] of Object.entries(deletedMap)) {
        if (!clientBanksMeta[id]) {
          clientBanksMeta[id] = {
            hash: "",
            updatedAt: Number(delTs) || 1,
            deleted: true
          };
        }
      }

      // 2. 握手：一次请求完成全量比对 + 拉取云端进度
      report("正在比对云端进度与题库...");
      const hs = await apiFetch(
        "/api/sync/handshake",
        {
          method: "POST",
          body: { banks: clientBanksMeta }
        },
        cfg
      );

      let downloadedBanks = 0;
      let uploadedBanks = 0;
      let deletedLocally = 0;

      // 3. 应用远端删除墓碑
      for (const item of hs.remoteDeleted || []) {
        if (item && item.bankId && localBankMap.has(item.bankId)) {
          await Store.deleteBankRaw(item.bankId, item.deletedAt);
          localBankMap.delete(item.bankId);
          deletedLocally++;
        }
      }

      // 4. 下载云端新增或更新的题库
      const needDownload = Array.isArray(hs.needDownload) ? hs.needDownload : [];
      for (let i = 0; i < needDownload.length; i++) {
        const bankId = needDownload[i];
        report(`正在下载题库（${i + 1}/${needDownload.length}）...`);
        const res = await apiFetch(`/api/sync/bank/${encodeURIComponent(bankId)}`, { method: "GET", timeoutMs: 30000 }, cfg);
        if (res.deleted) {
          await Store.deleteBankRaw(bankId, res.updatedAt);
          deletedLocally++;
        } else if (res.bank && res.bank.id) {
          res.bank.updatedAt = Number(res.updatedAt) || res.bank.updatedAt || Date.now();
          await Store.putBankRaw(res.bank);
          downloadedBanks++;
        }
      }

      // 5. 上传本地新增、修改或删除的题库
      const needUpload = Array.isArray(hs.needUpload) ? hs.needUpload : [];
      for (let i = 0; i < needUpload.length; i++) {
        const bankId = needUpload[i];
        report(`正在上传题库（${i + 1}/${needUpload.length}）...`);
        const localItem = localBankMap.get(bankId);
        if (localItem) {
          await apiFetch(
            `/api/sync/bank/${encodeURIComponent(bankId)}`,
            {
              method: "PUT",
              timeoutMs: 30000,
              body: {
                hash: localItem.hash,
                updatedAt: Number(localItem.bank.updatedAt) || Date.now(),
                deleted: false,
                bank: localItem.bank
              }
            },
            cfg
          );
          uploadedBanks++;
        } else if (deletedMap[bankId]) {
          await apiFetch(
            `/api/sync/bank/${encodeURIComponent(bankId)}`,
            {
              method: "PUT",
              body: {
                hash: "",
                updatedAt: Number(deletedMap[bankId]) || Date.now(),
                deleted: true
              }
            },
            cfg
          );
        }
      }

      // 6. 双向合并刷题进度、错题本、收藏、闪卡与每日统计
      report("正在合并做题进度与错题本...");
      const localProgList = await Store.getAllProgress();
      const localProgMap = new Map(localProgList.map((p) => [p.bankId, p]));
      const remoteProg = (hs.serverProgress && typeof hs.serverProgress === "object") ? hs.serverProgress : {};
      const remoteByBank = (remoteProg.byBank && typeof remoteProg.byBank === "object") ? remoteProg.byBank : {};

      const mergedByBank = {};
      const allProgIds = new Set([...localProgMap.keys(), ...Object.keys(remoteByBank)]);
      let totalMergedAnswers = 0;

      for (const bankId of allProgIds) {
        const lp = localProgMap.get(bankId) || null;
        const rp = remoteByBank[bankId] || null;
        const merged = Store.mergeProgressObjects(lp, rp);
        merged.bankId = bankId;
        await Store.saveProgress(merged, { silent: true });
        mergedByBank[bankId] = merged;
        totalMergedAnswers += Object.keys(merged.answers || {}).length;
      }

      // 合并今日刷题统计
      const localDaily = Store.getDailyStatsRaw();
      const remoteDaily = remoteProg.dailyStats || null;
      let mergedDaily = localDaily;
      if (remoteDaily && remoteDaily.date) {
        if (!localDaily || remoteDaily.date > localDaily.date) {
          mergedDaily = remoteDaily;
        } else if (remoteDaily.date === localDaily.date) {
          mergedDaily = {
            date: localDaily.date,
            count: Math.max(Number(localDaily.count) || 0, Number(remoteDaily.count) || 0)
          };
        }
      }
      if (mergedDaily) Store.saveDailyStatsRaw(mergedDaily);

      // 合并非敏感外观与考试日期偏好（绝不同步 AI Key）
      const localPrefs = Store.getPrefs() || {};
      const remotePrefs = (remoteProg.prefs && typeof remoteProg.prefs === "object") ? remoteProg.prefs : {};
      const mergedPrefs = Object.assign({}, localPrefs);
      if (!mergedPrefs.examDate && remotePrefs.examDate) mergedPrefs.examDate = remotePrefs.examDate;
      if (!mergedPrefs.tutorStyle && remotePrefs.tutorStyle) mergedPrefs.tutorStyle = remotePrefs.tutorStyle;
      Store.savePrefs(mergedPrefs);

      // 合并已删除的官方题库记录
      const mergedDelOfficial = new Set([
        ...Store.getDeletedOfficialSet(),
        ...(Array.isArray(remoteProg.deletedOfficial) ? remoteProg.deletedOfficial : [])
      ]);
      // 如果某个官方题库当前已重新存在本地，移除删除标记
      const latestLocalBanks = await Store.listBanks();
      latestLocalBanks.forEach((b) => mergedDelOfficial.delete(b.id));
      Store.saveDeletedOfficialSet(mergedDelOfficial);

      const finalProgressPayload = {
        byBank: mergedByBank,
        dailyStats: mergedDaily || null,
        prefs: {
          examDate: mergedPrefs.examDate || "",
          tutorStyle: mergedPrefs.tutorStyle || ""
        },
        deletedOfficial: [...mergedDelOfficial]
      };
      const nowTs = Date.now();
      await apiFetch(
        "/api/sync/progress",
        {
          method: "POST",
          body: {
            progress: finalProgressPayload,
            updatedAt: nowTs
          }
        },
        cfg
      );

      const summary = {
        uploadedBanks,
        downloadedBanks,
        deletedLocally,
        bankCount: latestLocalBanks.length,
        totalMergedAnswers,
        at: nowTs
      };
      saveConfig({ lastSyncAt: nowTs, lastSummary: summary, lastError: "" });
      return Object.assign({ ok: true }, summary);
    } catch (e) {
      const msg = (e && e.message) || "云同步失败";
      saveConfig({ lastError: msg });
      throw e;
    } finally {
      syncing = false;
      emitStatus({ step: "" });
      if (pendingChange && getConfig().autoSync && isBound()) {
        scheduleAutoSync("progress");
      }
    }
  }

  function scheduleAutoSync(kind) {
    const cfg = getConfig();
    if (!isBound() || !cfg.autoSync) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    if (syncing) {
      pendingChange = true;
      return;
    }
    if (autoTimer) clearTimeout(autoTimer);
    const delay = kind === "bank" ? 3500 : 12000;
    autoTimer = setTimeout(() => {
      autoTimer = null;
      syncNow({ reason: "auto" }).catch(() => {});
    }, delay);
  }

  function flushAutoSyncOnHide() {
    if (!isBound() || !getConfig().autoSync) return;
    if (!autoTimer && !pendingChange) return;
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
    if (!syncing && (typeof navigator === "undefined" || navigator.onLine !== false)) {
      syncNow({ reason: "hide" }).catch(() => {});
    }
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        flushAutoSyncOnHide();
      } else if (document.visibilityState === "visible" && isBound() && getConfig().autoSync) {
        const cfg = getConfig();
        // 切回前台且距离上次同步超过 2 分钟时自动静默拉取最新进度
        if (Date.now() - (cfg.lastSyncAt || 0) > 120000) {
          syncNow({ reason: "resume" }).catch(() => {});
        }
      }
    });
  }

  global.AppSync = {
    DEFAULT_API_BASE,
    getConfig,
    saveConfig,
    normalizeSyncCode,
    generateSyncCode,
    isBound,
    isSyncing,
    onStatusChange,
    computeBankHash,
    testHealth,
    syncNow,
    scheduleAutoSync
  };
})(window);
