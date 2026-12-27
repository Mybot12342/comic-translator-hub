export const FREE_GEMINI_MODELS = [
  "gemma-4-26b-a4b-it",
  "gemma-4-31b-it",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3-flash"
];

export const DEFAULT_MODEL_RPM_LIMITS = {
  "gemma-4-31b-it": 30,
  "gemma-4-26b-a4b-it": 30,
  "gemini-3.5-flash-lite": 15,
  "gemini-3.1-flash-lite": 15,
  "gemini-helium": 5,
  "gemini-4-hydrogen": 5,
  "gemini-3.8-flash": 5,
  "gemini-3.6-flash": 5,
  "gemini-3-flash": 5,
  "gpt-4o-mini": 60
};

// Note: On Google AI Studio, 16K (Gemma 4) and 250K (Gemini) are TPM (Tokens Per Minute), NOT daily token caps!
export const DEFAULT_MODEL_TOKEN_LIMITS = {
  "gemma-4-31b-it": 16000,
  "gemma-4-26b-a4b-it": 16000,
  "gemini-3.5-flash-lite": 250000,
  "gemini-3.1-flash-lite": 250000,
  "gemini-helium": 250000,
  "gemini-4-hydrogen": 250000,
  "gemini-3.8-flash": 250000,
  "gemini-3.6-flash": 250000,
  "gemini-3-flash": 250000,
  "gpt-4o-mini": 200000
};

export const DEFAULT_MODEL_RPD_LIMITS = {
  "gemma-4-31b-it": 14400,
  "gemma-4-26b-a4b-it": 14400,
  "gemini-3.5-flash-lite": 500,
  "gemini-3.1-flash-lite": 500,
  "gemini-helium": 20,
  "gemini-4-hydrogen": 20,
  "gemini-3.8-flash": 20,
  "gemini-3.6-flash": 20,
  "gemini-3-flash": 20,
  "gpt-4o-mini": 1000
};

export const GENRE_OPTIONS = [
  "Hành động",
  "Fantasy",
  "Hệ thống / Thợ săn",
  "Hồi quy / Trọng sinh",
  "Tu tiên / Tiên hiệp",
  "Võ lâm / Murim",
  "Isekai / Chuyển sinh",
  "Đô thị",
  "Học đường / Đời thường",
  "Hài hước",
  "Lãng mạn / Ngôn tình",
  "Kinh dị / Trinh thám"
];

export const DEFAULT_SETTINGS = {
  provider: "gemini", // "gemini" | "openai"
  geminiApiKey: "",
  googleAccounts: [], // [{ id, label, email, apiKey }]
  activeGoogleAccountId: "",
  geminiModel: "gemma-4-26b-a4b-it",
  geminiFallbackModel: "gemma-4-31b-it, gemini-3.5-flash-lite, gemini-3.1-flash-lite, gemini-helium, gemini-4-hydrogen, gemini-3.8-flash, gemini-3.6-flash, gemini-3-flash",
  enabledModels: [...FREE_GEMINI_MODELS],
  modelOrder: [...FREE_GEMINI_MODELS],
  modelRpmLimits: { ...DEFAULT_MODEL_RPM_LIMITS },
  modelTokenLimits: { ...DEFAULT_MODEL_TOKEN_LIMITS },
  modelRpdLimits: { ...DEFAULT_MODEL_RPD_LIMITS },
  openaiApiKey: "",
  openaiBaseUrl: "https://api.openai.com/v1",
  openaiModel: "gpt-4o-mini",
  dailyTokenLimit: 750000,
  warnThresholdPercent: 80,
  comicType: "manga", // "manga" | "manhwa" | "manhua" | "comic"
  readingOrder: "RTL", // "RTL" | "LTR"
  layoutMode: "auto", // "auto" | "single" | "double" | "wide_strip" | "long_strip"
  layoutModeManual: false,
  selectedGenres: ["Hành động", "Fantasy"],
  defaultGenre: "Hành động, Fantasy",
  sourceLang: "Tự động",
  showFab: false,
  useLocalAi: true,
  localAiUrl: "http://127.0.0.1:8765",
  localAiProfile: "",
  skipColorCreditInManga: true,
  fastMode2UpStitch: false,
  fontScale: 1.0,
  customFontName: "",
  customFontDataUrl: "",
  customFontTarget: "dialogue" // "all" | "dialogue" | "action" | "skill"
};

const DEPRECATED_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash", "gemini-1.5-flash"]);

export const EXCLUDED_MODEL_RE = /(embedding|imagen|veo|lyria|tts|transcribe|live|aqa|nano[- ]?banana|image|genie|decision|robotics|computer[- ]?use|audio|gemma[- ]?[123]|antigravity|deep[- ]?research|latest|gemini[- ]?2\.5|gemini[- ]?2\.0|gemini[- ]?1\.5|\bpro\b|argon|carbon|neon|omni|gemini[- ]?3\.7|gemini[- ]?3\.5[- ]?flash(?!-lite)|gemini[- ]?4[- ]?helium)/i;

export function isUsableTranslationModel(id, label = "") {
  const s = `${id || ""} ${label || ""}`.trim();
  if (!id) return false;
  if (FREE_GEMINI_MODELS.includes(id)) return true;
  if (DEPRECATED_MODELS.has(id)) return false;
  return !EXCLUDED_MODEL_RE.test(s);
}

function todayKey() {
  // Google AI Studio resets daily RPD/TPD quotas at midnight Pacific Time (America/Los_Angeles)
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());
  } catch {
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, "0");
    const d = String(now.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
}

export function getPtResetInfo() {
  // Return current PT day key and approximate next reset hour in local Vietnam time
  const day = todayKey();
  let resetHourLocal = "15:00";
  try {
    const now = new Date();
    const ptParts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      timeZoneName: "shortOffset"
    }).formatToParts(now);
    const tzName = ptParts.find((p) => p.type === "timeZoneName")?.value || "GMT-8";
    // PDT (GMT-7) -> 00:00 PT = 14:00 ICT (GMT+7); PST (GMT-8) -> 00:00 PT = 15:00 ICT
    resetHourLocal = tzName.includes("-7") ? "14:00" : "15:00";
  } catch {
    resetHourLocal = "15:00";
  }
  return { day, resetHourLocal };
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
  if (!Array.isArray(merged.selectedGenres) || merged.selectedGenres.length === 0) {
    const rawStr = String(merged.defaultGenre || "").toLowerCase();
    const tokens = rawStr
      .split(/[,/]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const matched = GENRE_OPTIONS.filter((opt) => {
      const lo = opt.toLowerCase();
      return tokens.some((t) => lo.includes(t) || t.includes(lo));
    });
    merged.selectedGenres = matched.length ? matched.slice(0, 5) : [...DEFAULT_SETTINGS.selectedGenres];
    merged.defaultGenre = merged.selectedGenres.join(", ");
    migrated = true;
  } else {
    merged.selectedGenres = merged.selectedGenres
      .map((g) => String(g || "").trim())
      .filter(Boolean)
      .slice(0, 5);
    merged.defaultGenre = merged.selectedGenres.join(", ");
  }
  if (!Array.isArray(merged.googleAccounts)) {
    merged.googleAccounts = [];
    migrated = true;
  }
  if (merged.googleAccounts.length === 0 && merged.geminiApiKey) {
    merged.googleAccounts = [
      {
        id: "default",
        label: "Tài khoản chính",
        email: "",
        apiKey: merged.geminiApiKey
      }
    ];
    merged.activeGoogleAccountId = "default";
    migrated = true;
  } else if (merged.googleAccounts.length > 0 && !merged.activeGoogleAccountId) {
    merged.activeGoogleAccountId = merged.googleAccounts[0].id;
    merged.geminiApiKey = merged.googleAccounts[0].apiKey || merged.geminiApiKey;
    migrated = true;
  }
  if (migrated && settings) {
    await chrome.storage.local.set({ settings: merged });
  }
  return merged;
}

