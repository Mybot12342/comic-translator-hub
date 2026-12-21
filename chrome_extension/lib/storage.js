export const FREE_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3-flash"
];

export const DEFAULT_MODEL_TOKEN_LIMITS = {
  "gemini-3.5-flash-lite": 250000,
  "gemini-3.1-flash-lite": 250000,
  "gemini-helium": 250000,
  "gemini-4-hydrogen": 250000,
  "gemini-3.8-flash": 250000,
  "gemini-3.6-flash": 250000,
  "gemini-3-flash": 250000,
  "gpt-4o-mini": 200000
};

export const DEFAULT_SETTINGS = {
  provider: "gemini", // "gemini" | "openai"
  geminiApiKey: "",
  geminiModel: "gemini-3.5-flash-lite",
  geminiFallbackModel: "gemini-3.1-flash-lite, gemini-helium, gemini-4-hydrogen, gemini-3.8-flash, gemini-3.6-flash, gemini-3-flash",
  enabledModels: [...FREE_GEMINI_MODELS],
  modelTokenLimits: { ...DEFAULT_MODEL_TOKEN_LIMITS },
  openaiApiKey: "",
  openaiBaseUrl: "https://api.openai.com/v1",
  openaiModel: "gpt-4o-mini",
  dailyTokenLimit: 750000,
  warnThresholdPercent: 80,
  comicType: "manga", // "manga" | "manhwa" | "manhua" | "comic"
  readingOrder: "RTL", // "RTL" | "LTR"
  layoutMode: "auto", // "auto" | "single" | "double" | "wide_strip" | "long_strip"
  defaultGenre: "Hành động / Fantasy",
  sourceLang: "Tự động",
  showFab: true,
  skipColorCreditInManga: true,
  fontScale: 1.0,
  customFontName: "",
  customFontDataUrl: "",
  customFontTarget: "dialogue" // "all" | "dialogue" | "action" | "skill"
};

const DEPRECATED_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash", "gemini-1.5-flash"]);

function todayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  const merged = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  let migrated = false;
  if (!merged.geminiModel || DEPRECATED_MODELS.has(merged.geminiModel)) {
    merged.geminiModel = DEFAULT_SETTINGS.geminiModel;
    migrated = true;
  }
  if (!merged.geminiFallbackModel || DEPRECATED_MODELS.has(merged.geminiFallbackModel)) {
    merged.geminiFallbackModel = DEFAULT_SETTINGS.geminiFallbackModel;
    migrated = true;
  }
  if (migrated && settings) {
    await chrome.storage.local.set({ settings: merged });
  }
  return merged;
}

export async function saveSettings(partial) {
  const current = await getSettings();
  const merged = { ...current, ...partial };
  await chrome.storage.local.set({ settings: merged });
  return merged;
}

export async function getDiscoveredModels() {
  const { discoveredModels = [] } = await chrome.storage.local.get("discoveredModels");
  return Array.isArray(discoveredModels) ? discoveredModels : [];
}

export async function saveDiscoveredModels(models) {
  await chrome.storage.local.set({ discoveredModels: Array.isArray(models) ? models : [] });
  return models;
}

export async function getModelQuotas(settingsOverride = null) {
  const settings = settingsOverride || (await getSettings());
  const { tokensByDayByModel = {} } = await chrome.storage.local.get("tokensByDayByModel");
  const discovered = await getDiscoveredModels();
  const key = todayKey();
  const dayMap = tokensByDayByModel[key] || {};
  const limits = { ...DEFAULT_MODEL_TOKEN_LIMITS, ...(settings.modelTokenLimits || {}) };
  const warnPercent = Math.max(10, Math.min(99, Number(settings.warnThresholdPercent || 80)));

  const seen = new Set();
  const list = [];
  for (const m of [...FREE_GEMINI_MODELS, ...discovered.map((d) => d.id), ...(settings.enabledModels || [])]) {
    if (m && !seen.has(m)) {
      seen.add(m);
      list.push(m);
    }
  }
  if (settings.provider === "openai" && settings.openaiModel && !seen.has(settings.openaiModel)) {
    list.push(settings.openaiModel);
  }

  const quotas = {};
  for (const m of list) {
    const usedTokens = Number(dayMap[m] || 0);
    const limit = Math.max(1000, Number(limits[m] || 250000));
    const percent = Math.min(100, Math.round((usedTokens / limit) * 100));
    const isReached = usedTokens >= limit;
    const isWarning = !isReached && usedTokens >= Math.floor((limit * warnPercent) / 100);
    quotas[m] = { model: m, usedTokens, limit, percent, isWarning, isReached };
  }
  return quotas;
}

