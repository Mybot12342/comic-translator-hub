import {
  addErrorLog,
  addTokenUsage,
  applySeriesConsolidation,
  clearAllHistory,
  clearAllSeries,
  clearErrorLogs,
  clearTranslationCache,
  deleteChapterTranslationCache,
  deleteGoogleAccount,
  deleteHistoryItem,
  deleteSeries,
  exportTranslationMemory,
  getCachedPage,
  getCachedPagesByHashes,
  getChapterCache,
  getDiscoveredModels,
  getErrorLogs,
  getHistory,
  getMemoryStats,
  getQuotaStatus,
  getSeriesGlossary,
  getSeriesLibrary,
  getSeriesMemory,
  getSettings,
  importTranslationMemory,
  isUsableTranslationModel,
  markModelDailyExhausted,
  normalizeSeriesKey,
  recordManualCorrections,
  saveDiscoveredModels,
  saveSettings,
  setCachedPage,
  setCachedPageHash,
  setChapterCache,
  setModelUsageOverride,
  switchGoogleAccount,
  updateSeriesMeta,
  upsertGoogleAccount,
  upsertSeriesProgress
} from "./lib/storage.js";
import {
  QuotaExceededError,
  consolidateSeriesMemory,
  resetRuntimeRateState,
  translateComicImage
} from "./lib/translator.js";

// Prevent duplicate background memory consolidation jobs per series across parallel workers
const _consolidatingSeries = new Set();

async function runSeriesConsolidation(seriesTitle, { auto = false } = {}) {
  const cleanTitle = String(seriesTitle || "").trim();
  if (!cleanTitle) return { skipped: true, reason: "missing_title" };
  if (_consolidatingSeries.has(cleanTitle)) return { skipped: true, reason: "already_running" };

  _consolidatingSeries.add(cleanTitle);
  try {
    const settings = await getSettings();
    if (settings.provider !== "gemini" || !String(settings.geminiApiKey || "").trim()) {
      return { skipped: true, reason: "no_gemini_key" };
    }
    const quota = await getQuotaStatus(settings, getTpmSnapshot());
    if (quota.isReached) {
      return { skipped: true, reason: "quota_reached" };
    }

    const candidates = [
      "gemini-3.5-flash-lite",
      "gemma-4-26b-a4b-it",
      "gemma-4-31b-it",
      "gemini-3.1-flash-lite"
    ];
    const enabledSet = new Set(
      Array.isArray(settings.enabledModels) && settings.enabledModels.length > 0
        ? settings.enabledModels
        : candidates
    );
    const mqMap = quota.modelQuotas || {};
    const exhaustedModels = new Set();
    let hasReadyModel = false;
    for (const mq of Object.values(mqMap)) {
      const busy =
        mq.isReached ||
        mq.isDailyLocked ||
        mq.rpdPercent >= 95 ||
        mq.isMinuteBusy ||
        Number(mq.tpmPercent || 0) >= 85;
      const isTrulyIdle =
        !busy && (Number(mq.rpmUsed || 0) === 0 || Number(mq.tpmPercent || 0) < 40);
      if (busy) {
        exhaustedModels.add(mq.model);
      } else if (enabledSet.has(mq.model) && candidates.includes(mq.model) && (!auto || isTrulyIdle)) {
        hasReadyModel = true;
      }
    }
    if (auto && !hasReadyModel) {
      return { skipped: true, reason: "no_idle_model" };
    }

    const seriesMem = await getSeriesMemory(cleanTitle);
    const recentLines = seriesMem.bible?.recentLines || [];
    const hasData =
      recentLines.length > 0 ||
      (seriesMem.glossary?.length || 0) > 0 ||
      (seriesMem.bible?.corrections?.length || 0) > 0;
    if (!hasData) {
      return { skipped: true, reason: "no_data" };
    }

    let recordedViaCallback = false;
    let res;
    try {
      res = await consolidateSeriesMemory({
        settings,
        seriesTitle: cleanTitle,
        comicType: seriesMem.comicType || settings.comicType || "manga",
        bible: seriesMem.bible,
        glossary: seriesMem.glossary,
        recentLines,
        exhaustedModels,
        onRequestAttempt: async ({ model }) => {
          recordedViaCallback = true;
          await addTokenUsage({ totalTokens: 0, requests: 1 }, model);
        },
        onRawUsage: async ({ model, usageMeta, tokensUsed }) => {
          recordedViaCallback = true;
          recordTpmTokens(model, tokensUsed);
          await addTokenUsage(usageMeta, model);
        }
      });
    } catch (err) {
      if (Array.isArray(err?.dailyExhausted)) {
        for (const item of err.dailyExhausted) {
          await markModelDailyExhausted(item.model, item.reason);
        }
      }
      if (auto) return { skipped: true, reason: err?.message || "consolidation_failed" };
      throw err;
    }

    if (!recordedViaCallback && res?.usedModel) {
      recordTpmTokens(res.usedModel, res.tokensUsed);
      await addTokenUsage(res.usageMeta || res.tokensUsed, res.usedModel);
    }
    await applySeriesConsolidation(cleanTitle, res.consolidated);
    return {
      consolidated: res.consolidated,
      usedModel: res.usedModel,
      tokensUsed: res.tokensUsed,
      seriesLibrary: await getSeriesLibrary(),
      quota: await getQuotaStatus(settings, getTpmSnapshot())
    };
  } finally {
    _consolidatingSeries.delete(cleanTitle);
  }
}