export async function upsertGoogleAccount({ id = "", label = "", email = "", apiKey = "", setActive = true }) {
  const settings = await getSettings();
  const cleanKey = String(apiKey || "").trim();
  const cleanLabel = String(label || "").trim() || String(email || "").trim() || "Tài khoản Google";
  const cleanEmail = String(email || "").trim();
  if (!cleanKey) {
    throw new Error("Hãy nhập API Key AI Studio cho tài khoản này.");
  }

  const accounts = [...(settings.googleAccounts || [])];
  let targetId = id ? String(id) : "";
  const idx = targetId ? accounts.findIndex((a) => a.id === targetId) : -1;
  let apiKeyChanged = false;
  if (idx >= 0) {
    apiKeyChanged = Boolean(accounts[idx].apiKey && accounts[idx].apiKey.trim() !== cleanKey);
    accounts[idx] = { ...accounts[idx], label: cleanLabel, email: cleanEmail, apiKey: cleanKey };
  } else {
    targetId = accounts.length === 0 ? "default" : `acc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    accounts.push({ id: targetId, label: cleanLabel, email: cleanEmail, apiKey: cleanKey });
  }

  // If the user replaced the API key on an existing account slot, reset today's exhausted locks/counters for that slot
  if (apiKeyChanged && targetId) {
    await withStorageLock(async () => {
      const rawStore = await chrome.storage.local.get([
        "tokensByDay",
        "tokensByDayByModel",
        "usageStatsByDayByModel",
        "accountUsageByDay"
      ]);
      const key = todayKey();
      if (targetId === "default") {
        const tokensByDay = rawStore.tokensByDay || {};
        const tokensByDayByModel = rawStore.tokensByDayByModel || {};
        const usageStatsByDayByModel = rawStore.usageStatsByDayByModel || {};
        delete tokensByDay[key];
        delete tokensByDayByModel[key];
        delete usageStatsByDayByModel[key];
        await chrome.storage.local.set({ tokensByDay, tokensByDayByModel, usageStatsByDayByModel });
      } else {
        const accountUsageByDay = rawStore.accountUsageByDay || {};
        const bucket = accountUsageByDay[targetId] || {};
        if (bucket.tokensByDay) delete bucket.tokensByDay[key];
        if (bucket.tokensByDayByModel) delete bucket.tokensByDayByModel[key];
        if (bucket.usageStatsByDayByModel) delete bucket.usageStatsByDayByModel[key];
        accountUsageByDay[targetId] = bucket;
        await chrome.storage.local.set({ accountUsageByDay });
      }
    });
  }

  const nextActive = setActive ? targetId : settings.activeGoogleAccountId || targetId;
  const activeAcc = accounts.find((a) => a.id === nextActive) || accounts[0];
  return saveSettings({
    googleAccounts: accounts,
    activeGoogleAccountId: activeAcc.id,
    geminiApiKey: activeAcc.apiKey || ""
  });
}

export async function switchGoogleAccount(accountId) {
  const settings = await getSettings();
  const accounts = settings.googleAccounts || [];
  const target = accounts.find((a) => a.id === accountId);
  if (!target) {
    throw new Error("Không tìm thấy tài khoản Google đã chọn.");
  }
  return saveSettings({
    activeGoogleAccountId: target.id,
    geminiApiKey: target.apiKey || ""
  });
}

export async function deleteGoogleAccount(accountId) {
  const settings = await getSettings();
  const accounts = (settings.googleAccounts || []).filter((a) => a.id !== accountId);
  const nextActive =
    settings.activeGoogleAccountId === accountId
      ? accounts[0]?.id || ""
      : settings.activeGoogleAccountId;
  const activeAcc = accounts.find((a) => a.id === nextActive);
  return saveSettings({
    googleAccounts: accounts,
    activeGoogleAccountId: nextActive,
    geminiApiKey: activeAcc?.apiKey || ""
  });
}

function getActiveAccountKey(settings) {
  return String(settings?.activeGoogleAccountId || "default") || "default";
}

function readAccountBuckets(raw, accountKey) {
  if (accountKey === "default") {
    return {
      tokensByDay: raw.tokensByDay || {},
      tokensByDayByModel: raw.tokensByDayByModel || {},
      usageStatsByDayByModel: raw.usageStatsByDayByModel || {}
    };
  }
  const all = raw.accountUsageByDay || {};
  const bucket = all[accountKey] || {};
  return {
    tokensByDay: bucket.tokensByDay || {},
    tokensByDayByModel: bucket.tokensByDayByModel || {},
    usageStatsByDayByModel: bucket.usageStatsByDayByModel || {}
  };
}

export function saveSettings(partial) {
  return withStorageLock(async () => {
    const current = await getSettings();
    const merged = { ...current, ...partial };
    await chrome.storage.local.set({ settings: merged });
    return merged;
  });
}

export async function getDiscoveredModels() {
  const { discoveredModels = [] } = await chrome.storage.local.get("discoveredModels");
  return Array.isArray(discoveredModels) ? discoveredModels : [];
}

export async function saveDiscoveredModels(models) {
  await chrome.storage.local.set({ discoveredModels: Array.isArray(models) ? models : [] });
  return models;
}

// Serialized storage mutex so parallel translation workers NEVER overwrite each other's RPD/token increments
let _storageWriteChain = Promise.resolve();
function withStorageLock(task) {
  const next = _storageWriteChain.then(task, task);
  _storageWriteChain = next.catch(() => {});
  return next;
}

const QUOTA_ZERO_LOCK_MIGRATION_KEY = "quotaZeroLockMigratedV1";
let _quotaZeroMigrationPromise = null;

function ensureQuotaZeroLockMigration() {
  if (_quotaZeroMigrationPromise) return _quotaZeroMigrationPromise;
  _quotaZeroMigrationPromise = (async () => {
    try {
      const raw = await chrome.storage.local.get([
        QUOTA_ZERO_LOCK_MIGRATION_KEY,
        "usageStatsByDayByModel",
        "accountUsageByDay"
      ]);
      if (raw[QUOTA_ZERO_LOCK_MIGRATION_KEY]) return;

      let changed = false;
      const scrubStatsMap = (byDay) => {
        if (!byDay || typeof byDay !== "object") return;
        for (const dayStats of Object.values(byDay)) {
          if (!dayStats || typeof dayStats !== "object") continue;
          for (const stat of Object.values(dayStats)) {
            if (stat && typeof stat === "object" && /Quota\s*0\/0/i.test(String(stat.exhaustedReason || ""))) {
              stat.exhaustedReason = "";
              changed = true;
            }
          }
        }
      };

      const usageStatsByDayByModel = raw.usageStatsByDayByModel || {};
      const accountUsageByDay = raw.accountUsageByDay || {};
      scrubStatsMap(usageStatsByDayByModel);
      for (const bucket of Object.values(accountUsageByDay)) {
        if (bucket && typeof bucket === "object") {
          scrubStatsMap(bucket.usageStatsByDayByModel);
        }
      }

      const patch = { [QUOTA_ZERO_LOCK_MIGRATION_KEY]: true };
      if (changed) {
        patch.usageStatsByDayByModel = usageStatsByDayByModel;
        patch.accountUsageByDay = accountUsageByDay;
      }
      await chrome.storage.local.set(patch);
    } catch {
      // non-fatal
    }
  })();
  return _quotaZeroMigrationPromise;
}

export async function getModelQuotas(settingsOverride = null, tpmByModel = {}) {
  await ensureQuotaZeroLockMigration();
  const settings = settingsOverride || (await getSettings());
  const accountKey = getActiveAccountKey(settings);
  const rawStore = await chrome.storage.local.get([
    "tokensByDayByModel",
    "usageStatsByDayByModel",
    "accountUsageByDay"
  ]);
  const { tokensByDayByModel, usageStatsByDayByModel } = readAccountBuckets(rawStore, accountKey);
  const discovered = await getDiscoveredModels();
  const { day: key, resetHourLocal } = getPtResetInfo();
  const dayMap = tokensByDayByModel[key] || {};
  const statsMap = usageStatsByDayByModel[key] || {};
  const rpmLimits = { ...DEFAULT_MODEL_RPM_LIMITS, ...(settings.modelRpmLimits || {}) };
  const tpmLimits = { ...DEFAULT_MODEL_TOKEN_LIMITS, ...(settings.modelTokenLimits || {}) };
  const rpdLimits = { ...DEFAULT_MODEL_RPD_LIMITS, ...(settings.modelRpdLimits || {}) };
  const warnPercent = Math.max(10, Math.min(99, Number(settings.warnThresholdPercent || 80)));

  const seen = new Set();
  const list = [];
  for (const m of [
    ...FREE_GEMINI_MODELS,
    ...discovered.filter((d) => isUsableTranslationModel(d?.id, d?.label)).map((d) => d.id),
    ...(settings.enabledModels || []).filter((id) => isUsableTranslationModel(id))
  ]) {
    if (m && !seen.has(m)) {
      seen.add(m);
      list.push(m);
    }
  }
  if (settings.provider === "openai" && settings.openaiModel && !seen.has(settings.openaiModel)) {
    list.push(settings.openaiModel);
  }

  const now = Date.now();
  const quotas = {};
  for (const m of list) {
    const stat = statsMap[m] || {};
    const usedTokens = Number(stat.totalTokens ?? dayMap[m] ?? 0);
    const promptTokens = Number(stat.promptTokens || 0);
    const candidatesTokens = Number(stat.candidatesTokens || 0);
    const thoughtsTokens = Number(stat.thoughtsTokens || 0);
    const usedRequests = Number(stat.requests || 0);

    // Compute exact sliding 60-second RPM & TPM windows from persisted recent60s log (survives MV3 worker restarts!)
    const recent = Array.isArray(stat.recent60s)
      ? stat.recent60s.filter((e) => e && now - Number(e.t || 0) < 60000)
      : [];
    const rpmUsed = recent.reduce((s, e) => s + Number(e.req ?? 1), 0);
    const persistedTpm = recent.reduce((s, e) => s + Number(e.tok || 0), 0);
    const tpmWindowTokens = Math.max(persistedTpm, Number(tpmByModel?.[m] || 0));

    const exhaustedReason = String(stat.exhaustedReason || "");
    const rpmLimit = Math.max(1, Number(rpmLimits[m] || (m.startsWith("gemma-4-") ? 30 : m.includes("flash-lite") ? 15 : 5)));
    const tpmLimit = Math.max(1000, Number(tpmLimits[m] || (m.startsWith("gemma-4-") ? 16000 : 250000)));
    const rpdLimit = Math.max(1, Number(rpdLimits[m] || (m.startsWith("gemma-4-") ? 14400 : m.includes("flash-lite") ? 500 : 20)));

    const rpmPercent = Math.min(100, Math.round((rpmUsed / rpmLimit) * 100));
    const tpmPercent = Math.min(100, Math.round((tpmWindowTokens / tpmLimit) * 100));
    const rpdPercent = Math.min(100, Math.round((usedRequests / rpdLimit) * 100));

    // Daily quota on Google AI Studio is strictly RPD (Requests Per Day); TPM/RPM are 60-second sliding windows!
    const isDailyLocked = Boolean(exhaustedReason);
    const isMinuteBusy = rpmUsed >= rpmLimit || tpmPercent >= 92;
    const isReached = isDailyLocked || usedRequests >= rpdLimit;
    const isWarning = !isReached && rpdPercent >= warnPercent;

    quotas[m] = {
      model: m,
      usedTokens,
      promptTokens,
      candidatesTokens,
      thoughtsTokens,
      usedRequests,
      rpmUsed,
      rpmLimit,
      rpmPercent,
      tpmWindowTokens,
      tpmLimit,
      tpmPercent,
      limit: tpmLimit, // backwards-compatible alias
      rpdLimit,
      percent: rpdPercent, // primary daily progress % = RPD % (matches AI Studio!)
      rpdPercent,
      isMinuteBusy,
      isWarning,
      isReached,
      isDailyLocked,
      exhaustedReason,
      isManualSync: Boolean(stat.isManualSync),
      day: key,
      resetHourLocal
    };
  }
  return quotas;
}

export async function getQuotaStatus(settingsOverride = null, tpmByModel = {}) {
  const settings = settingsOverride || (await getSettings());
  const accountKey = getActiveAccountKey(settings);
  const rawStore = await chrome.storage.local.get(["tokensByDay", "accountUsageByDay"]);
  const { tokensByDay } = readAccountBuckets(rawStore, accountKey);
  const modelQuotas = await getModelQuotas(settings, tpmByModel);
  const { day: key, resetHourLocal } = getPtResetInfo();
  const enabled =
    Array.isArray(settings.enabledModels) && settings.enabledModels.length
      ? settings.enabledModels
      : FREE_GEMINI_MODELS;

  const usedTokens = Number(tokensByDay[key] || 0);
  const usedRequests = enabled.reduce((s, m) => s + Number(modelQuotas[m]?.usedRequests || 0), 0);
  const dailyRpdLimit = Math.max(
    1,
    enabled.reduce((s, m) => s + Number(modelQuotas[m]?.rpdLimit || 0), 0)
  );
  const dailyTokenLimit = Math.max(
    1000,
    settings.provider === "openai"
      ? Number(settings.dailyTokenLimit || 200000)
      : Number(settings.dailyTokenLimit || 2500000)
  );
  const warnPercent = Math.max(10, Math.min(99, Number(settings.warnThresholdPercent || 80)));
  const percent =
    settings.provider === "openai"
      ? Math.min(100, Math.round((usedTokens / dailyTokenLimit) * 100))
      : Math.min(100, Math.round((usedRequests / dailyRpdLimit) * 100));
  const allEnabledReached =
    settings.provider === "gemini" &&
    enabled.every((m) => modelQuotas[m]?.isReached);
  const isReached =
    settings.provider === "openai"
      ? usedTokens >= dailyTokenLimit
      : allEnabledReached;
  const isWarning = !isReached && percent >= warnPercent;
  return {
    usedTokens,
    usedRequests,
    dailyRpdLimit,
    dailyTokenLimit,
    warnPercent,
    percent,
    isWarning,
    isReached,
    day: key,
    resetHourLocal,
    modelQuotas
  };
}

function trimStoreToDays(store, maxDays = 14) {
  const keys = Object.keys(store).sort();
  while (keys.length > maxDays) {
    delete store[keys.shift()];
  }
}

export function addTokenUsage(usageInfo, modelName = "") {
  return withStorageLock(async () => {
    const settings = await getSettings();
    const accountKey = getActiveAccountKey(settings);
    const isObj = usageInfo && typeof usageInfo === "object";
    const totalDelta = Math.max(0, Math.round(Number(isObj ? usageInfo.totalTokens : usageInfo) || 0));
    const promptDelta = Math.max(0, Math.round(Number(isObj ? usageInfo.promptTokens : 0) || 0));
    const candidatesDelta = Math.max(0, Math.round(Number(isObj ? usageInfo.candidatesTokens : 0) || 0));
    const thoughtsDelta = Math.max(0, Math.round(Number(isObj ? usageInfo.thoughtsTokens : 0) || 0));
    const reqDelta = isObj && usageInfo.requests !== undefined ? Math.max(0, Number(usageInfo.requests) || 0) : 1;

    const rawStore = await chrome.storage.local.get([
      "tokensByDay",
      "tokensByDayByModel",
      "usageStatsByDayByModel",
      "accountUsageByDay"
    ]);
    const { tokensByDay, tokensByDayByModel, usageStatsByDayByModel } = readAccountBuckets(rawStore, accountKey);
    const key = todayKey();
    const now = Date.now();
    tokensByDay[key] = Number(tokensByDay[key] || 0) + totalDelta;

    if (modelName) {
      if (!tokensByDayByModel[key]) tokensByDayByModel[key] = {};
      tokensByDayByModel[key][modelName] = Number(tokensByDayByModel[key][modelName] || 0) + totalDelta;

      if (!usageStatsByDayByModel[key]) usageStatsByDayByModel[key] = {};
      const prev = usageStatsByDayByModel[key][modelName] || {};
      const recent60s = Array.isArray(prev.recent60s)
        ? prev.recent60s.filter((e) => e && now - Number(e.t || 0) < 60000)
        : [];
      if (reqDelta > 0 || totalDelta > 0) {
        recent60s.push({ t: now, tok: totalDelta, req: reqDelta });
      }
      usageStatsByDayByModel[key][modelName] = {
        promptTokens: Number(prev.promptTokens || 0) + promptDelta,
        candidatesTokens: Number(prev.candidatesTokens || 0) + candidatesDelta,
        thoughtsTokens: Number(prev.thoughtsTokens || 0) + thoughtsDelta,
        totalTokens: Number(prev.totalTokens ?? tokensByDayByModel[key][modelName] - totalDelta) + totalDelta,
        requests: Number(prev.requests || 0) + reqDelta,
        recent60s,
        exhaustedReason: prev.exhaustedReason || "",
        isManualSync: false
      };
    }

    for (const store of [tokensByDay, tokensByDayByModel, usageStatsByDayByModel]) {
      trimStoreToDays(store, 14);
    }
    if (accountKey === "default") {
      await chrome.storage.local.set({ tokensByDay, tokensByDayByModel, usageStatsByDayByModel });
    } else {
      const accountUsageByDay = rawStore.accountUsageByDay || {};
      accountUsageByDay[accountKey] = { tokensByDay, tokensByDayByModel, usageStatsByDayByModel };
      await chrome.storage.local.set({ accountUsageByDay });
    }
    return getQuotaStatus(settings);
  });
}

export function markModelDailyExhausted(modelName, reason = "Chạm giới hạn RPD Google AI Studio") {
  return withStorageLock(async () => {
    const settings = await getSettings();
    if (!modelName) return getQuotaStatus(settings);
    const accountKey = getActiveAccountKey(settings);
    const rawStore = await chrome.storage.local.get(["usageStatsByDayByModel", "accountUsageByDay", "tokensByDay", "tokensByDayByModel"]);
    const { tokensByDay, tokensByDayByModel, usageStatsByDayByModel } = readAccountBuckets(rawStore, accountKey);
    const key = todayKey();
    if (!usageStatsByDayByModel[key]) usageStatsByDayByModel[key] = {};
    const prev = usageStatsByDayByModel[key][modelName] || {};
    usageStatsByDayByModel[key][modelName] = {
      promptTokens: Number(prev.promptTokens || 0),
      candidatesTokens: Number(prev.candidatesTokens || 0),
      thoughtsTokens: Number(prev.thoughtsTokens || 0),
      totalTokens: Number(prev.totalTokens || 0),
      requests: Number(prev.requests || 0),
      recent60s: Array.isArray(prev.recent60s) ? prev.recent60s : [],
      exhaustedReason: String(reason || "Chạm RPD").slice(0, 120),
      isManualSync: Boolean(prev.isManualSync)
    };
    trimStoreToDays(usageStatsByDayByModel, 14);
    if (accountKey === "default") {
      await chrome.storage.local.set({ usageStatsByDayByModel });
    } else {
      const accountUsageByDay = rawStore.accountUsageByDay || {};
      accountUsageByDay[accountKey] = { tokensByDay, tokensByDayByModel, usageStatsByDayByModel };
      await chrome.storage.local.set({ accountUsageByDay });
    }
    return getQuotaStatus(settings);
  });
}

export function setModelUsageOverride(modelName, { usedTokens = 0, usedRequests = 0, clearLock = false } = {}) {
  return withStorageLock(async () => {
    const settings = await getSettings();
    if (!modelName) return getQuotaStatus(settings);
    const accountKey = getActiveAccountKey(settings);
    const nextTokens = Math.max(0, Math.round(Number(usedTokens) || 0));
    const nextReqs = Math.max(0, Math.round(Number(usedRequests) || 0));

    const rawStore = await chrome.storage.local.get([
      "tokensByDay",
      "tokensByDayByModel",
      "usageStatsByDayByModel",
      "accountUsageByDay"
    ]);
    const { tokensByDay, tokensByDayByModel, usageStatsByDayByModel } = readAccountBuckets(rawStore, accountKey);
    const key = todayKey();
    if (!tokensByDayByModel[key]) tokensByDayByModel[key] = {};
    if (!usageStatsByDayByModel[key]) usageStatsByDayByModel[key] = {};

    const prevTokens = Number(usageStatsByDayByModel[key][modelName]?.totalTokens ?? tokensByDayByModel[key][modelName] ?? 0);
    tokensByDayByModel[key][modelName] = nextTokens;
    tokensByDay[key] = Math.max(0, Number(tokensByDay[key] || 0) - prevTokens + nextTokens);

    const prev = usageStatsByDayByModel[key][modelName] || {};
    usageStatsByDayByModel[key][modelName] = {
      promptTokens: Number(prev.promptTokens || 0),
      candidatesTokens: Number(prev.candidatesTokens || 0),
      thoughtsTokens: Number(prev.thoughtsTokens || 0),
      totalTokens: nextTokens,
      requests: nextReqs,
      recent60s: nextReqs === 0 && nextTokens === 0 ? [] : Array.isArray(prev.recent60s) ? prev.recent60s : [],
      exhaustedReason: clearLock ? "" : String(prev.exhaustedReason || ""),
      isManualSync: true
    };

    if (accountKey === "default") {
      await chrome.storage.local.set({ tokensByDay, tokensByDayByModel, usageStatsByDayByModel });
    } else {
      const accountUsageByDay = rawStore.accountUsageByDay || {};
      accountUsageByDay[accountKey] = { tokensByDay, tokensByDayByModel, usageStatsByDayByModel };
      await chrome.storage.local.set({ accountUsageByDay });
    }
    return getQuotaStatus(settings);
  });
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

export function normalizeChapterUrl(pageUrl) {
  const raw = String(pageUrl || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    u.hash = "";
    u.searchParams.delete("page");
    u.searchParams.delete("p");
    u.searchParams.delete("pg");
    // Strip trailing SPA page segment, e.g. MangaDex /chapter/<uuid>/4 -> /chapter/<uuid>
    let path = u.pathname.replace(
      /(\/(?:chapter|chapters|chap|ch|read|episode|ep|c)\/[^/]+)\/\d+\/?$/i,
      "$1"
    );
    if (path.length > 1) path = path.replace(/\/+$/, "");
    u.pathname = path;
    return u.toString();
  } catch {
    return raw;
  }
}

export function cleanChapterTitle(chapterTitle) {
  return String(chapterTitle || "")
    .trim()
    .replace(/^\s*(?:(?:page|p\.?|trang)\s*)?\d+\s*[|\-–—:]\s*/i, "")
    .trim();
}

function parseViTime(s) {
  const m = String(s || "").match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return 0;
  return new Date(
    Number(m[6]),
    Number(m[5]) - 1,
    Number(m[4]),
    Number(m[1]),
    Number(m[2]),
    Number(m[3] || 0)
  ).getTime();
}

function mergeDuplicateChaptersInSeries(series) {
  const rawChapters = series?.chapters && typeof series.chapters === "object" ? series.chapters : {};
  const merged = {};
  let changed = false;

  for (const [rawKey, chap] of Object.entries(rawChapters)) {
    if (!chap || typeof chap !== "object") continue;
    const rawUrl = String(chap.url || rawKey || "").trim();
    const normUrl = normalizeChapterUrl(rawUrl);
    const cleanedTitle = cleanChapterTitle(chap.title || normUrl || "Chapter") || "Chapter";
    const key = normUrl || cleanedTitle || rawKey;

    if (key !== rawKey || cleanedTitle !== String(chap.title || "") || normUrl !== rawUrl) {
      changed = true;
    }

    if (!merged[key]) {
      merged[key] = {
        ...chap,
        title: cleanedTitle,
        url: normUrl || rawUrl,
        translatedPages: Number(chap.translatedPages || 0),
        updatedAt: String(chap.updatedAt || "")
      };
    } else {
      changed = true;
      const cur = merged[key];
      cur.translatedPages = Number(cur.translatedPages || 0) + Number(chap.translatedPages || 0);
      if (parseViTime(chap.updatedAt) >= parseViTime(cur.updatedAt)) {
        cur.updatedAt = String(chap.updatedAt || cur.updatedAt || "");
        if (cleanedTitle) cur.title = cleanedTitle;
      }
      if (!cur.url && (normUrl || rawUrl)) cur.url = normUrl || rawUrl;
    }
  }

  return { chapters: merged, changed };
}

const CHAPTER_DEDUPE_MIGRATION_KEY = "chapterDedupeMigratedV1";
let _chapterDedupeMigrationPromise = null;

function ensureChapterDedupeMigration() {
  if (_chapterDedupeMigrationPromise) return _chapterDedupeMigrationPromise;
  _chapterDedupeMigrationPromise = (async () => {
    try {
      const raw = await chrome.storage.local.get([
        CHAPTER_DEDUPE_MIGRATION_KEY,
        "seriesLibrary",
        "history"
      ]);
      if (raw[CHAPTER_DEDUPE_MIGRATION_KEY]) return;

      const seriesLibrary = raw.seriesLibrary && typeof raw.seriesLibrary === "object" ? raw.seriesLibrary : {};
      let changed = false;
      for (const s of Object.values(seriesLibrary)) {
        if (!s || typeof s !== "object") continue;
        const res = mergeDuplicateChaptersInSeries(s);
        if (res.changed) {
          s.chapters = res.chapters;
          changed = true;
        }
      }

      const rawHistory = Array.isArray(raw.history) ? raw.history : [];
      const hMap = new Map();
      const nextHistory = [];
      for (const h of rawHistory) {
        if (!h || typeof h !== "object") continue;
        const normUrl = normalizeChapterUrl(h.url);
        const cleanedTitle = cleanChapterTitle(h.chapterTitle || h.seriesTitle || "");
        const key = normUrl || `${h.seriesTitle || ""}::${cleanedTitle}`;
        if (normUrl !== String(h.url || "") || cleanedTitle !== String(h.chapterTitle || "")) {
          changed = true;
        }
        if (!hMap.has(key)) {
          const item = {
            ...h,
            url: normUrl || String(h.url || ""),
            chapterTitle: cleanedTitle || h.seriesTitle || "Chapter",
            translatedPages: Number(h.translatedPages || 0)
          };
          hMap.set(key, item);
          nextHistory.push(item);
        } else {
          changed = true;
          const prev = hMap.get(key);
          prev.translatedPages = Number(prev.translatedPages || 0) + Number(h.translatedPages || 0);
          if (parseViTime(h.updatedAt) > parseViTime(prev.updatedAt)) {
            prev.updatedAt = h.updatedAt;
          }
        }
      }

      const patch = { [CHAPTER_DEDUPE_MIGRATION_KEY]: true };
      if (changed) {
        patch.seriesLibrary = seriesLibrary;
        patch.history = nextHistory;
      }
      await chrome.storage.local.set(patch);
    } catch {
      // non-fatal
    }
  })();
  return _chapterDedupeMigrationPromise;
}

export async function getSeriesLibrary() {
  await ensureChapterDedupeMigration();
  const { seriesLibrary = {} } = await chrome.storage.local.get("seriesLibrary");
  return seriesLibrary;
}

export async function getSeriesGlossary(seriesTitle) {
  const lib = await getSeriesLibrary();
  return lib[seriesTitle]?.glossary || [];
}

export const SERIES_FAST_MODE_CHAPTERS = 10;
const GLOSSARY_MAX_STORED = 120;
const GLOSSARY_PROMPT_LIMIT = 30;
const WORLD_SUMMARY_MAX = 260;
const PRONOUN_RULES_MAX = 10;
const STYLE_EXAMPLES_MAX = 5;
const CORRECTIONS_MAX = 25;
const RECENT_LINES_MAX = 20;

export function selectTopGlossary(list, maxCount = GLOSSARY_PROMPT_LIMIT) {
  if (!Array.isArray(list) || !list.length) return [];
  const cap = Math.max(0, Number(maxCount) || 0);
  if (cap === 0) return [];
  return list
    .filter((g) => g && g.source && g.target)
    .map((g) => normalizeGlossaryItem(g))
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      const hitDiff = Number(b.hits || 0) - Number(a.hits || 0);
      if (hitDiff !== 0) return hitDiff;
      return Number(b.lastSeenAt || 0) - Number(a.lastSeenAt || 0);
    })
    .slice(0, cap);
}

function normalizeGlossaryItem(raw, nowTs = Date.now()) {
  return {
    source: String(raw?.source || "").trim().slice(0, 80),
    target: String(raw?.target || "").trim().slice(0, 80),
    note: String(raw?.note || "").trim().slice(0, 60),
    kind: String(raw?.kind || "").trim().slice(0, 24),
    hits: Math.max(1, Math.round(Number(raw?.hits) || 1)),
    pinned: Boolean(raw?.pinned),
    lastSeenAt: Number(raw?.lastSeenAt) || nowTs
  };
}

function normalizeStringList(rawList, maxItems, maxLen) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const clean = String(item || "").trim().slice(0, maxLen);
    if (!clean) continue;
    const lk = clean.toLowerCase();
    if (seen.has(lk)) continue;
    seen.add(lk);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeCorrectionsList(rawList, maxItems = CORRECTIONS_MAX) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const c of rawList) {
    if (!c || typeof c !== "object") continue;
    const before = String(c.before || "").trim().slice(0, 140);
    const after = String(c.after || "").trim().slice(0, 140);
    if (!before || !after) continue;
    const key = `${before.toLowerCase()}|||${after.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ before, after, at: Number(c.at) || Date.now() });
  }
  return out.slice(-maxItems);
}

