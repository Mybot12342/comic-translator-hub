import {
  addErrorLog,
  addTokenUsage,
  clearAllHistory,
  clearAllSeries,
  clearErrorLogs,
  clearTranslationCache,
  deleteChapterTranslationCache,
  deleteGoogleAccount,
  deleteHistoryItem,
  deleteSeries,
  getCachedPage,
  getChapterCache,
  getDiscoveredModels,
  getErrorLogs,
  getHistory,
  getQuotaStatus,
  getSeriesGlossary,
  getSeriesLibrary,
  getSettings,
  isUsableTranslationModel,
  markModelDailyExhausted,
  normalizeSeriesKey,
  saveDiscoveredModels,
  saveSettings,
  setCachedPage,
  setChapterCache,
  setModelUsageOverride,
  switchGoogleAccount,
  upsertGoogleAccount,
  upsertSeriesProgress
} from "./lib/storage.js";
import { QuotaExceededError, resetRuntimeRateState, translateComicImage } from "./lib/translator.js";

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

async function fetchImageAsBase64(imageUrl, refererUrl = "") {
  if (imageUrl.startsWith("data:")) {
    const match = imageUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) throw new Error("Định dạng data URL không hợp lệ.");
    return { mimeType: match[1], base64: match[2], dataUrl: imageUrl };
  }

  const res = await fetchWithOptionalReferer(imageUrl, refererUrl);
  if (!res.ok) {
    throw new Error(`Không tải được ảnh (${res.status}): ${imageUrl}`);
  }
  const blob = await res.blob();
  const mimeType = blob.type && blob.type.startsWith("image/") ? blob.type : "image/jpeg";
  const buf = await blob.arrayBuffer();
  const base64 = arrayBufferToBase64(buf);
  return {
    mimeType,
    base64,
    dataUrl: `data:${mimeType};base64,${base64}`
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err?.message || String(err),
        quotaExceeded: err instanceof QuotaExceededError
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
      return { settings, quota, seriesLibrary, history, errorLogs, discoveredModels };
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
        quota: await getQuotaStatus(settings)
      };
    }

    case "ADD_ERROR_LOG": {
      const errorLogs = await addErrorLog({
        seriesTitle: normalizeSeriesKey(msg.pageTitle, msg.pageUrl),
        chapterTitle: msg.pageTitle || "",
        pageIndex: msg.pageIndex,
        pageUrl: msg.pageUrl,
        reason: msg.reason,
        model: msg.model || ""
      });
      return { errorLogs };
    }

    case "CLEAR_ERROR_LOGS": {
      const errorLogs = await clearErrorLogs();
      return { errorLogs };
    }

    case "SAVE_SETTINGS": {
      const settings = await saveSettings(msg.settings || {});
      const quota = await getQuotaStatus(settings);
      return { settings, quota };
    }

    case "DELETE_SERIES": {
      await deleteSeries(msg.seriesTitle);
      return {
        seriesLibrary: await getSeriesLibrary(),
        history: await getHistory()
      };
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
      return { cleared: true };
    }

    case "DELETE_HISTORY_ITEM": {
      const res = await deleteHistoryItem(msg.pageUrl, Boolean(msg.deleteChapterCache));
      return res;
    }

    case "DELETE_CHAPTER_CACHE": {
      const res = await deleteChapterTranslationCache(msg.pageUrl);
      return {
        ...res,
        history: await getHistory()
      };
    }

    case "CLEAR_ALL_HISTORY": {
      await clearAllHistory(Boolean(msg.deleteAllCache));
      return {
        history: await getHistory(),
        seriesLibrary: await getSeriesLibrary()
      };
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
      const { imageUrl, bubbles, context_summary, pageUrl } = msg;
      const existing = (await getCachedPage(imageUrl)) || {};
      await setCachedPage(imageUrl, {
        ...existing,
        bubbles,
        context_summary: context_summary ?? existing.context_summary ?? "",
        pageUrl: pageUrl || existing.pageUrl || sender?.tab?.url || ""
      });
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
        pageTitle,
        pageUrl,
        pageIndex = 1,
        totalPages = 1,
        prevContext = "",
        bypassCache = false,
        preferredModel = "",
        singleBubble = false
      } = msg;

      const settings = await getSettings();
      const seriesTitle = normalizeSeriesKey(pageTitle, pageUrl);

      const refUrl = pageUrl || sender?.tab?.url || "";

      // 1. Check cache first (0 API cost!)
      if (!bypassCache && imageUrl) {
        const cached = await getCachedPage(imageUrl);
        if (cached && Array.isArray(cached.bubbles)) {
          const img = inlineDataUrl
            ? await fetchImageAsBase64(inlineDataUrl)
            : await fetchImageAsBase64(imageUrl, refUrl).catch(() => null);
          return {
            fromCache: true,
            bubbles: cached.bubbles,
            context_summary: cached.context_summary || prevContext,
            imageDataUrl: img?.dataUrl || null,
            quota: await getQuotaStatus(settings)
          };
        }
      }

      // 2. Hard stop when daily token limit is exhausted
      const quotaBefore = await getQuotaStatus(settings);
      if (quotaBefore.isReached) {
        return {
          limitReached: true,
          quota: quotaBefore
        };
      }

      // 3. Fetch clean image (CORS-free + automatic Referer on 403 CDNs like Webtoon)
      const img = inlineDataUrl
        ? await fetchImageAsBase64(inlineDataUrl)
        : await fetchImageAsBase64(imageUrl, refUrl);

      // 4. Proactively skip models whose daily RPD >= 90% or whose 60-second RPM/TPM window is near cap (prevents 429!)
      const modelQuotasList = Object.values(quotaBefore.modelQuotas || {});
      const isNearMinuteCap = (mq) =>
        mq.isMinuteBusy ||
        Number(mq.rpmUsed || 0) >= Math.max(1, Number(mq.rpmLimit || 5) - 1) ||
        Number(mq.tpmPercent || 0) >= 80;
      const exhaustedModels = new Set(
        modelQuotasList
          .filter((mq) => mq.isReached || mq.rpdPercent >= 90 || isNearMinuteCap(mq))
          .map((mq) => mq.model)
      );
      // If EVERY model is >= 90% RPD / minute-busy (but not yet 100% daily RPD), still allow trying non-reached ones
      const hasAnyAvailable = modelQuotasList.some(
        (mq) => !mq.isReached && mq.rpdPercent < 90 && !isNearMinuteCap(mq)
      );
      if (!hasAnyAvailable) {
        for (const mq of modelQuotasList) {
          if (!mq.isReached) exhaustedModels.delete(mq.model);
        }
      }
      const glossary = await getSeriesGlossary(seriesTitle);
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
          prevContext,
          pageIndex,
          totalPages,
          preferredModel,
          exhaustedModels,
          singleBubble,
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

      // 5. Save cache, per-model exact usageMetadata counter (only if callback didn't already fire), and series/history Hub
      if (imageUrl) {
        await setCachedPage(imageUrl, {
          bubbles: result.bubbles,
          context_summary: result.context_summary,
          pageUrl: refUrl
        });
      }
      if (!recordedViaCallback) {
        recordTpmTokens(result.usedModel, result.tokensUsed);
        await addTokenUsage(result.usageMeta || result.tokensUsed, result.usedModel);
      }
      const quotaAfter = await getQuotaStatus(settings, getTpmSnapshot());
      await upsertSeriesProgress({
        seriesTitle,
        chapterTitle: pageTitle || seriesTitle,
        pageUrl,
        coverUrl: imageUrl,
        pagesTranslatedDelta: 1,
        glossaryUpdates: result.glossary_updates,
        contextSummary: result.context_summary
      });

      return {
        fromCache: false,
        bubbles: result.bubbles,
        context_summary: result.context_summary,
        imageDataUrl: img.dataUrl,
        tokensUsed: result.tokensUsed,
        usedModel: result.usedModel,
        quota: quotaAfter
      };
    }

    default:
      throw new Error(`Không hỗ trợ lệnh: ${msg.type}`);
  }
}