// Sliding 60-second TPM window per model (in memory)
const _tpmHistory = new Map();

function recordTpmTokens(model, tokens) {
  if (!model || !tokens) return;
  const now = Date.now();
  const list = (_tpmHistory.get(model) || []).filter((e) => now - e.t < 60000);
  list.push({ t: now, n: Math.max(0, Number(tokens) || 0) });
  _tpmHistory.set(model, list);
}

function getTpmSnapshot() {
  const now = Date.now();
  const snap = {};
  for (const [model, list] of _tpmHistory.entries()) {
    const fresh = list.filter((e) => now - e.t < 60000);
    _tpmHistory.set(model, fresh);
    snap[model] = fresh.reduce((s, e) => s + e.n, 0);
  }
  return snap;
}

// Open Side Panel automatically when clicking the extension toolbar icon
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

let _dnrRuleSeq = 9100;

async function fetchWithOptionalReferer(imageUrl, refererUrl) {
  let res = await fetch(imageUrl, { credentials: "include" });
  if (
    (res.status === 403 || res.status === 401) &&
    refererUrl &&
    chrome.declarativeNetRequest?.updateSessionRules
  ) {
    let targetOrigin = "";
    let refOrigin = "";
    try {
      targetOrigin = new URL(imageUrl).origin + "/";
      refOrigin = new URL(refererUrl).origin + "/";
    } catch {
      return res;
    }

    const ruleId = _dnrRuleSeq++;
    if (_dnrRuleSeq > 9900) _dnrRuleSeq = 9100;

    await chrome.declarativeNetRequest.updateSessionRules({
      addRules: [
        {
          id: ruleId,
          priority: 1,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "Referer", operation: "set", value: refOrigin }
            ]
          },
          condition: {
            urlFilter: targetOrigin,
            resourceTypes: ["xmlhttprequest", "other", "image"]
          }
        }
      ]
    });

    try {
      res = await fetch(imageUrl, { credentials: "include", cache: "no-store" });
    } finally {
      await chrome.declarativeNetRequest
        .updateSessionRules({ removeRuleIds: [ruleId] })
        .catch(() => {});
    }
  }
  return res;
}

function sniffImageMime(bytes) {
  if (!bytes || bytes.length < 12) return "";
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  // GIF87a / GIF89a: 47 49 46 38 (37|39) 61
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return "";
}

async function fetchImageAsBase64(imageUrl, refererUrl = "") {
  if (imageUrl.startsWith("data:")) {
    const match = imageUrl.match(/^data:([^;,]+);base64,([\s\S]+)$/i);
    if (!match) throw new Error("Định dạng data URL không hợp lệ.");
    const declaredMime = String(match[1] || "").trim().toLowerCase();
    if (!declaredMime.startsWith("image/")) {
      throw new Error(`Data URL không phải định dạng ảnh (${declaredMime || "unknown"}).`);
    }
    const cleanB64 = match[2].replace(/\s+/g, "");
    if (cleanB64.length < 64) {
      throw new Error("Dữ liệu ảnh data URL quá nhỏ hoặc bị rỗng.");
    }
    return {
      mimeType: declaredMime,
      base64: cleanB64,
      dataUrl: `data:${declaredMime};base64,${cleanB64}`
    };
  }

  const res = await fetchWithOptionalReferer(imageUrl, refererUrl);
  if (!res.ok) {
    throw new Error(`Không tải được ảnh (${res.status}): ${imageUrl}`);
  }
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.byteLength < 256) {
    throw new Error(`Dữ liệu tải về quá nhỏ (${bytes.byteLength} bytes), không phải trang truyện hợp lệ.`);
  }
  const sniffedMime = sniffImageMime(bytes);
  if (!sniffedMime) {
    throw new Error("Server trả về HTML/dữ liệu chặn bot thay vì file ảnh thật (magic bytes không khớp JPEG/PNG/GIF/WebP).");
  }
  const base64 = arrayBufferToBase64(buf);
  return {
    mimeType: sniffedMime,
    base64,
    dataUrl: `data:${sniffedMime};base64,${base64}`
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err?.message || String(err),
        quotaExceeded: err instanceof QuotaExceededError,
        attemptDurationMs: Number(err?.attemptDurationMs || 0),
        triedModels: Array.isArray(err?.triedModels) ? err.triedModels : []
      });
    });
  return true; // keep channel open for async response
});