function normalizeSeriesBible(rawBible) {
  const b = rawBible && typeof rawBible === "object" ? rawBible : {};
  return {
    protagonist: String(b.protagonist || "").trim().slice(0, 180),
    setting: String(b.setting || "").trim().slice(0, 220),
    worldNotes: normalizeStringList(b.worldNotes, 12, 110),
    worldSummary: String(b.worldSummary || "").trim().slice(0, WORLD_SUMMARY_MAX),
    pronounRules: normalizeStringList(b.pronounRules, PRONOUN_RULES_MAX, 80),
    styleExamples: normalizeStringList(b.styleExamples, STYLE_EXAMPLES_MAX, 110),
    corrections: normalizeCorrectionsList(b.corrections, CORRECTIONS_MAX),
    recentLines: normalizeStringList(b.recentLines, RECENT_LINES_MAX, 120),
    pagesSinceConsolidation: Math.max(0, Math.round(Number(b.pagesSinceConsolidation) || 0)),
    fastModeOverride:
      b.fastModeOverride === true
        ? true
        : b.fastModeOverride === false
          ? false
          : null
  };
}

function mergeGlossaryEntries(existingList, updates, { nowTs = Date.now(), isConsolidation = false } = {}) {
  const map = new Map();
  for (const raw of Array.isArray(existingList) ? existingList : []) {
    if (!raw || !raw.source || !raw.target) continue;
    const norm = normalizeGlossaryItem(raw, nowTs);
    map.set(norm.source.toLowerCase(), norm);
  }
  for (const item of Array.isArray(updates) ? updates : []) {
    if (!item || !item.source || !item.target) continue;
    const src = String(item.source).trim().slice(0, 80);
    const tgt = String(item.target).trim().slice(0, 80);
    if (!src || !tgt) continue;
    const note = String(item.note || "").trim().slice(0, 60);
    const kind = String(item.kind || "").trim().slice(0, 24);
    const lk = src.toLowerCase();
    const prev = map.get(lk);
    if (prev) {
      const nextHits = isConsolidation
        ? Math.max(Number(prev.hits || 1), Number(item.hits || 1))
        : Number(prev.hits || 1) + 1;
      if (prev.pinned) {
        // Strictly protect pinned entries: NEVER overwrite target or note
        map.set(lk, {
          ...prev,
          kind: prev.kind || kind,
          hits: nextHits,
          pinned: true,
          lastSeenAt: nowTs
        });
      } else {
        map.set(lk, {
          source: prev.source || src,
          target: tgt,
          note: note || prev.note || "",
          kind: kind || prev.kind || "",
          hits: nextHits,
          pinned: Boolean(item.pinned),
          lastSeenAt: nowTs
        });
      }
    } else {
      map.set(lk, {
        source: src,
        target: tgt,
        note,
        kind,
        hits: Math.max(1, Math.round(Number(item.hits) || 1)),
        pinned: Boolean(item.pinned),
        lastSeenAt: Number(item.lastSeenAt) || nowTs
      });
    }
  }
  return selectTopGlossary(Array.from(map.values()), GLOSSARY_MAX_STORED);
}

