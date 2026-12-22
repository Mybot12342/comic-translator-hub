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

export async function getSeriesLibrary() {
  const { seriesLibrary = {} } = await chrome.storage.local.get("seriesLibrary");
  return seriesLibrary;
}

export async function getSeriesGlossary(seriesTitle) {
  const lib = await getSeriesLibrary();
  return lib[seriesTitle]?.glossary || [];
}

export function upsertSeriesProgress({
  seriesTitle,
  chapterTitle,
  pageUrl,
  coverUrl,
  pagesTranslatedDelta = 0,
  glossaryUpdates = [],
  contextSummary = ""
}) {
  return withStorageLock(async () => {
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
  const { chapterCache = {} } = await chrome.storage.local.get("chapterCache");
  return chapterCache[pageUrl] || null;
}

export function setChapterCache(pageUrl, entry) {
  if (!pageUrl) return Promise.resolve();
  return withStorageLock(async () => {
    const { chapterCache = {} } = await chrome.storage.local.get("chapterCache");
    chapterCache[pageUrl] = {
      ...entry,
      cachedAt: Date.now()
    };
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

export function clearTranslationCache() {
  return withStorageLock(async () => {
    await chrome.storage.local.set({ pageCache: {}, chapterCache: {} });
  });
}

export function deleteHistoryItem(pageUrl, deleteChapterCache = false) {
  return withStorageLock(async () => {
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
  });
}

export function deleteChapterTranslationCache(pageUrl) {
  return withStorageLock(async () => {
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
  });
}

export function clearAllHistory(deleteAllCache = false) {
  return withStorageLock(async () => {
    const payload = { history: [] };
    if (deleteAllCache) {
      payload.pageCache = {};
      payload.chapterCache = {};
    }
    await chrome.storage.local.set(payload);
    return { cleared: true };
  });
}

export async function getHistory() {
  const { history = [] } = await chrome.storage.local.get("history");
  return history;
}

export function addErrorLog({ seriesTitle, chapterTitle, pageIndex, pageUrl, reason, model = "" }) {
  return withStorageLock(async () => {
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