async function handleMessage(msg, sender) {
  switch (msg.type) {
    case "GET_BOOTSTRAP": {
      const settings = await getSettings();
      const quota = await getQuotaStatus(settings, getTpmSnapshot());
      const seriesLibrary = await getSeriesLibrary();
      const history = await getHistory();
      const errorLogs = await getErrorLogs();
      const discoveredModels = await getDiscoveredModels();
      const memoryStats = await getMemoryStats();
      return { settings, quota, seriesLibrary, history, errorLogs, discoveredModels, memoryStats };
    }

    case "EXPORT_DIAGNOSTIC_REPORT": {
      const settings = await getSettings();
      const quota = await getQuotaStatus(settings, getTpmSnapshot());
      const errorLogs = await getErrorLogs();
      const caps = await chrome.storage.local.get(["modelCapabilitiesCache", "lastManhwaStats"]);
      const redact = (v) => {
        if (typeof v === "string") return v.replace(/AIza[0-9A-Za-z_\-]{20,}/g, "[REDACTED]");
        if (Array.isArray(v)) return v.map(redact);
        if (v && typeof v === "object") {
          const o = {};
          for (const [k, val] of Object.entries(v)) {
            o[k] = /api.?key|secret|token$/i.test(k) && typeof val === "string" ? "[REDACTED]" : redact(val);
          }
          return o;
        }
        return v;
      };
      const logs = (errorLogs || []).slice(0, 50);
      const durations = logs.map((l) => Number(l.attemptDurationMs) || 0).filter(Boolean);
      return {
        report: redact({
          generatedAt: new Date().toISOString(),
          version: chrome.runtime.getManifest().version,
          summary: {
            totalLogs: logs.length,
            count503: logs.filter((l) => /503|UNAVAILABLE/i.test(JSON.stringify(l))).length,
            count429: logs.filter((l) => /429|RESOURCE_EXHAUSTED/i.test(JSON.stringify(l))).length,
            count400: logs.filter((l) => /\b400\b/.test(JSON.stringify(l))).length,
            emptyOrBadJson: logs.filter((l) => /tr\u1ed1ng|empty|json/i.test(JSON.stringify(l))).length,
            avgAttemptMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
            maxAttemptMs: durations.length ? Math.max(...durations) : 0
          },
          settings,
          quota,
          tpmSnapshot: getTpmSnapshot(),
          modelCapabilitiesCache: caps.modelCapabilitiesCache || null,
          lastManhwaStats: caps.lastManhwaStats || null,
          errorLogs: logs
        })
      };
    }

    case "SET_MODEL_USAGE_OVERRIDE": {
      const settings = await getSettings();
      await setModelUsageOverride(msg.model, {
        usedTokens: msg.usedTokens,
        usedRequests: msg.usedRequests,
        clearLock: Boolean(msg.clearLock)
      });
      return { quota: await getQuotaStatus(settings, getTpmSnapshot()) };
    }

    case "SYNC_FROM_AISTUDIO_TAB": {
      const settings = await getSettings();
      const tabs = await chrome.tabs.query({ url: "https://aistudio.google.com/*" });
      const targetTab =
        tabs.find((t) => /rate-limit|usage|quota/i.test(String(t.url || ""))) ||
        tabs[0];
      if (!targetTab?.id) {
        throw new Error("Chưa thấy tab aistudio.google.com/rate-limit đang mở. Hãy bấm nút 'Mở bảng Rate Limit trên Google AI Studio' phía trên trước rồi thử lại.");
      }
      const scrape = await new Promise((resolve, reject) => {
        chrome.tabs.sendMessage(targetTab.id, { type: "CMD_SCRAPE_AISTUDIO_RATELIMIT" }, (resp) => {
          if (chrome.runtime.lastError) {
            reject(new Error("Tab AI Studio chưa kết nối với Extension. Hãy chuyển sang tab aistudio.google.com/rate-limit, bấm F5 tải lại trang, chờ bảng hiện ra rồi bấm Đồng bộ lại!"));
            return;
          }
          resolve(resp);
        });
      });
      const rows = Array.isArray(scrape?.rows) ? scrape.rows : [];
      if (!rows.length) {
        throw new Error(`Không tìm thấy bảng RPD trên tab AI Studio (${scrape?.url || targetTab.url || ""}). Hãy mở đúng trang Rate Limits (aistudio.google.com/rate-limit) và chờ bảng tải xong.`);
      }

      const matchAiStudioModelId = (rawName) => {
        const norm = String(rawName || "")
          .toLowerCase()
          .replace(/[-_]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        if (!norm) return "";
        if (/gemma\s*4\s*31b/.test(norm)) return "gemma-4-31b-it";
        if (/gemma\s*4\s*26b/.test(norm)) return "gemma-4-26b-a4b-it";
        if (/gemini\s*3\.5\s*flash\s*lite/.test(norm)) return "gemini-3.5-flash-lite";
        if (/gemini\s*3\.1\s*flash\s*lite/.test(norm)) return "gemini-3.1-flash-lite";
        if (/gemini\s*helium/.test(norm)) return "gemini-helium";
        if (/gemini\s*4\s*hydrogen/.test(norm)) return "gemini-4-hydrogen";
        if (/gemini\s*3\.8\s*flash/.test(norm)) return "gemini-3.8-flash";
        if (/gemini\s*3\.6\s*flash/.test(norm)) return "gemini-3.6-flash";
        if (/gemini\s*3(?:\.0)?\s*flash(?!\s*lite)/.test(norm)) return "gemini-3-flash";
        return "";
      };

      const quotaBefore = await getQuotaStatus(settings, getTpmSnapshot());
      const syncedModels = [];
      const syncedIds = new Set();
      for (const row of rows) {
        const modelId = matchAiStudioModelId(row.name) || matchAiStudioModelId(row.rawText);
        if (!modelId || syncedIds.has(modelId)) continue;
        syncedIds.add(modelId);
        const cur = quotaBefore.modelQuotas?.[modelId];
        const rpdUsed = Math.max(0, Math.round(Number(row.rpdUsed) || 0));
        const rpdLimit = Number(cur?.rpdLimit || 20);
        await setModelUsageOverride(modelId, {
          usedTokens: Number(cur?.usedTokens || 0),
          usedRequests: rpdUsed,
          clearLock: rpdUsed < rpdLimit
        });
        syncedModels.push({ model: modelId, rpdUsed });
      }
      if (!syncedModels.length) {
        const sample = rows.slice(0, 4).map((r) => r.name).join(", ");
        throw new Error(`Đọc được ${rows.length} dòng (${sample}) nhưng chưa khớp tên model nào trong danh sách.`);
      }
      return {
        syncedCount: syncedModels.length,
        syncedModels,
        quota: await getQuotaStatus(settings, getTpmSnapshot())
      };
    }

    case "UPSERT_GOOGLE_ACCOUNT": {
      const settings = await upsertGoogleAccount({
        id: msg.id || "",
        label: msg.label || "",
        email: msg.email || "",
        apiKey: msg.apiKey || "",
        setActive: msg.setActive !== false
      });
      _tpmHistory.clear();
      resetRuntimeRateState();
      return { settings, quota: await getQuotaStatus(settings, getTpmSnapshot()) };
    }

    case "SWITCH_GOOGLE_ACCOUNT": {
      const settings = await switchGoogleAccount(msg.accountId);
      _tpmHistory.clear();
      resetRuntimeRateState();
      return { settings, quota: await getQuotaStatus(settings, getTpmSnapshot()) };
    }

    case "DELETE_GOOGLE_ACCOUNT": {
      const settings = await deleteGoogleAccount(msg.accountId);
      _tpmHistory.clear();
      resetRuntimeRateState();
      return { settings, quota: await getQuotaStatus(settings, getTpmSnapshot()) };
    }

    case "DISCOVER_GEMINI_MODELS": {
      const settings = await getSettings();
      const apiKey = (msg.apiKey || settings.geminiApiKey || "").trim();
      if (!apiKey) {
        throw new Error("Chưa nhập Gemini API Key trong tab Cài đặt.");
      }
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`
      );
      if (!res.ok) {
        throw new Error(`Không quét được danh sách model (${res.status}).`);
      }
      const data = await res.json();
      const seenIds = new Set();
      const models = (data.models || [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
        .map((m) => {
          const id = String(m.name || "").replace(/^models\//, "");
          return {
            id,
            label: String(m.displayName || id),
            inputTokenLimit: Number(m.inputTokenLimit || 0)
          };
        })
        .filter((m) => {
          if (!m.id || seenIds.has(m.id)) return false;
          if (!isUsableTranslationModel(m.id, m.label)) return false;
          seenIds.add(m.id);
          return true;
        });

      await saveDiscoveredModels(models);
      return {
        discoveredModels: models,
        quota: await getQuotaStatus(settings, getTpmSnapshot())
      };
    }

    case "ADD_ERROR_LOG": {
      const errorLogs = await addErrorLog({
        seriesTitle: normalizeSeriesKey(msg.pageTitle, msg.pageUrl),
        chapterTitle: msg.pageTitle || "",
        pageIndex: msg.pageIndex,
        pageUrl: msg.pageUrl,
        reason: msg.reason,
        model: msg.model || "",
        attemptDurationMs: msg.attemptDurationMs || 0,
        triedModels: Array.isArray(msg.triedModels) ? msg.triedModels : []
      });
      return { errorLogs };
    }

    case "CLEAR_ERROR_LOGS": {
      const errorLogs = await clearErrorLogs();
      return { errorLogs };
    }

    case "SAVE_SETTINGS": {
      const settings = await saveSettings(msg.settings || {});
      const quota = await getQuotaStatus(settings, getTpmSnapshot());
      return { settings, quota };
    }

    case "DELETE_SERIES": {
      await deleteSeries(msg.seriesTitle);
      return {
        seriesLibrary: await getSeriesLibrary(),
        history: await getHistory()
      };
    }

    case "UPDATE_SERIES_META": {
      const seriesLibrary = await updateSeriesMeta(msg.seriesTitle, msg.patch || {});
      return { seriesLibrary };
    }

    case "GET_SERIES_MEMORY": {
      const seriesTitle =
        msg.seriesTitle ||
        normalizeSeriesKey(msg.pageTitle || sender?.tab?.title || "", msg.pageUrl || sender?.tab?.url || "");
      return {
        seriesTitle,
        memory: await getSeriesMemory(seriesTitle)
      };
    }

    case "CONSOLIDATE_SERIES_MEMORY": {
      const seriesTitle =
        msg.seriesTitle ||
        normalizeSeriesKey(msg.pageTitle || sender?.tab?.title || "", msg.pageUrl || sender?.tab?.url || "");
      return await runSeriesConsolidation(seriesTitle, { auto: false });
    }

    case "CLEAR_ALL_SERIES": {
      await clearAllSeries();
      return {
        seriesLibrary: {},
        history: []
      };
    }

    case "CLEAR_CACHE": {
      await clearTranslationCache();
      return { cleared: true, memoryStats: await getMemoryStats() };
    }

    case "DELETE_HISTORY_ITEM": {
      const res = await deleteHistoryItem(msg.pageUrl, Boolean(msg.deleteChapterCache));
      return res;
    }

    case "DELETE_CHAPTER_CACHE": {
      const res = await deleteChapterTranslationCache(msg.pageUrl);
      return {
        ...res,
        history: await getHistory(),
        memoryStats: await getMemoryStats()
      };
    }

    case "CLEAR_ALL_HISTORY": {
      await clearAllHistory(Boolean(msg.deleteAllCache));
      return {
        history: await getHistory(),
        seriesLibrary: await getSeriesLibrary(),
        memoryStats: await getMemoryStats()
      };
    }

    case "GET_CACHED_BY_HASH": {
      const hits = await getCachedPagesByHashes(msg.queries, msg.maxDistance ?? 3);
      return { hits };
    }

    case "SAVE_PAGE_HASH": {
      await setCachedPageHash(msg.imageHash, {
        bubbles: msg.bubbles,
        context_summary: msg.context_summary,
        aspect: msg.imageAspect,
        pageUrl: msg.pageUrl || sender?.tab?.url || ""
      });
      return { saved: true };
    }

    case "EXPORT_MEMORY": {
      return { data: await exportTranslationMemory() };
    }

    case "IMPORT_MEMORY": {
      return await importTranslationMemory(msg.data);
    }

    case "OPEN_SIDEPANEL": {
      if (sender?.tab?.windowId) {
        await chrome.sidePanel.open({ windowId: sender.tab.windowId });
      }
      return { opened: true };
    }

    case "FETCH_IMAGE_BASE64": {
      const ref = msg.pageUrl || sender?.tab?.url || "";
      const img = await fetchImageAsBase64(msg.imageUrl, ref);
      return img;
    }

    case "GET_CACHED_PAGES": {
      const urls = Array.isArray(msg.imageUrls) ? msg.imageUrls : [];
      const hits = {};
      for (const u of urls) {
        const c = await getCachedPage(u);
        if (c) hits[u] = c;
      }
      return { hits };
    }

    case "GET_CHAPTER_CACHE": {
      const entry = await getChapterCache(msg.pageUrl);
      return { entry };
    }

    case "SAVE_CHAPTER_CACHE": {
      await setChapterCache(msg.pageUrl, {
        title: msg.title || "",
        pagesByIndex: msg.pagesByIndex || {},
        totalPages: msg.totalPages || 0,
        totalBubbles: msg.totalBubbles || 0
      });
      return { saved: true };
    }

    case "SAVE_MANUAL_EDIT": {
      const { imageUrl, bubbles, context_summary, pageUrl, imageHash, imageAspect, pageTitle } = msg;
      const existing = imageUrl ? (await getCachedPage(imageUrl)) || {} : {};
      const resolvedPageUrl = pageUrl || existing.pageUrl || sender?.tab?.url || "";
      const resolvedContext = context_summary ?? existing.context_summary ?? "";
      const seriesTitle =
        msg.seriesTitle ||
        normalizeSeriesKey(pageTitle || sender?.tab?.title || "", resolvedPageUrl);
      let oldBubbles = Array.isArray(existing.bubbles) ? existing.bubbles : null;
      if (!oldBubbles && imageHash) {
        try {
          const hashHits = await getCachedPagesByHashes(
            [{ key: "q", hash: imageHash, aspect: imageAspect || 0 }],
            3
          );
          if (Array.isArray(hashHits?.q?.bubbles)) {
            oldBubbles = hashHits.q.bubbles;
          }
        } catch {
          // non-fatal
        }
      }
      if (!msg.isAutoCache && seriesTitle && Array.isArray(oldBubbles) && Array.isArray(bubbles)) {
        try {
          await recordManualCorrections(seriesTitle, oldBubbles, bubbles);
        } catch {
          // non-fatal
        }
      }
      if (imageUrl) {
        await setCachedPage(imageUrl, {
          ...existing,
          bubbles,
          context_summary: resolvedContext,
          pageUrl: resolvedPageUrl
        });
      }
      if (imageHash) {
        await setCachedPageHash(imageHash, {
          bubbles,
          context_summary: resolvedContext,
          aspect: imageAspect || 0,
          pageUrl: resolvedPageUrl
        });
      }
      return { saved: true };
    }

    case "CHECK_UPDATE": {
      const currentVersion = chrome.runtime.getManifest().version;
      const res = await fetch(
        "https://api.github.com/repos/Mybot12342/comic-translator-hub/releases/latest",
        { headers: { Accept: "application/vnd.github+json" } }
      );
      if (!res.ok) {
        return { hasUpdate: false, currentVersion, latestVersion: currentVersion, error: `HTTP ${res.status}` };
      }
      const data = await res.json();
      const latestTag = String(data.tag_name || "").replace(/^v/i, "").trim();
      const compareVer = (a, b) => {
        const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
        const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
          if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
        }
        return 0;
      };
      const hasUpdate = Boolean(latestTag) && compareVer(latestTag, currentVersion) > 0;
      return {
        hasUpdate,
        currentVersion,
        latestVersion: latestTag || currentVersion,
        releaseUrl: data.html_url || "https://github.com/Mybot12342/comic-translator-hub/releases/latest",
        notes: String(data.name || data.tag_name || "")
      };
    }

    case "REPORT_PIPELINE": {
      await chrome.storage.local.set({ pipelineStatus: msg.status || null });
      return { saved: true };
    }

    case "GET_PIPELINE": {
      const { pipelineStatus = null } = await chrome.storage.local.get("pipelineStatus");
      return { pipelineStatus };
    }

    case "TRANSLATE_PAGE": {
      const {
        imageUrl,
        inlineDataUrl,
        imageHash = "",
        imageAspect = 0,
        pageTitle,
        pageUrl,
        pageIndex = 1,
        totalPages = 1,
        prevContext = "",
        bypassCache = false,
        preferredModel = "",
        singleBubble = false,
        singleColumn4Koma = false,
        skipProgressIncrement = false,
        forceFastMode = null
      } = msg;

      const settings = await getSettings();
      const seriesTitle = normalizeSeriesKey(pageTitle, pageUrl);

      const refUrl = pageUrl || sender?.tab?.url || "";

      // 1. Check cache first (URL cache, then visual dHash cache — 0 API cost!)
      if (!bypassCache && imageUrl) {
        const cached = await getCachedPage(imageUrl);
        if (cached && Array.isArray(cached.bubbles) && cached.bubbles.length > 0) {
          const img = inlineDataUrl
            ? await fetchImageAsBase64(inlineDataUrl)
            : await fetchImageAsBase64(imageUrl, refUrl).catch(() => null);
          return {
            fromCache: true,
            cacheSource: "url",
            bubbles: cached.bubbles,
            context_summary: cached.context_summary || prevContext,
            imageDataUrl: img?.dataUrl || null,
            quota: await getQuotaStatus(settings, getTpmSnapshot())
          };
        }
      }
      if (!bypassCache && imageHash) {
        const hashHits = await getCachedPagesByHashes(
          [{ key: "q", hash: imageHash, aspect: imageAspect }],
          3
        );
        const cachedByHash = hashHits.q;
        if (cachedByHash && Array.isArray(cachedByHash.bubbles) && cachedByHash.bubbles.length > 0) {
          const img = inlineDataUrl
            ? await fetchImageAsBase64(inlineDataUrl)
            : imageUrl
              ? await fetchImageAsBase64(imageUrl, refUrl).catch(() => null)
              : null;
          return {
            fromCache: true,
            cacheSource: "dhash",
            bubbles: cachedByHash.bubbles,
            context_summary: cachedByHash.context_summary || prevContext,
            imageDataUrl: img?.dataUrl || null,
            quota: await getQuotaStatus(settings, getTpmSnapshot())
          };
        }
      }

      // 2. Hard stop when daily token limit is exhausted
      const quotaBefore = await getQuotaStatus(settings, getTpmSnapshot());
      if (quotaBefore.isReached) {
        return {
          limitReached: true,
          quota: quotaBefore
        };
      }

      // 3. Fetch clean image (CORS-free + automatic Referer on 403 CDNs like Webtoon + magic-byte sniff)
      const img = inlineDataUrl
        ? await fetchImageAsBase64(inlineDataUrl)
        : await fetchImageAsBase64(imageUrl, refUrl);

      // 4. Strictly prefer the high-quota tier (top-3 primary + gemini-3.1-flash-lite if enabled)
      //    until ALL of them are daily-exhausted (>= 95% RPD or locked), protecting 20-RPD models!
      const modelQuotasList = Object.values(quotaBefore.modelQuotas || {});
      const enabledSet = new Set(
        Array.isArray(settings.enabledModels) && settings.enabledModels.length > 0
          ? settings.enabledModels
          : modelQuotasList.map((mq) => mq.model)
      );
      const orderRaw =
        Array.isArray(settings.modelOrder) && settings.modelOrder.length > 0
          ? settings.modelOrder
          : Array.from(enabledSet);
      const orderedEnabled = [];
      for (const m of [...orderRaw, ...enabledSet]) {
        if (m && enabledSet.has(m) && !orderedEnabled.includes(m)) orderedEnabled.push(m);
      }
      const primaryList = orderedEnabled.slice(0, 3);
      if (enabledSet.has("gemini-3.1-flash-lite") && !primaryList.includes("gemini-3.1-flash-lite")) {
        primaryList.push("gemini-3.1-flash-lite");
      }
      const primarySet = new Set(primaryList);
      const isNearMinuteCap = (mq) =>
        mq.isMinuteBusy ||
        Number(mq.rpmUsed || 0) >= Math.max(1, Number(mq.rpmLimit || 5) - 1) ||
        Number(mq.tpmPercent || 0) >= 85;
      const isDailySpent = (mq) => mq.isReached || mq.isDailyLocked || mq.rpdPercent >= 95;

      const exhaustedModels = new Set(
        modelQuotasList
          .filter((mq) => isDailySpent(mq) || isNearMinuteCap(mq))
          .map((mq) => mq.model)
      );
      // If any primary model still has daily RPD left, keep the request inside the primary pool
      const primaryHasDailyRpd = modelQuotasList.some(
        (mq) => primarySet.has(mq.model) && !isDailySpent(mq)
      );
      const primaryHasInstantSlot = modelQuotasList.some(
        (mq) => primarySet.has(mq.model) && !isDailySpent(mq) && !isNearMinuteCap(mq)
      );
      if (primaryHasDailyRpd && !primaryHasInstantSlot) {
        // All 3 primary models are only minute-busy -> unmark non-daily-exhausted primary models so we wait/pace on them instead of touching Helium/Hydrogen!
        for (const mq of modelQuotasList) {
          if (primarySet.has(mq.model) && !isDailySpent(mq)) {
            exhaustedModels.delete(mq.model);
          }
        }
      } else if (!primaryHasDailyRpd) {
        // All 3 primary models are daily-exhausted -> allow #4+ enabled fallback models
        const fallbackHasSlot = modelQuotasList.some(
          (mq) => !primarySet.has(mq.model) && enabledSet.has(mq.model) && !isDailySpent(mq) && !isNearMinuteCap(mq)
        );
        if (!fallbackHasSlot) {
          for (const mq of modelQuotasList) {
            if (enabledSet.has(mq.model) && !mq.isReached && !mq.isDailyLocked) {
              exhaustedModels.delete(mq.model);
            }
          }
        }
      }
      const seriesMem = await getSeriesMemory(seriesTitle);
      const glossary = seriesMem.glossary;
      const effectivePrevContext = prevContext || seriesMem.lastContext || "";
      const effectiveFastMode =
        typeof forceFastMode === "boolean" ? forceFastMode : Boolean(seriesMem.fastModeActive);
      // In Fast Mode, shift traffic off Flash Lite once >= 85% RPD if a Gemma 4 model still has daily RPD
      if (effectiveFastMode) {
        const gemmaHasDaily = modelQuotasList.some(
          (mq) => primarySet.has(mq.model) && /^gemma-4-/i.test(mq.model) && !isDailySpent(mq)
        );
        if (gemmaHasDaily) {
          for (const mq of modelQuotasList) {
            if (mq.model.includes("flash-lite") && Number(mq.rpdPercent || 0) >= 85) {
              exhaustedModels.add(mq.model);
            }
          }
        }
      }
      const allowLearningSample = !effectiveFastMode || pageIndex % 6 === 0;
      let recordedViaCallback = false;
      let result;
      try {
        result = await translateComicImage({
          settings,
          mimeType: img.mimeType,
          base64Data: img.base64,
          comicType: settings.comicType || "manga",
          genre: settings.defaultGenre,
          readingOrder: settings.readingOrder,
          sourceLang: settings.sourceLang,
          glossary,
          prevContext: effectivePrevContext,
          pageIndex,
          totalPages,
          preferredModel,
          exhaustedModels,
          singleBubble,
          fastMode: effectiveFastMode,
          allowLearningSample,
          singleColumn4Koma: Boolean(singleColumn4Koma),
          seriesProfile: seriesMem.compactProfile || "",
          worldSummary: seriesMem.bible?.worldSummary || "",
          pronounRules: seriesMem.bible?.pronounRules || [],
          corrections: seriesMem.bible?.corrections || [],
          styleExamples: seriesMem.bible?.styleExamples || [],
          onRequestAttempt: async ({ model }) => {
            recordedViaCallback = true;
            await addTokenUsage({ totalTokens: 0, requests: 1 }, model);
          },
          onRawUsage: async ({ model, usageMeta, tokensUsed }) => {
            recordedViaCallback = true;
            recordTpmTokens(model, tokensUsed);
            await addTokenUsage(usageMeta, model);
          }
        });
      } catch (err) {
        if (err instanceof QuotaExceededError && Array.isArray(err.dailyExhausted)) {
          for (const item of err.dailyExhausted) {
            await markModelDailyExhausted(item.model, item.reason);
          }
        }
        throw err;
      }

      // 5. Save cache (skip empty 0-bubble results so we never poison cache with blank/missed pages!)
      if (Array.isArray(result.bubbles) && result.bubbles.length > 0) {
        if (imageUrl) {
          await setCachedPage(imageUrl, {
            bubbles: result.bubbles,
            context_summary: result.context_summary,
            pageUrl: refUrl
          });
        }
        if (imageHash) {
          await setCachedPageHash(imageHash, {
            bubbles: result.bubbles,
            context_summary: result.context_summary,
            aspect: imageAspect,
            pageUrl: refUrl
          });
        }
      }
      if (!recordedViaCallback) {
        recordTpmTokens(result.usedModel, result.tokensUsed);
        await addTokenUsage(result.usageMeta || result.tokensUsed, result.usedModel);
      }
      const quotaAfter = await getQuotaStatus(settings, getTpmSnapshot());
      const recentLines = Array.isArray(result.bubbles)
        ? result.bubbles
            .map((b) => String(b?.text_vi || "").trim())
            .filter((t) => t.length >= 6 && t.length <= 110 && !/^[\s.…!?؟¡¿,\-~—–·•]+$/.test(t))
            .slice(0, 8)
        : [];
      const updatedSeries = await upsertSeriesProgress({
        seriesTitle,
        chapterTitle: pageTitle || seriesTitle,
        pageUrl,
        coverUrl: imageUrl,
        comicType: settings.comicType || "manga",
        pagesTranslatedDelta: skipProgressIncrement ? 0 : 1,
        glossaryUpdates: result.glossary_updates,
        contextSummary: result.context_summary,
        recentLines,
        incrementConsolidation: !singleBubble && !skipProgressIncrement
      });

      // Relax consolidation cadence in Fast Mode (every 40 pages instead of 10) to keep all 4 models free for translating
      const consolidateThreshold = effectiveFastMode ? 40 : 10;
      if (
        !singleBubble &&
        !msg.suppressConsolidation &&
        Number(updatedSeries?.bible?.pagesSinceConsolidation || 0) >= consolidateThreshold &&
        !_consolidatingSeries.has(seriesTitle)
      ) {
        runSeriesConsolidation(seriesTitle, { auto: true }).catch(() => {});
      }

      return {
        fromCache: false,
        bubbles: result.bubbles,
        context_summary: result.context_summary,
        imageDataUrl: img.dataUrl,
        tokensUsed: result.tokensUsed,
        usedModel: result.usedModel,
        finalModel: result.finalModel || result.usedModel || "",
        attemptDurationMs: Number(result.attemptDurationMs || 0),
        triedModels: Array.isArray(result.triedModels) ? result.triedModels : [],
        fastModeUsed: Boolean(result.fastModeUsed),
        translatedChaptersCount: seriesMem.translatedChaptersCount,
        quota: quotaAfter
      };
    }

    default:
      throw new Error(`Không hỗ trợ lệnh: ${msg.type}`);
  }
}