export function normalizeSeriesGroup(comicType) {
  const t = String(comicType || "").toLowerCase();
  if (t === "manhwa" || t === "manhua") return "manhwa_manhua";
  return "manga";
}

export function computeSeriesBibleState(series) {
  const chapVals = Object.values(series?.chapters || {});
  const withPages = chapVals.filter((c) => Number(c?.translatedPages || 0) > 0).length;
  const translatedChaptersCount = withPages > 0 ? withPages : chapVals.length;
  const bible = normalizeSeriesBible(series?.bible);
  const { protagonist, setting, worldNotes, worldSummary, pronounRules, styleExamples, corrections, fastModeOverride } = bible;
  const glossaryCount = Array.isArray(series?.glossary) ? series.glossary.length : 0;
  const hasUsableMemory = Boolean(
    protagonist ||
      setting ||
      worldSummary ||
      worldNotes.length >= 3 ||
      pronounRules.length > 0 ||
      corrections.length > 0 ||
      glossaryCount >= 3
  );
  const fastModeActive =
    hasUsableMemory &&
    (fastModeOverride === true ||
      (fastModeOverride !== false && translatedChaptersCount >= SERIES_FAST_MODE_CHAPTERS));
  const progressPct = Math.min(
    100,
    Math.round((translatedChaptersCount / SERIES_FAST_MODE_CHAPTERS) * 100)
  );

  const settingEffective = setting || worldNotes.slice(-3).join("; ");
  const profileParts = [];
  if (protagonist) profileParts.push(`NV: ${protagonist}`);
  if (!worldSummary && settingEffective) profileParts.push(`Bối cảnh: ${settingEffective}`);
  const compactProfile = profileParts.join(" | ").slice(0, WORLD_SUMMARY_MAX);

  return {
    group: normalizeSeriesGroup(series?.comicType),
    translatedChaptersCount,
    hasUsableMemory,
    fastModeActive,
    fastModeOverride,
    progressPct,
    targetChapters: SERIES_FAST_MODE_CHAPTERS,
    compactProfile,
    bible
  };
}