export async function getQuotaStatus(settingsOverride = null) {
  const settings = settingsOverride || (await getSettings());
  const { tokensByDay = {} } = await chrome.storage.local.get("tokensByDay");
  const modelQuotas = await getModelQuotas(settings);
  const key = todayKey();
  const enabled =
    Array.isArray(settings.enabledModels) && settings.enabledModels.length
      ? settings.enabledModels
      : FREE_GEMINI_MODELS;

  const usedTokens = Number(tokensByDay[key] || 0);
  const combinedEnabledLimit = enabled.reduce(
    (sum, m) => sum + (modelQuotas[m]?.limit || 0),
    0
  );
  const dailyTokenLimit = Math.max(
    1000,
    settings.provider === "openai"
      ? Number(settings.dailyTokenLimit || 200000)
      : combinedEnabledLimit || Number(settings.dailyTokenLimit || 250000)
  );
  const warnPercent = Math.max(10, Math.min(99, Number(settings.warnThresholdPercent || 80)));
  const percent = Math.min(100, Math.round((usedTokens / dailyTokenLimit) * 100));
  const allEnabledReached =
    settings.provider === "gemini" &&
    enabled.every((m) => modelQuotas[m]?.isReached);
  const isReached = allEnabledReached || usedTokens >= dailyTokenLimit;
  const isWarning = !isReached && usedTokens >= Math.floor((dailyTokenLimit * warnPercent) / 100);
  return { usedTokens, dailyTokenLimit, warnPercent, percent, isWarning, isReached, day: key, modelQuotas };
}

export async function addTokenUsage(tokensUsed, modelName = "") {
  const delta = Math.max(0, Math.round(Number(tokensUsed) || 0));
  const { tokensByDay = {}, tokensByDayByModel = {} } = await chrome.storage.local.get([
    "tokensByDay",
    "tokensByDayByModel"
  ]);
  const key = todayKey();
  tokensByDay[key] = Number(tokensByDay[key] || 0) + delta;

  if (modelName) {
    if (!tokensByDayByModel[key]) tokensByDayByModel[key] = {};
    tokensByDayByModel[key][modelName] = Number(tokensByDayByModel[key][modelName] || 0) + delta;
  }

  // Keep only last 14 days
  for (const store of [tokensByDay, tokensByDayByModel]) {
    const keys = Object.keys(store).sort();
    while (keys.length > 14) {
      delete store[keys.shift()];
    }
  }
  await chrome.storage.local.set({ tokensByDay, tokensByDayByModel });
  return getQuotaStatus();
}

export function normalizeSeriesKey(pageTitle, pageUrl) {
  let host = "";
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./i, "");
  } catch {
    host = "";
  }

  let raw = String(pageTitle || "").trim();
  // Strip leading page counters like "1 |", "10 | ", "Page 3 -"
  raw = raw.replace(/^\s*(?:page\s*)?\d+\s*[|\-–—:]\s*/i, "").trim();

  // Split into segments separated by " - " / " | " / " – " and drop chapter/site noise
  const parts = raw
    .split(/\s*[|\-–—]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const NOISE_RE = /^(mangadex|webtoon|webtoons|nettruyen|mangakakalot|mangareader|read|online|raw|comic|manga|manhwa)$/i;
  const CHAP_RE = /^(chapter|chap|ch\.?|tập|chương|episode|ep\.?|vol\.?|volume)\b/i;

  const useful = parts.filter((p) => {
    if (/^\d+$/.test(p)) return false;
    if (NOISE_RE.test(p)) return false;
    if (CHAP_RE.test(p)) return false;
    return true;
  });

  let cleanTitle = useful[useful.length - 1] || useful[0] || "";
  cleanTitle = cleanTitle
    .replace(/\b(chapter|chap|ch\.?|tập|chương|episode|ep\.?)\s*\d+([.,]\d+)?.*$/i, "")
    .replace(/[|\-–—:\s]+$/g, "")
    .trim();

  // If result is empty, too short, or just numbers/symbols, use the website hostname
  if (!cleanTitle || cleanTitle.length < 2 || /^[\d\s|.\-_:]+$/.test(cleanTitle)) {
    return host || "Bộ truyện chưa đặt tên";
  }
  return cleanTitle.slice(0, 80);
}

