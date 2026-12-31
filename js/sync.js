/**
 * sync.js - 暖灯多设备极速云同步引擎（v4.11）
 * - 极速体验：启动 150ms 即拉取、握手回来 0.3s 先合并刷屏、切回前台 >5s 自动拉取并刷新页面
 * - 零丢记录：答题 2.5s 自动上传、切后台/锁屏通过 keepalive 抢传、无变更跳过冗余回传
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
  let syncedListeners = [];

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

  function onSynced(fn) {
    if (typeof fn === "function") syncedListeners.push(fn);
  }

  function emitStatus(extra) {
    const snap = Object.assign({ syncing, bound: isBound() }, getConfig(), extra || {});
    for (const fn of statusListeners) {
      try { fn(snap); } catch (e) {}
    }
  }

  function emitSynced(info) {
    for (const fn of syncedListeners) {
      try { fn(info); } catch (e) {}
    }
  }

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
    const timeoutMs = (opts && opts.timeoutMs) || 16000;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const headers = Object.assign(
        {
          "Content-Type": "application/json",
          "X-Sync-Key": syncKey
        },
        (opts && opts.headers) || {}
      );
      const bodyStr = opts && opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
      const fetchInit = {
        method: (opts && opts.method) || "GET",
        headers,
        body: bodyStr,
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined
      };
      if (opts && opts.keepalive && (!bodyStr || bodyStr.length < 60000)) {
        fetchInit.keepalive = true;
      }
      const resp = await fetch(base + path, fetchInit);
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

  async function runParallel(items, limit, workerFn) {
    let idx = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (idx < items.length) {
        const cur = idx++;
        await workerFn(items[cur], cur);
      }
    });
    await Promise.all(runners);
  }

  function stripProgressImagesForCloud(byBank) {
    const out = {};
    for (const [bankId, prog] of Object.entries(byBank || {})) {
      if (!prog || typeof prog !== "object") continue;
      const copy = Object.assign({}, prog);
      if (prog.notes && typeof prog.notes === "object") {
        const lightNotes = {};
        for (const [qid, n] of Object.entries(prog.notes)) {
          if (!n || typeof n !== "object") continue;
          const entry = { text: String(n.text || ""), ts: Number(n.ts) || 1 };
          if (n.cleared === true && !entry.text.trim()) entry.cleared = true;
          if (entry.text.trim() || entry.cleared) lightNotes[qid] = entry;
        }
        copy.notes = lightNotes;
      }
      out[bankId] = copy;
    }
    return out;
  }

  /**
   * 合并进度层（0.3s 优先完成并即时刷新页面，不必等大题库传完）
   */
  async function mergeAndPersistProgress(serverProgress) {
    const localProgList = await Store.getAllProgress();
    const localProgMap = new Map(localProgList.map((p) => [p.bankId, p]));
    const remoteProg = (serverProgress && typeof serverProgress === "object") ? serverProgress : {};
    const remoteByBank = (remoteProg.byBank && typeof remoteProg.byBank === "object") ? remoteProg.byBank : {};

    const mergedByBank = {};
    const allProgIds = new Set([...localProgMap.keys(), ...Object.keys(remoteByBank)]);
    let totalMergedAnswers = 0;
    let localChanged = false;

    for (const bankId of allProgIds) {
      const lp = localProgMap.get(bankId) || null;
      const rp = remoteByBank[bankId] || null;
      const merged = Store.mergeProgressObjects(lp, rp);
      merged.bankId = bankId;
      const beforeStr = lp ? JSON.stringify(lp) : "";
      const afterStr = JSON.stringify(merged);
      if (beforeStr !== afterStr) {
        await Store.saveProgress(merged, { silent: true });
        localChanged = true;
      }
      mergedByBank[bankId] = merged;
      totalMergedAnswers += Object.keys(merged.answers || {}).length;
    }

    const localDaily = Store.getDailyStatsRaw();
    const remoteDaily = remoteProg.dailyStats || null;
    let mergedDaily = localDaily;
    if (remoteDaily && remoteDaily.date) {
      if (!localDaily || remoteDaily.date > localDaily.date) {
        mergedDaily = remoteDaily;
        localChanged = true;
      } else if (remoteDaily.date === localDaily.date && (Number(remoteDaily.count) || 0) > (Number(localDaily.count) || 0)) {
        mergedDaily = { date: localDaily.date, count: Number(remoteDaily.count) || 0 };
        localChanged = true;
      }
    }
    if (mergedDaily) Store.saveDailyStatsRaw(mergedDaily);

    const localPrefs = Store.getPrefs() || {};
    const remotePrefs = (remoteProg.prefs && typeof remoteProg.prefs === "object") ? remoteProg.prefs : {};
    const mergedPrefs = Object.assign({}, localPrefs);
    if (!mergedPrefs.examDate && remotePrefs.examDate) {
      mergedPrefs.examDate = remotePrefs.examDate;
      localChanged = true;
    }
    if (!mergedPrefs.tutorStyle && remotePrefs.tutorStyle) {
      mergedPrefs.tutorStyle = remotePrefs.tutorStyle;
      localChanged = true;
    }
    if (Array.isArray(remotePrefs.customWrongTags) && remotePrefs.customWrongTags.length) {
      const mergedCustom = [...new Set([...(Array.isArray(mergedPrefs.customWrongTags) ? mergedPrefs.customWrongTags : []), ...remotePrefs.customWrongTags])].slice(0, 12);
      if (JSON.stringify(mergedCustom) !== JSON.stringify(mergedPrefs.customWrongTags || [])) {
        mergedPrefs.customWrongTags = mergedCustom;
        localChanged = true;
      }
    }
    Store.savePrefs(mergedPrefs);

    const mergedDelOfficial = new Set([
      ...Store.getDeletedOfficialSet(),
      ...(Array.isArray(remoteProg.deletedOfficial) ? remoteProg.deletedOfficial : [])
    ]);
    const latestLocalBanks = await Store.listBanks();
    latestLocalBanks.forEach((b) => mergedDelOfficial.delete(b.id));
    Store.saveDeletedOfficialSet(mergedDelOfficial);

    const finalProgressPayload = {
      byBank: stripProgressImagesForCloud(mergedByBank),
      dailyStats: mergedDaily || null,
      prefs: {
        examDate: mergedPrefs.examDate || "",
        tutorStyle: mergedPrefs.tutorStyle || "",
        customWrongTags: Array.isArray(mergedPrefs.customWrongTags) ? mergedPrefs.customWrongTags : []
      },
      deletedOfficial: [...mergedDelOfficial]
    };

    const needsPush = JSON.stringify(finalProgressPayload) !== JSON.stringify(serverProgress || {});
    return { finalProgressPayload, totalMergedAnswers, localChanged, needsPush };
  }

  /**
   * 执行一次极速分层双向云同步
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

      // 2. 握手：一次轻量请求（~0.3s）拿到云端进度 + 差异题库清单
      report("正在比对云端进度与题库...");
      const hs = await apiFetch(
        "/api/sync/handshake",
        {
          method: "POST",
          body: { banks: clientBanksMeta }
        },
        cfg
      );

      // 3. 极速优先：握手一回来立刻先把进度层合并落盘并通知 UI 刷新（用户 0.3s 即见最新进度！）
      const progResult = await mergeAndPersistProgress(hs.serverProgress);
      if (progResult.localChanged) {
        emitSynced({ stage: "progress", reason: opts.reason || "auto", localChanged: true });
      }

      let downloadedBanks = 0;
      let uploadedBanks = 0;
      let deletedLocally = 0;

      // 4. 应用远端删除墓碑
      for (const item of hs.remoteDeleted || []) {
        if (item && item.bankId && localBankMap.has(item.bankId)) {
          await Store.deleteBankRaw(item.bankId, item.deletedAt);
          localBankMap.delete(item.bankId);
          deletedLocally++;
        }
      }

      // 5. 并发下载云端新增或更新的题库（3 路并发）
      const needDownload = Array.isArray(hs.needDownload) ? hs.needDownload : [];
      if (needDownload.length) {
        report(`正在并发拉取 ${needDownload.length} 个题库...`);
        await runParallel(needDownload, 3, async (bankId) => {
          const res = await apiFetch(`/api/sync/bank/${encodeURIComponent(bankId)}`, { method: "GET", timeoutMs: 30000 }, cfg);
          if (res.deleted) {
            await Store.deleteBankRaw(bankId, res.updatedAt);
            deletedLocally++;
          } else if (res.bank && res.bank.id) {
            res.bank.updatedAt = Number(res.updatedAt) || res.bank.updatedAt || Date.now();
            await Store.putBankRaw(res.bank);
            downloadedBanks++;
          }
        });
      }

      // 6. 并发上传本地新增、修改或删除的题库（3 路并发）
      const needUpload = Array.isArray(hs.needUpload) ? hs.needUpload : [];
      if (needUpload.length) {
        report(`正在并发上传 ${needUpload.length} 个题库...`);
        await runParallel(needUpload, 3, async (bankId) => {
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
        });
      }

      // 7. 仅当进度确实有变化或有题库变动时才回传进度（只读打开平板省掉整整 1 次往返！）
      const nowTs = Date.now();
      let finalTotalAnswers = progResult.totalMergedAnswers;
      if (progResult.needsPush || downloadedBanks > 0 || deletedLocally > 0) {
        const reMerged = (downloadedBanks > 0 || deletedLocally > 0)
          ? await mergeAndPersistProgress(hs.serverProgress)
          : progResult;
        finalTotalAnswers = reMerged.totalMergedAnswers;
        if (reMerged.needsPush) {
          await apiFetch(
            "/api/sync/progress",
            {
              method: "POST",
              keepalive: opts.reason === "hide",
              body: {
                progress: reMerged.finalProgressPayload,
                updatedAt: nowTs
              }
            },
            cfg
          );
        }
      }

      const latestBanks = await Store.listBanks();
      const summary = {
        uploadedBanks,
        downloadedBanks,
        deletedLocally,
        bankCount: latestBanks.length,
        totalMergedAnswers: finalTotalAnswers,
        at: nowTs
      };
      saveConfig({ lastSyncAt: nowTs, lastSummary: summary, lastError: "" });
      const anyLocalUpdate = progResult.localChanged || downloadedBanks > 0 || deletedLocally > 0;
      emitSynced({
        stage: "done",
        reason: opts.reason || "auto",
        localChanged: anyLocalUpdate,
        summary
      });
      return Object.assign({ ok: true, localChanged: anyLocalUpdate }, summary);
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
    // 答题 2.5s 自动上传、题库改动 1.5s 自动上传，切设备秒级可见
    const delay = kind === "bank" ? 1500 : 2500;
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
        // 切回前台超过 5 秒即自动极速拉取最新进度并刷新页面
        if (Date.now() - (cfg.lastSyncAt || 0) > 5000) {
          syncNow({ reason: "resume" }).catch(() => {});
        }
      }
    });
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", flushAutoSyncOnHide);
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
    onSynced,
    computeBankHash,
    testHealth,
    syncNow,
    scheduleAutoSync
  };
})(window);