export async function getSeriesMemory(seriesTitle) {
  const lib = await getSeriesLibrary();
  const series = lib[seriesTitle] || null;
  const bibleState = computeSeriesBibleState(series);
  return {
    glossary: selectTopGlossary(series?.glossary || [], GLOSSARY_MAX_STORED),
    lastContext: String(series?.lastContext || ""),
    comicType: series?.comicType || "",
    ...bibleState
  };
}

export function updateSeriesMeta(seriesTitle, patch = {}) {
  return withStorageLock(async () => {
    const { seriesLibrary = {} } = await chrome.storage.local.get("seriesLibrary");
    const existing = seriesLibrary[seriesTitle];
    if (!existing) return seriesLibrary;

    const validTypes = new Set(["manga", "4koma", "manhwa", "manhua", "comic"]);
    if (patch.comicType && validTypes.has(String(patch.comicType).toLowerCase())) {
      existing.comicType = String(patch.comicType).toLowerCase();
    }
    if (Array.isArray(patch.genres)) {
      existing.genres = patch.genres.map((g) => String(g || "").trim()).filter(Boolean).slice(0, 5);
    }

    const nextBible = normalizeSeriesBible(existing.bible);
    if (patch.protagonist !== undefined) {
      nextBible.protagonist = String(patch.protagonist || "").trim().slice(0, 180);
    }
    if (patch.setting !== undefined) {
      nextBible.setting = String(patch.setting || "").trim().slice(0, 220);
    }
    if (patch.worldSummary !== undefined) {
      nextBible.worldSummary = String(patch.worldSummary || "").trim().slice(0, WORLD_SUMMARY_MAX);
    }
    if (patch.pronounRules !== undefined) {
      nextBible.pronounRules = normalizeStringList(patch.pronounRules, PRONOUN_RULES_MAX, 80);
    }
    if (patch.styleExamples !== undefined) {
      nextBible.styleExamples = normalizeStringList(patch.styleExamples, STYLE_EXAMPLES_MAX, 110);
    }
    if (patch.fastModeOverride !== undefined) {
      nextBible.fastModeOverride =
        patch.fastModeOverride === true
          ? true
          : patch.fastModeOverride === false
            ? false
            : null;
    }
    existing.bible = nextBible;
    existing.updatedAt = new Date().toLocaleString("vi-VN");
    seriesLibrary[seriesTitle] = existing;
    await chrome.storage.local.set({ seriesLibrary });
    return seriesLibrary;
  });
}