export async function getSeriesLibrary() {
  const { seriesLibrary = {} } = await chrome.storage.local.get("seriesLibrary");
  return seriesLibrary;
}

export async function getSeriesGlossary(seriesTitle) {
  const lib = await getSeriesLibrary();
  return lib[seriesTitle]?.glossary || [];
}

export async function upsertSeriesProgress({
  seriesTitle,
  chapterTitle,
  pageUrl,
  coverUrl,
  pagesTranslatedDelta = 0,
  glossaryUpdates = [],
  contextSummary = ""
}) {
  const { seriesLibrary = {}, history = [] } = await chrome.storage.local.get([
    "seriesLibrary",
    "history"
  ]);
  const now = new Date().toLocaleString("vi-VN");
  const existing = seriesLibrary[seriesTitle] || {
    title: seriesTitle,
    coverUrl: coverUrl || "",
    chapters: {},
    glossary: [],
    lastContext: "",
    updatedAt: now
  };

  if (!existing.coverUrl && coverUrl) {
    existing.coverUrl = coverUrl;
  }
  if (contextSummary) {
    existing.lastContext = contextSummary;
  }
  if (Array.isArray(glossaryUpdates) && glossaryUpdates.length > 0) {
    const map = new Map(existing.glossary.map((g) => [String(g.source || "").toLowerCase(), g]));
    for (const item of glossaryUpdates) {
      if (item && item.source && item.target) {
        map.set(String(item.source).toLowerCase(), {
          source: String(item.source).trim(),
          target: String(item.target).trim(),
          note: String(item.note || "").trim()
        });
      }
    }
    existing.glossary = Array.from(map.values()).slice(-60);
  }

  const chapKey = pageUrl || chapterTitle || "default";
  const chap = existing.chapters[chapKey] || {
    title: chapterTitle || pageUrl || "Chapter",
    url: pageUrl || "",
    translatedPages: 0,
    updatedAt: now
  };
  chap.translatedPages += pagesTranslatedDelta;
  chap.updatedAt = now;
  existing.chapters[chapKey] = chap;
  existing.updatedAt = now;
  seriesLibrary[seriesTitle] = existing;

  // Update history (deduplicate consecutive same URL)
  const filteredHistory = history.filter((h) => h.url !== pageUrl);
  filteredHistory.unshift({
    seriesTitle,
    chapterTitle: chapterTitle || seriesTitle,
    url: pageUrl || "",
    coverUrl: existing.coverUrl || "",
    translatedPages: chap.translatedPages,
    updatedAt: now
  });
  const trimmedHistory = filteredHistory.slice(0, 50);

  await chrome.storage.local.set({
    seriesLibrary,
    history: trimmedHistory
  });
  return existing;
}

export async function deleteSeries(seriesTitle) {
  const { seriesLibrary = {}, history = [] } = await chrome.storage.local.get([
    "seriesLibrary",
    "history"
  ]);
  delete seriesLibrary[seriesTitle];
  const nextHistory = history.filter((h) => h.seriesTitle !== seriesTitle);
  await chrome.storage.local.set({ seriesLibrary, history: nextHistory });
}

export async function clearAllSeries() {
  await chrome.storage.local.set({ seriesLibrary: {}, history: [] });
}

export async function getCachedPage(imageUrl) {
  const { pageCache = {} } = await chrome.storage.local.get("pageCache");
  return pageCache[imageUrl] || null;
}

export async function getChapterCache(pageUrl) {
  if (!pageUrl) return null;
  const { chapterCache = {} } = await chrome.storage.local.get("chapterCache");
  return chapterCache[pageUrl] || null;
}

export async function setChapterCache(pageUrl, entry) {
  if (!pageUrl) return;
  const { chapterCache = {} } = await chrome.storage.local.get("chapterCache");
  chapterCache[pageUrl] = {
    ...entry,
    cachedAt: Date.now()
  };
  // Keep up to 120 recent chapters cached
  const entries = Object.entries(chapterCache);
  if (entries.length > 120) {
    entries.sort((a, b) => (a[1].cachedAt || 0) - (b[1].cachedAt || 0));
    const trimmed = Object.fromEntries(entries.slice(entries.length - 120));
    await chrome.storage.local.set({ chapterCache: trimmed });
  } else {
    await chrome.storage.local.set({ chapterCache });
  }
}

export async function setCachedPage(imageUrl, data) {
  const { pageCache = {} } = await chrome.storage.local.get("pageCache");
  pageCache[imageUrl] = { ...data, cachedAt: Date.now() };
  // Keep cache bounded to 400 recent pages
  const entries = Object.entries(pageCache);
  if (entries.length > 400) {
    entries.sort((a, b) => (a[1].cachedAt || 0) - (b[1].cachedAt || 0));
    const trimmed = Object.fromEntries(entries.slice(entries.length - 400));
    await chrome.storage.local.set({ pageCache: trimmed });
  } else {
    await chrome.storage.local.set({ pageCache });
  }
}

export async function clearTranslationCache() {
  await chrome.storage.local.set({ pageCache: {}, chapterCache: {} });
}

export async function deleteHistoryItem(pageUrl, deleteChapterCache = false) {
  const { history = [], pageCache = {}, chapterCache = {}, seriesLibrary = {} } = await chrome.storage.local.get([
    "history",
    "pageCache",
    "chapterCache",
    "seriesLibrary"
  ]);

  const nextHistory = history.filter((h) => h.url !== pageUrl);

  let removedCacheCount = 0;
  if (deleteChapterCache && pageUrl) {
    if (chapterCache[pageUrl]) {
      delete chapterCache[pageUrl];
      removedCacheCount++;
    }
    for (const [imgUrl, entry] of Object.entries(pageCache)) {
      if (entry && entry.pageUrl === pageUrl) {
        delete pageCache[imgUrl];
        removedCacheCount++;
      }
    }
    // Also reset chapter translatedPages count if present
    for (const s of Object.values(seriesLibrary)) {
      if (s?.chapters && s.chapters[pageUrl]) {
        s.chapters[pageUrl].translatedPages = 0;
      }
    }
  }

  await chrome.storage.local.set({ history: nextHistory, pageCache, chapterCache, seriesLibrary });
  return { history: nextHistory, seriesLibrary, removedCacheCount };
}

export async function deleteChapterTranslationCache(pageUrl) {
  const { pageCache = {}, chapterCache = {}, seriesLibrary = {} } = await chrome.storage.local.get([
    "pageCache",
    "chapterCache",
    "seriesLibrary"
  ]);
  let removedCacheCount = 0;
  if (pageUrl) {
    if (chapterCache[pageUrl]) {
      delete chapterCache[pageUrl];
      removedCacheCount++;
    }
    for (const [imgUrl, entry] of Object.entries(pageCache)) {
      if (entry && entry.pageUrl === pageUrl) {
        delete pageCache[imgUrl];
        removedCacheCount++;
      }
    }
    for (const s of Object.values(seriesLibrary)) {
      if (s?.chapters && s.chapters[pageUrl]) {
        s.chapters[pageUrl].translatedPages = 0;
      }
    }
  }
  await chrome.storage.local.set({ pageCache, chapterCache, seriesLibrary });
  return { removedCacheCount, seriesLibrary };
}

export async function clearAllHistory(deleteAllCache = false) {
  const payload = { history: [] };
  if (deleteAllCache) {
    payload.pageCache = {};
    payload.chapterCache = {};
  }
  await chrome.storage.local.set(payload);
  return { cleared: true };
}

export async function getHistory() {
  const { history = [] } = await chrome.storage.local.get("history");
  return history;
}

export async function addErrorLog({ seriesTitle, chapterTitle, pageIndex, pageUrl, reason, model = "" }) {
  const { errorLogs = [] } = await chrome.storage.local.get("errorLogs");
  errorLogs.unshift({
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    time: new Date().toLocaleString("vi-VN"),
    seriesTitle: String(seriesTitle || "Không rõ"),
    chapterTitle: String(chapterTitle || ""),
    pageIndex: pageIndex || 0,
    pageUrl: String(pageUrl || ""),
    reason: String(reason || "Lỗi không xác định").slice(0, 240),
    model: String(model || "")
  });
  await chrome.storage.local.set({ errorLogs: errorLogs.slice(0, 80) });
  return errorLogs.slice(0, 80);
}

export async function getErrorLogs() {
  const { errorLogs = [] } = await chrome.storage.local.get("errorLogs");
  return errorLogs;
}

export async function clearErrorLogs() {
  await chrome.storage.local.set({ errorLogs: [] });
  return [];
}