export function upsertSeriesProgress({
  seriesTitle,
  chapterTitle,
  pageUrl,
  coverUrl,
  comicType = "",
  pagesTranslatedDelta = 0,
  glossaryUpdates = [],
  contextSummary = "",
  recentLines = [],
  incrementConsolidation = null
}) {
  return withStorageLock(async () => {
    const { seriesLibrary = {}, history = [] } = await chrome.storage.local.get([
      "seriesLibrary",
      "history"
    ]);
    const nowTs = Date.now();
    const now = new Date(nowTs).toLocaleString("vi-VN");
    const existing = seriesLibrary[seriesTitle] || {
      title: seriesTitle,
      comicType: comicType || "manga",
      coverUrl: coverUrl || "",
      chapters: {},
      glossary: [],
      lastContext: "",
      bible: normalizeSeriesBible(null),
      updatedAt: now
    };

    if (!existing.comicType && comicType) {
      existing.comicType = comicType;
    }
    existing.bible = normalizeSeriesBible(existing.bible);
    if (!existing.coverUrl && coverUrl) {
      existing.coverUrl = coverUrl;
    }
    if (contextSummary) {
      const cleanCtx = String(contextSummary).trim();
      existing.lastContext = cleanCtx;
      const snippet = cleanCtx.slice(0, 110);
      if (snippet.length >= 4) {
        const lowerSnip = snippet.toLowerCase();
        const exists = existing.bible.worldNotes.some((n) => {
          const ln = String(n || "").toLowerCase();
          return ln.includes(lowerSnip) || lowerSnip.includes(ln);
        });
        if (!exists) {
          existing.bible.worldNotes.push(snippet);
          if (existing.bible.worldNotes.length > 12) {
            existing.bible.worldNotes = existing.bible.worldNotes.slice(-12);
          }
        }
      }
    }
    if (Array.isArray(glossaryUpdates) && glossaryUpdates.length > 0) {
      existing.glossary = mergeGlossaryEntries(existing.glossary, glossaryUpdates, { nowTs });
    }
    if (Array.isArray(recentLines) && recentLines.length > 0) {
      const combined = [...existing.bible.recentLines];
      const seen = new Set(combined.map((l) => l.toLowerCase()));
      for (const rawLine of recentLines) {
        const clean = String(rawLine || "").trim().slice(0, 120);
        if (clean.length < 6) continue;
        const lk = clean.toLowerCase();
        if (seen.has(lk)) continue;
        seen.add(lk);
        combined.push(clean);
      }
      existing.bible.recentLines = combined.slice(-RECENT_LINES_MAX);
    }
    const shouldInc =
      typeof incrementConsolidation === "boolean"
        ? incrementConsolidation
        : pagesTranslatedDelta > 0;
    if (shouldInc) {
      existing.bible.pagesSinceConsolidation =
        Number(existing.bible.pagesSinceConsolidation || 0) + Math.max(1, pagesTranslatedDelta || 0);
    }

    const normPageUrl = normalizeChapterUrl(pageUrl);
    const cleanChapTitle = cleanChapterTitle(chapterTitle || seriesTitle) || chapterTitle || seriesTitle || "Chapter";
    const chapKey = normPageUrl || cleanChapTitle || "default";
    const chap = existing.chapters[chapKey] || {
      title: cleanChapTitle,
      url: normPageUrl || pageUrl || "",
      translatedPages: 0,
      updatedAt: now
    };
    chap.title = cleanChapTitle;
    chap.url = normPageUrl || pageUrl || chap.url || "";
    chap.translatedPages += pagesTranslatedDelta;
    chap.updatedAt = now;
    existing.chapters[chapKey] = chap;
    existing.updatedAt = now;
    seriesLibrary[seriesTitle] = existing;

    // Update history (deduplicate by normalized chapter URL)
    const filteredHistory = history.filter((h) => normalizeChapterUrl(h.url) !== normPageUrl);
    filteredHistory.unshift({
      seriesTitle,
      chapterTitle: cleanChapTitle,
      url: normPageUrl || pageUrl || "",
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
  });
}

function boxIoU(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 4 || b.length !== 4) return 0;
  const iy1 = Math.max(Number(a[0]) || 0, Number(b[0]) || 0);
  const ix1 = Math.max(Number(a[1]) || 0, Number(b[1]) || 0);
  const iy2 = Math.min(Number(a[2]) || 0, Number(b[2]) || 0);
  const ix2 = Math.min(Number(a[3]) || 0, Number(b[3]) || 0);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  if (inter <= 0) return 0;
  const areaA = Math.max(0, (Number(a[2]) || 0) - (Number(a[0]) || 0)) * Math.max(0, (Number(a[3]) || 0) - (Number(a[1]) || 0));
  const areaB = Math.max(0, (Number(b[2]) || 0) - (Number(b[0]) || 0)) * Math.max(0, (Number(b[3]) || 0) - (Number(b[1]) || 0));
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function normalizeForCorrectionDiff(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[\s.,!?;:'"“”‘’…\-–—()\[\]]+/g, "");
}

export function recordManualCorrections(seriesTitle, oldBubbles, newBubbles) {
  if (!seriesTitle || !Array.isArray(oldBubbles) || !Array.isArray(newBubbles) || !oldBubbles.length || !newBubbles.length) {
    return Promise.resolve(0);
  }
  return withStorageLock(async () => {
    const { seriesLibrary = {} } = await chrome.storage.local.get("seriesLibrary");
    const existing = seriesLibrary[seriesTitle];
    if (!existing) return 0;
    const bible = normalizeSeriesBible(existing.bible);

    const oldById = new Map();
    for (const ob of oldBubbles) {
      if (ob && ob.id !== undefined && ob.id !== null && String(ob.id) !== "") {
        oldById.set(String(ob.id), ob);
      }
    }

    const seen = new Set(bible.corrections.map((c) => `${c.before.toLowerCase()}|||${c.after.toLowerCase()}`));
    const nowTs = Date.now();
    let added = 0;

    for (const nb of newBubbles) {
      if (!nb) continue;
      const newText = String(nb.text_vi || "").trim();
      if (!newText) continue;

      let match = nb.id !== undefined && nb.id !== null ? oldById.get(String(nb.id)) : null;
      if (!match && Array.isArray(nb.box_2d)) {
        let bestIou = 0;
        for (const ob of oldBubbles) {
          const iou = boxIoU(nb.box_2d, ob?.box_2d);
          if (iou > bestIou) {
            bestIou = iou;
            match = ob;
          }
        }
        if (bestIou < 0.45) match = null;
      }
      if (!match) continue;

      const oldText = String(match.text_vi || "").trim();
      if (!oldText) continue;
      if (normalizeForCorrectionDiff(oldText) === normalizeForCorrectionDiff(newText)) continue;

      const before = oldText.slice(0, 140);
      const after = newText.slice(0, 140);
      const pairKey = `${before.toLowerCase()}|||${after.toLowerCase()}`;
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      bible.corrections.push({ before, after, at: nowTs });
      added++;
    }

    if (added > 0) {
      bible.corrections = bible.corrections.slice(-CORRECTIONS_MAX);
      existing.bible = bible;
      existing.updatedAt = new Date(nowTs).toLocaleString("vi-VN");
      seriesLibrary[seriesTitle] = existing;
      await chrome.storage.local.set({ seriesLibrary });
    }
    return added;
  });
}

export function applySeriesConsolidation(seriesTitle, consolidated = {}) {
  if (!seriesTitle || !consolidated || typeof consolidated !== "object") {
    return Promise.resolve(null);
  }
  return withStorageLock(async () => {
    const { seriesLibrary = {} } = await chrome.storage.local.get("seriesLibrary");
    const existing = seriesLibrary[seriesTitle];
    if (!existing) return null;

    const nowTs = Date.now();
    const bible = normalizeSeriesBible(existing.bible);
    const nextSummary = String(consolidated.worldSummary || "").trim().slice(0, WORLD_SUMMARY_MAX);
    if (nextSummary) bible.worldSummary = nextSummary;

    if (Array.isArray(consolidated.pronounRules) && consolidated.pronounRules.length > 0) {
      bible.pronounRules = normalizeStringList(
        [...consolidated.pronounRules, ...bible.pronounRules],
        PRONOUN_RULES_MAX,
        80
      );
    }
    if (Array.isArray(consolidated.styleExamples) && consolidated.styleExamples.length > 0) {
      bible.styleExamples = normalizeStringList(
        [...consolidated.styleExamples, ...bible.styleExamples],
        STYLE_EXAMPLES_MAX,
        110
      );
    }
    bible.pagesSinceConsolidation = 0;
    existing.bible = bible;

    if (Array.isArray(consolidated.cleanGlossary) && consolidated.cleanGlossary.length > 0) {
      const normalizedClean = consolidated.cleanGlossary
        .map((entry) => {
          if (Array.isArray(entry) && entry.length >= 2) {
            return {
              source: String(entry[0] || "").trim(),
              target: String(entry[1] || "").trim(),
              note: String(entry[2] || "").trim(),
              kind: String(entry[3] || "").trim()
            };
          }
          if (entry && typeof entry === "object" && entry.source && entry.target) {
            return {
              source: String(entry.source || "").trim(),
              target: String(entry.target || "").trim(),
              note: String(entry.note || "").trim(),
              kind: String(entry.kind || "").trim()
            };
          }
          return null;
        })
        .filter((g) => g && g.source && g.target);
      existing.glossary = mergeGlossaryEntries(existing.glossary, normalizedClean, {
        nowTs,
        isConsolidation: true
      });
    }

    existing.updatedAt = new Date(nowTs).toLocaleString("vi-VN");
    seriesLibrary[seriesTitle] = existing;
    await chrome.storage.local.set({ seriesLibrary });
    return existing;
  });
}

export function deleteSeries(seriesTitle) {
  return withStorageLock(async () => {
    const { seriesLibrary = {}, history = [] } = await chrome.storage.local.get([
      "seriesLibrary",
      "history"
    ]);
    delete seriesLibrary[seriesTitle];
    const nextHistory = history.filter((h) => h.seriesTitle !== seriesTitle);
    await chrome.storage.local.set({ seriesLibrary, history: nextHistory });
  });
}

export function clearAllSeries() {
  return withStorageLock(async () => {
    await chrome.storage.local.set({ seriesLibrary: {}, history: [] });
  });
}

export async function getCachedPage(imageUrl) {
  const { pageCache = {} } = await chrome.storage.local.get("pageCache");
  return pageCache[imageUrl] || null;
}

export async function getChapterCache(pageUrl) {
  if (!pageUrl) return null;
  const normUrl = normalizeChapterUrl(pageUrl);
  const { chapterCache = {} } = await chrome.storage.local.get("chapterCache");
  return chapterCache[normUrl] || chapterCache[pageUrl] || null;
}

export function setChapterCache(pageUrl, entry) {
  if (!pageUrl) return Promise.resolve();
  const normUrl = normalizeChapterUrl(pageUrl);
  return withStorageLock(async () => {
    const { chapterCache = {} } = await chrome.storage.local.get("chapterCache");
    chapterCache[normUrl] = {
      ...entry,
      title: cleanChapterTitle(entry?.title || "") || entry?.title || "",
      cachedAt: Date.now()
    };
    if (normUrl !== pageUrl && chapterCache[pageUrl]) {
      delete chapterCache[pageUrl];
    }
    // Keep up to 160 recent chapters cached
    const entries = Object.entries(chapterCache);
    if (entries.length > 160) {
      entries.sort((a, b) => (a[1].cachedAt || 0) - (b[1].cachedAt || 0));
      const trimmed = Object.fromEntries(entries.slice(entries.length - 160));
      await chrome.storage.local.set({ chapterCache: trimmed });
    } else {
      await chrome.storage.local.set({ chapterCache });
    }
  });
}

export function setCachedPage(imageUrl, data) {
  if (!imageUrl) return Promise.resolve();
  return withStorageLock(async () => {
    const { pageCache = {} } = await chrome.storage.local.get("pageCache");
    pageCache[imageUrl] = { ...data, cachedAt: Date.now() };
    // Keep cache bounded to 1200 recent pages (supports >40 chapters/day with unlimitedStorage)
    const entries = Object.entries(pageCache);
    if (entries.length > 1200) {
      entries.sort((a, b) => (a[1].cachedAt || 0) - (b[1].cachedAt || 0));
      const trimmed = Object.fromEntries(entries.slice(entries.length - 1200));
      await chrome.storage.local.set({ pageCache: trimmed });
    } else {
      await chrome.storage.local.set({ pageCache });
    }
  });
}

const PAGE_HASH_CACHE_MAX = 3000;
const HEX16_RE = /^[0-9a-f]{16}$/i;

function popcount32(x) {
  let v = x >>> 0;
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function hammingHex64(h1, h2) {
  const a = String(h1 || "").toLowerCase();
  const b = String(h2 || "").toLowerCase();
  if (!HEX16_RE.test(a) || !HEX16_RE.test(b)) return 64;
  const hi = (parseInt(a.slice(0, 8), 16) >>> 0) ^ (parseInt(b.slice(0, 8), 16) >>> 0);
  const lo = (parseInt(a.slice(8, 16), 16) >>> 0) ^ (parseInt(b.slice(8, 16), 16) >>> 0);
  return popcount32(hi) + popcount32(lo);
}

export async function getCachedPagesByHashes(queries = [], maxDistance = 3) {
  const hits = {};
  if (!Array.isArray(queries) || !queries.length) return hits;
  const { pageHashCache = {} } = await chrome.storage.local.get("pageHashCache");
  const entries = Object.entries(pageHashCache);
  const maxDist = Math.max(0, Number(maxDistance) || 0);

  for (const q of queries) {
    const key = q?.key;
    const hash = String(q?.hash || "").toLowerCase();
    const aspect = Number(q?.aspect || 0);
    if (key === undefined || !HEX16_RE.test(hash)) continue;

    const exact = pageHashCache[hash];
    if (
      exact &&
      Array.isArray(exact.bubbles) &&
      (!aspect || !exact.aspect || Math.abs(Number(exact.aspect) - aspect) <= 12)
    ) {
      hits[key] = { ...exact, matchedHash: hash, distance: 0 };
      continue;
    }

    if (maxDist <= 0 || !entries.length) continue;
    let bestKey = "";
    let bestEntry = null;
    let bestDist = maxDist + 1;
    let bestCachedAt = -1;

    for (const [k, entry] of entries) {
      if (!entry || !Array.isArray(entry.bubbles)) continue;
      if (aspect && entry.aspect && Math.abs(Number(entry.aspect) - aspect) > 8) continue;
      const d = hammingHex64(hash, k);
      if (d <= maxDist) {
        const ts = Number(entry.cachedAt || 0);
        if (d < bestDist || (d === bestDist && ts > bestCachedAt)) {
          bestDist = d;
          bestKey = k;
          bestEntry = entry;
          bestCachedAt = ts;
        }
      }
    }

    if (bestEntry) {
      hits[key] = { ...bestEntry, matchedHash: bestKey, distance: bestDist };
    }
  }
  return hits;
}

export function setCachedPageHash(hash, data) {
  const cleanHash = String(hash || "").toLowerCase();
  if (!HEX16_RE.test(cleanHash)) return Promise.resolve();
  return withStorageLock(async () => {
    const { pageHashCache = {} } = await chrome.storage.local.get("pageHashCache");
    pageHashCache[cleanHash] = {
      bubbles: Array.isArray(data?.bubbles) ? data.bubbles : [],
      context_summary: String(data?.context_summary || ""),
      aspect: Number(data?.aspect || 0),
      pageUrl: String(data?.pageUrl || ""),
      cachedAt: Date.now()
    };
    const entries = Object.entries(pageHashCache);
    if (entries.length > PAGE_HASH_CACHE_MAX) {
      entries.sort((a, b) => (a[1]?.cachedAt || 0) - (b[1]?.cachedAt || 0));
      const trimmed = Object.fromEntries(entries.slice(entries.length - PAGE_HASH_CACHE_MAX));
      await chrome.storage.local.set({ pageHashCache: trimmed });
    } else {
      await chrome.storage.local.set({ pageHashCache });
    }
  });
}

export async function getMemoryStats() {
  const {
    pageHashCache = {},
    pageCache = {},
    chapterCache = {},
    seriesLibrary = {}
  } = await chrome.storage.local.get(["pageHashCache", "pageCache", "chapterCache", "seriesLibrary"]);
  const seriesVals = Object.values(seriesLibrary || {});
  const glossaryTerms = seriesVals.reduce(
    (sum, s) => sum + (Array.isArray(s?.glossary) ? s.glossary.length : 0),
    0
  );
  return {
    hashPages: Object.keys(pageHashCache || {}).length,
    urlPages: Object.keys(pageCache || {}).length,
    chapters: Object.keys(chapterCache || {}).length,
    seriesCount: seriesVals.length,
    glossaryTerms,
    maxHashPages: PAGE_HASH_CACHE_MAX
  };
}

export async function exportTranslationMemory() {
  const { pageHashCache = {}, seriesLibrary = {} } = await chrome.storage.local.get([
    "pageHashCache",
    "seriesLibrary"
  ]);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    pageHashCache,
    seriesLibrary
  };
}

export function importTranslationMemory(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("File JSON bộ nhớ dịch không hợp lệ.");
  }
  return withStorageLock(async () => {
    const { pageHashCache = {}, seriesLibrary = {} } = await chrome.storage.local.get([
      "pageHashCache",
      "seriesLibrary"
    ]);
    let importedHashPages = 0;
    const incomingHashes =
      payload.pageHashCache && typeof payload.pageHashCache === "object"
        ? payload.pageHashCache
        : {};
    for (const [rawKey, val] of Object.entries(incomingHashes)) {
      const k = String(rawKey || "").toLowerCase();
      if (!HEX16_RE.test(k) || !val || !Array.isArray(val.bubbles)) continue;
      const incomingTs = Number(val.cachedAt || 0);
      const localTs = Number(pageHashCache[k]?.cachedAt || 0);
      if (!pageHashCache[k] || incomingTs >= localTs) {
        pageHashCache[k] = {
          bubbles: val.bubbles,
          context_summary: String(val.context_summary || ""),
          aspect: Number(val.aspect || 0),
          pageUrl: String(val.pageUrl || ""),
          cachedAt: incomingTs || Date.now()
        };
        importedHashPages++;
      }
    }
    const hashEntries = Object.entries(pageHashCache);
    let nextHashCache = pageHashCache;
    if (hashEntries.length > PAGE_HASH_CACHE_MAX) {
      hashEntries.sort((a, b) => (a[1]?.cachedAt || 0) - (b[1]?.cachedAt || 0));
      nextHashCache = Object.fromEntries(hashEntries.slice(hashEntries.length - PAGE_HASH_CACHE_MAX));
    }

    let importedSeries = 0;
    let importedGlossaryTerms = 0;
    const incomingSeries =
      payload.seriesLibrary && typeof payload.seriesLibrary === "object"
        ? payload.seriesLibrary
        : {};
    for (const [title, s] of Object.entries(incomingSeries)) {
      if (!title || !s || typeof s !== "object") continue;
      const local = seriesLibrary[title] || {
        title: String(s.title || title),
        comicType: String(s.comicType || "manga"),
        coverUrl: String(s.coverUrl || ""),
        chapters: {},
        glossary: [],
        lastContext: "",
        bible: {
          protagonist: "",
          setting: "",
          worldNotes: [],
          fastModeOverride: null
        },
        updatedAt: String(s.updatedAt || new Date().toLocaleString("vi-VN"))
      };
      if (!local.comicType && s.comicType) local.comicType = String(s.comicType);
      if (!local.coverUrl && s.coverUrl) local.coverUrl = String(s.coverUrl);
      if (!local.lastContext && s.lastContext) local.lastContext = String(s.lastContext);

      local.bible = normalizeSeriesBible(local.bible);
      if (s.bible && typeof s.bible === "object") {
        if (!local.bible.protagonist && s.bible.protagonist) {
          local.bible.protagonist = String(s.bible.protagonist).trim().slice(0, 180);
        }
        if (!local.bible.setting && s.bible.setting) {
          local.bible.setting = String(s.bible.setting).trim().slice(0, 220);
        }
        if (!local.bible.worldSummary && s.bible.worldSummary) {
          local.bible.worldSummary = String(s.bible.worldSummary).trim().slice(0, WORLD_SUMMARY_MAX);
        }
        if (local.bible.fastModeOverride == null && typeof s.bible.fastModeOverride === "boolean") {
          local.bible.fastModeOverride = s.bible.fastModeOverride;
        }
        if (Array.isArray(s.bible.worldNotes)) {
          local.bible.worldNotes = normalizeStringList(
            [...local.bible.worldNotes, ...s.bible.worldNotes],
            12,
            110
          );
        }
        if (Array.isArray(s.bible.pronounRules)) {
          local.bible.pronounRules = normalizeStringList(
            [...local.bible.pronounRules, ...s.bible.pronounRules],
            PRONOUN_RULES_MAX,
            80
          );
        }
        if (Array.isArray(s.bible.styleExamples)) {
          local.bible.styleExamples = normalizeStringList(
            [...local.bible.styleExamples, ...s.bible.styleExamples],
            STYLE_EXAMPLES_MAX,
            110
          );
        }
        if (Array.isArray(s.bible.corrections)) {
          local.bible.corrections = normalizeCorrectionsList(
            [...local.bible.corrections, ...s.bible.corrections],
            CORRECTIONS_MAX
          );
        }
        if (Array.isArray(s.bible.recentLines)) {
          local.bible.recentLines = normalizeStringList(
            [...local.bible.recentLines, ...s.bible.recentLines],
            RECENT_LINES_MAX,
            120
          );
        }
      }

      const gMap = new Map(
        (Array.isArray(local.glossary) ? local.glossary : [])
          .filter((g) => g && g.source && g.target)
          .map((g) => {
            const norm = normalizeGlossaryItem(g);
            return [norm.source.toLowerCase(), norm];
          })
      );
      if (Array.isArray(s.glossary)) {
        for (const item of s.glossary) {
          if (!item || !item.source || !item.target) continue;
          const incoming = normalizeGlossaryItem(item);
          const lk = incoming.source.toLowerCase();
          const prev = gMap.get(lk);
          if (!prev) {
            importedGlossaryTerms++;
            gMap.set(lk, incoming);
          } else if (prev.pinned) {
            // Strictly protect local pinned entry: merge hits/lastSeenAt only
            gMap.set(lk, {
              ...prev,
              kind: prev.kind || incoming.kind,
              hits: Math.max(prev.hits, incoming.hits),
              lastSeenAt: Math.max(prev.lastSeenAt, incoming.lastSeenAt)
            });
          } else if (incoming.pinned || incoming.lastSeenAt >= prev.lastSeenAt) {
            gMap.set(lk, {
              ...incoming,
              hits: Math.max(prev.hits, incoming.hits),
              lastSeenAt: Math.max(prev.lastSeenAt, incoming.lastSeenAt)
            });
          } else {
            gMap.set(lk, {
              ...prev,
              hits: Math.max(prev.hits, incoming.hits)
            });
          }
        }
      }
      local.glossary = selectTopGlossary(Array.from(gMap.values()), GLOSSARY_MAX_STORED);

      if (s.chapters && typeof s.chapters === "object") {
        local.chapters = { ...(s.chapters || {}), ...(local.chapters || {}) };
      }
      seriesLibrary[title] = local;
      importedSeries++;
    }

    await chrome.storage.local.set({ pageHashCache: nextHashCache, seriesLibrary });
    const stats = await getMemoryStats();
    return {
      importedHashPages,
      importedSeries,
      importedGlossaryTerms,
      stats,
      seriesLibrary
    };
  });
}

export function clearTranslationCache() {
  return withStorageLock(async () => {
    await chrome.storage.local.set({ pageCache: {}, chapterCache: {}, pageHashCache: {} });
  });
}

export function deleteHistoryItem(pageUrl, deleteChapterCache = false) {
  return withStorageLock(async () => {
    const {
      history = [],
      pageCache = {},
      chapterCache = {},
      pageHashCache = {},
      seriesLibrary = {}
    } = await chrome.storage.local.get([
      "history",
      "pageCache",
      "chapterCache",
      "pageHashCache",
      "seriesLibrary"
    ]);

    const normUrl = normalizeChapterUrl(pageUrl);
    const matchUrl = (u) => {
      if (!u) return false;
      return u === pageUrl || (normUrl && normalizeChapterUrl(u) === normUrl);
    };
    const nextHistory = history.filter((h) => !matchUrl(h.url));

    let removedCacheCount = 0;
    if (deleteChapterCache && pageUrl) {
      for (const k of Object.keys(chapterCache)) {
        if (matchUrl(k)) {
          delete chapterCache[k];
          removedCacheCount++;
        }
      }
      for (const [imgUrl, entry] of Object.entries(pageCache)) {
        if (entry && matchUrl(entry.pageUrl)) {
          delete pageCache[imgUrl];
          removedCacheCount++;
        }
      }
      for (const [h, entry] of Object.entries(pageHashCache)) {
        if (entry && matchUrl(entry.pageUrl)) {
          delete pageHashCache[h];
          removedCacheCount++;
        }
      }
      // Also reset chapter translatedPages count if present
      for (const s of Object.values(seriesLibrary)) {
        if (s?.chapters) {
          for (const [k, c] of Object.entries(s.chapters)) {
            if (matchUrl(k) || matchUrl(c?.url)) {
              c.translatedPages = 0;
            }
          }
        }
      }
    }

    await chrome.storage.local.set({
      history: nextHistory,
      pageCache,
      chapterCache,
      pageHashCache,
      seriesLibrary
    });
    return { history: nextHistory, seriesLibrary, removedCacheCount };
  });
}

export function deleteChapterTranslationCache(pageUrl) {
  return withStorageLock(async () => {
    const {
      pageCache = {},
      chapterCache = {},
      pageHashCache = {},
      seriesLibrary = {}
    } = await chrome.storage.local.get([
      "pageCache",
      "chapterCache",
      "pageHashCache",
      "seriesLibrary"
    ]);
    let removedCacheCount = 0;
    if (pageUrl) {
      const normUrl = normalizeChapterUrl(pageUrl);
      const matchUrl = (u) => {
        if (!u) return false;
        return u === pageUrl || (normUrl && normalizeChapterUrl(u) === normUrl);
      };
      for (const k of Object.keys(chapterCache)) {
        if (matchUrl(k)) {
          delete chapterCache[k];
          removedCacheCount++;
        }
      }
      for (const [imgUrl, entry] of Object.entries(pageCache)) {
        if (entry && matchUrl(entry.pageUrl)) {
          delete pageCache[imgUrl];
          removedCacheCount++;
        }
      }
      for (const [h, entry] of Object.entries(pageHashCache)) {
        if (entry && matchUrl(entry.pageUrl)) {
          delete pageHashCache[h];
          removedCacheCount++;
        }
      }
      for (const s of Object.values(seriesLibrary)) {
        if (s?.chapters) {
          for (const [k, c] of Object.entries(s.chapters)) {
            if (matchUrl(k) || matchUrl(c?.url)) {
              c.translatedPages = 0;
            }
          }
        }
      }
    }
    await chrome.storage.local.set({ pageCache, chapterCache, pageHashCache, seriesLibrary });
    return { removedCacheCount, seriesLibrary };
  });
}

export function clearAllHistory(deleteAllCache = false) {
  return withStorageLock(async () => {
    const payload = { history: [] };
    if (deleteAllCache) {
      payload.pageCache = {};
      payload.chapterCache = {};
      payload.pageHashCache = {};
    }
    await chrome.storage.local.set(payload);
    return { cleared: true };
  });
}

export async function getHistory() {
  await ensureChapterDedupeMigration();
  const { history = [] } = await chrome.storage.local.get("history");
  return history;
}

export function addErrorLog({
  seriesTitle,
  chapterTitle,
  pageIndex,
  pageUrl,
  reason,
  model = "",
  attemptDurationMs = 0,
  triedModels = [],
  finishReason = "",
  blockReason = "",
  rawPreview = "",
  partsCount = 0,
  thoughtParts = 0,
  parseFailed = false,
  parsedCount = null,
  filteredCount = null,
  failureNotes = []
}) {
  return withStorageLock(async () => {
    const { errorLogs = [] } = await chrome.storage.local.get("errorLogs");
    const entry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: new Date().toLocaleString("vi-VN"),
      seriesTitle: String(seriesTitle || "Không rõ"),
      chapterTitle: String(chapterTitle || ""),
      pageIndex: pageIndex || 0,
      pageUrl: String(pageUrl || ""),
      reason: String(reason || "Lỗi không xác định").slice(0, 320),
      model: String(model || ""),
      attemptDurationMs: Math.max(0, Math.round(Number(attemptDurationMs) || 0)),
      triedModels: Array.isArray(triedModels) ? triedModels.slice(0, 8) : [],
      finishReason: String(finishReason || ""),
      blockReason: String(blockReason || ""),
      rawPreview: String(rawPreview || "").slice(0, 200),
      partsCount: Number(partsCount) || 0,
      thoughtParts: Number(thoughtParts) || 0,
      parseFailed: Boolean(parseFailed),
      parsedCount: typeof parsedCount === "number" ? parsedCount : null,
      filteredCount: typeof filteredCount === "number" ? filteredCount : null,
      failureNotes: Array.isArray(failureNotes) ? failureNotes.slice(0, 10) : []
    };
    errorLogs.unshift(entry);
    const trimmed = errorLogs.slice(0, 80);
    await chrome.storage.local.set({ errorLogs: trimmed });
    return trimmed;
  });
}

export async function getErrorLogs() {
  const { errorLogs = [] } = await chrome.storage.local.get("errorLogs");
  return errorLogs;
}

export function clearErrorLogs() {
  return withStorageLock(async () => {
    await chrome.storage.local.set({ errorLogs: [] });
    return [];
  });
}
