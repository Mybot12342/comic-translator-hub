export class QuotaExceededError extends Error {
  constructor(message) {
    super(message);
    this.name = "QuotaExceededError";
  }
}

export class TranslationError extends Error {
  constructor(message) {
    super(message);
    this.name = "TranslationError";
  }
}

function extractBalancedJson(text) {
  const start = text.indexOf("{");
  if (start === -1) return "";
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return text.slice(start);
}

function repairLooseJson(str) {
  return str
    // Remove trailing commas before } or ]
    .replace(/,\s*([}\]])/g, "$1")
    // Normalize smart quotes inside JSON values to single quotes when unescaped
    .replace(/[\u201C\u201D]/g, "'");
}

function extractBubblesFallback(rawText) {
  // Last-resort recovery for both compact ("r"/"t") and full ("box_2d"/"text_vi") keys
  const bubbles = [];
  const fullRe = /\{[^{}]*"box_2d"\s*:\s*\[([^\]]+)\][^{}]*"text_vi"\s*:\s*"([^"]*)"[^{}]*\}/g;
  let m;
  while ((m = fullRe.exec(rawText)) !== null) {
    const coords = m[1].split(",").map((n) => Number(n.trim()));
    if (coords.length === 4 && coords.every((n) => Number.isFinite(n))) {
      const styleMatch = m[0].match(/"style"\s*:\s*"([^"]+)"/);
      const bgMatch = m[0].match(/"bg_type"\s*:\s*"([^"]+)"/);
      bubbles.push({
        id: `rec_${bubbles.length + 1}`,
        box_2d: coords,
        style: styleMatch ? styleMatch[1] : "dialogue",
        bg_type: bgMatch ? bgMatch[1] : "solid_bubble",
        text_vi: m[2]
      });
    }
  }
  const shortRe = /\{[^{}]*"r"\s*:\s*\[([^\]]+)\][^{}]*"t"\s*:\s*"([^"]*)"[^{}]*\}/g;
  while ((m = shortRe.exec(rawText)) !== null) {
    const coords = m[1].split(",").map((n) => Number(n.trim()));
    if (coords.length === 4 && coords.every((n) => Number.isFinite(n))) {
      const sMatch = m[0].match(/"s"\s*:\s*"([^"]+)"/);
      const gMatch = m[0].match(/"g"\s*:\s*"([^"]+)"/);
      bubbles.push({
        id: `rec_${bubbles.length + 1}`,
        r: coords,
        s: sMatch ? sMatch[1] : "d",
        g: gMatch ? gMatch[1] : "s",
        t: m[2]
      });
    }
  }
  return bubbles;
}

function extractJson(rawText) {
  let text = String(rawText || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  }

  // 1. Direct parse
  try {
    return JSON.parse(text);
  } catch {
    // continue
  }

  // 2. Balanced first JSON object (fixes "Unexpected non-whitespace character after JSON")
  const balanced = extractBalancedJson(text);
  if (balanced) {
    try {
      return JSON.parse(balanced);
    } catch {
      // continue
    }
    try {
      return JSON.parse(repairLooseJson(balanced));
    } catch {
      // continue
    }
  }

  // 3. Regex salvage individual bubbles (fixes unescaped quote or truncated closing braces)
  const salvaged = extractBubblesFallback(text);
  if (salvaged.length > 0) {
    return { bubbles: salvaged, context_summary: "", glossary_updates: [] };
  }

  // 4. Single-bubble partial JSON recovery
  const singleMatch = text.match(/"(?:text_vi|t)"\s*:\s*"([^"]+)"/);
  if (singleMatch && singleMatch[1].trim()) {
    return { text_vi: singleMatch[1].trim(), style: "dialogue", bg_type: "solid_bubble" };
  }

  const err = new TranslationError("Không đọc được JSON hợp lệ từ phản hồi AI.");
  err.isEmptyOrBadJson = true;
  throw err;
}

const COMIC_PRONOUN_ANCHORS = {
  manga: "Nhật: cậu/tớ, anh/em, tôi/cậu, senpai/đàn anh, giữ tên Nhật",
  manhwa: "Hàn: anh/em, cậu/tôi, tiền bối, hệ thống, giữ tên Hàn",
  manhua: "Trung: ta/ngươi, huynh/đệ, sư huynh, bản tọa, giữ từ tu luyện",
  comic: "Âu Mỹ: tự nhiên, ngắn gọn, hiện đại"
};

function buildAutoScanPrompt({ comicType, genre, readingOrder, sourceLang, glossary, prevContext, pageIndex, totalPages }) {
  const glossaryLines = (glossary || [])
    .filter((g) => g.source && g.target)
    .slice(-8)
    .map((g) => `${g.source}=${g.target}`)
    .join(",");

  const typeKey = comicType || "manga";
  const pronounHint = COMIC_PRONOUN_ANCHORS[typeKey] || COMIC_PRONOUN_ANCHORS.manga;
  const shortCtx = String(prevContext || "").slice(0, 75);
  const orderLabel = readingOrder === "RTL" ? "R→L" : "L→R";

  // Compact high-accuracy prompt: locks pronouns/meaning while cutting input & summary output tokens
  return `Dịch thoại ${typeKey} (${genre}, ${sourceLang}, đọc ${orderLabel}, p${pageIndex}/${totalPages}) sang TIẾNG VIỆT sát nghĩa, tự nhiên (${pronounHint}; cấm giữ chữ gốc).
Bối cảnh:${shortCtx || "đầu"}. Tên:${glossaryLines || "nhất quán"}.
Dịch thoại, suy nghĩ, chiêu thức, dẫn truyện. Bỏ SFX (boom,clank,ドン,んっ,두근...), watermark, credit/Ko-fi.
r=[ymin,xmin,ymax,xmax] (0..1000) ôm đúng chữ trong bong bóng; khung nối 2 nhánh (Z/L/2 bầu dính nhau) BẮT BUỘC tách 2 phần tử riêng theo chiều đọc ${orderLabel}.
s:d(thoại)|a(hét)|k(chiêu)|n(dẫn). g:s(bong bóng trắng kín)|o(chữ suy nghĩ/dẫn trên nền tối KHÔNG viền kín)|n(khung vuông).
JSON duy nhất (dùng ' trong câu): {"b":[{"r":[y1,x1,y2,x2],"s":"d","g":"s","t":"..."}],"c":"tên+xưng hô ≤10 từ"}`;
}

const STYLE_SHORT_MAP = { d: "dialogue", a: "action", k: "skill", n: "narration" };
const BG_SHORT_MAP = { s: "solid_bubble", o: "action_overlay", n: "narration_box" };

function normalizeBubbles(rawBubbles) {
  if (!Array.isArray(rawBubbles)) return [];
  const validStyles = new Set(["dialogue", "action", "skill", "narration"]);
  const validBg = new Set(["solid_bubble", "action_overlay", "narration_box"]);

  return rawBubbles
    .map((b) => {
      if (!b) return null;
      const box = Array.isArray(b.r) ? b.r : Array.isArray(b.box_2d) ? b.box_2d : null;
      const txt = String(b.t ?? b.text_vi ?? "").trim();
      if (!box || box.length !== 4 || !txt) return null;
      const rawStyle = STYLE_SHORT_MAP[b.s] || b.style || "dialogue";
      const rawBg = BG_SHORT_MAP[b.g] || b.bg_type;
      return { raw: b, box, txt, rawStyle, rawBg };
    })
    .filter(Boolean)
    .map(({ raw, box, txt, rawStyle, rawBg }, idx) => {
      let [ymin, xmin, ymax, xmax] = box.map((n) => Math.max(0, Math.min(1000, Number(n) || 0)));
      if (ymax < ymin) [ymin, ymax] = [ymax, ymin];
      if (xmax < xmin) [xmin, xmax] = [xmax, xmin];
      const style = validStyles.has(rawStyle) ? rawStyle : "dialogue";
      const bgType = validBg.has(rawBg)
        ? rawBg
        : style === "action"
          ? "action_overlay"
          : style === "narration"
            ? "narration_box"
            : "solid_bubble";
      return {
        id: String(raw.id || `b${idx + 1}`),
        order: idx + 1,
        box_2d: [ymin, xmin, ymax, xmax],
        style,
        bg_type: bgType,
        text_orig: "",
        text_vi: txt,
        uppercase: Boolean(raw.uppercase || style === "action" || style === "dialogue"),
        font_scale: 1.0
      };
    })
    .filter((b) => b.box_2d[2] - b.box_2d[0] >= 8 && b.box_2d[3] - b.box_2d[1] >= 8);
}

function buildSingleBubblePrompt({ comicType, genre }) {
  return `Dịch thoại ${comicType || "manga"} (${genre}) sang tiếng Việt tự nhiên, không chép tiếng gốc. JSON: {"text_vi":"...","style":"dialogue|action|skill|narration","bg_type":"solid_bubble|action_overlay|narration_box"}`;
}

export async function translateComicImage({
  settings,
  mimeType,
  base64Data,
  comicType,
  genre,
  readingOrder,
  sourceLang,
  glossary,
  prevContext,
  pageIndex = 1,
  totalPages = 1,
  preferredModel = "",
  exhaustedModels = new Set(),
  singleBubble = false,
  onRawUsage = null,
  onRequestAttempt = null
}) {
  const prompt = singleBubble
    ? buildSingleBubblePrompt({
        comicType: comicType || settings.comicType || "manga",
        genre: genre || settings.defaultGenre,
        sourceLang: sourceLang || settings.sourceLang,
        prevContext: prevContext || ""
      })
    : buildAutoScanPrompt({
        comicType: comicType || settings.comicType || "manga",
        genre: genre || settings.defaultGenre,
        readingOrder: readingOrder || settings.readingOrder,
        sourceLang: sourceLang || settings.sourceLang,
        glossary: glossary || [],
        prevContext: prevContext || "",
        pageIndex,
        totalPages
      });

  let result;
  if (settings.provider === "openai") {
    result = await callOpenAI(settings, prompt, mimeType, base64Data, onRawUsage, onRequestAttempt);
  } else {
    result = await callGeminiWithRetryAndFallback(settings, prompt, mimeType, base64Data, preferredModel, exhaustedModels, singleBubble, onRawUsage, onRequestAttempt);
  }

  const parsed = extractJson(result.rawText);
  if (singleBubble) {
    const textVi = String(parsed.text_vi || parsed.bubbles?.[0]?.text_vi || "").trim();
    const validStyles = new Set(["dialogue", "action", "skill", "narration"]);
    const validBg = new Set(["solid_bubble", "action_overlay", "narration_box"]);
    const style = validStyles.has(parsed.style) ? parsed.style : "dialogue";
    const bgType = validBg.has(parsed.bg_type) ? parsed.bg_type : "solid_bubble";
    return {
      bubbles: textVi
        ? [{ id: "single", order: 1, box_2d: [0, 0, 1000, 1000], style, bg_type: bgType, text_vi: textVi }]
        : [],
      context_summary: prevContext || "",
      glossary_updates: [],
      tokensUsed: result.tokensUsed || 0,
      usageMeta: result.usageMeta || { totalTokens: result.tokensUsed || 0, promptTokens: 0, candidatesTokens: 0, thoughtsTokens: 0, requests: 1 },
      usedModel: result.usedModel || ""
    };
  }

  return {
    bubbles: normalizeBubbles(parsed.b || parsed.bubbles),
    context_summary: String(parsed.c ?? parsed.context_summary ?? prevContext ?? "").trim(),
    glossary_updates: Array.isArray(parsed.glossary_updates) ? parsed.glossary_updates : [],
    tokensUsed: result.tokensUsed || 0,
    usageMeta: result.usageMeta || { totalTokens: result.tokensUsed || 0, promptTokens: 0, candidatesTokens: 0, thoughtsTokens: 0, requests: 1 },
    usedModel: result.usedModel || ""
  };
}

const FREE_MODEL_POOL = [
  "gemma-4-31b-it",
  "gemma-4-26b-a4b-it",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3-flash"
];

// Per-(apiKey, model) sliding 60s request history, cooldown timestamp, and last-sent pacing timestamp
// Keyed by apiKey suffix + model so switching Google accounts NEVER inherits cooldowns from another account!
const _modelRequests = new Map();
const _modelCooldownUntil = new Map();
const _modelLastSentAt = new Map();

function modelRateKey(apiKey, model) {
  const k = String(apiKey || "").trim();
  const tag = k.length > 12 ? k.slice(-12) : k || "nokey";
  return `${tag}::${model}`;
}

export function resetRuntimeRateState() {
  _modelRequests.clear();
  _modelCooldownUntil.clear();
  _modelLastSentAt.clear();
}

function buildModelChain(settings, preferredModel = "", exhaustedModels = new Set()) {
  const enabledList =
    Array.isArray(settings.enabledModels) && settings.enabledModels.length > 0
      ? settings.enabledModels
      : FREE_MODEL_POOL;
  const orderList =
    Array.isArray(settings.modelOrder) && settings.modelOrder.length > 0
      ? settings.modelOrder
      : enabledList;

  // Ordered enabled models: top 3 are primary, the rest are fallback
  const orderedEnabled = [];
  const enabledSet = new Set(enabledList);
  for (const m of orderList) {
    if (m && enabledSet.has(m) && !orderedEnabled.includes(m)) orderedEnabled.push(m);
  }
  for (const m of enabledList) {
    if (m && !orderedEnabled.includes(m)) orderedEnabled.push(m);
  }

  const primary = (preferredModel || orderedEnabled[0] || settings.geminiModel || FREE_MODEL_POOL[0]).trim();
  const rawFallbacks = String(settings.geminiFallbackModel || "")
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const seen = new Set();
  const chain = [];
  // Priority 1: preferredModel (if enabled), then orderedEnabled (ignoring stale legacy fallback names not in enabledSet)
  for (const m of [primary, ...orderedEnabled, ...rawFallbacks.filter((fb) => enabledSet.has(fb))]) {
    if (!m || seen.has(m) || exhaustedModels.has(m)) continue;
    seen.add(m);
    chain.push(m);
  }
  // Priority 2: remaining free pool models (only if not exhausted) as last-resort safety fallback
  for (const m of FREE_MODEL_POOL) {
    if (!m || seen.has(m) || exhaustedModels.has(m)) continue;
    seen.add(m);
    chain.push(m);
  }
  return chain;
}

function getModelRpmCap(model) {
  // Tuned for MINIMAL thinking (~450 tok/page -> fits ~28 req/min inside Gemma 4's 16K TPM & 30 RPM)
  if (/^gemma-4-/i.test(model)) return 24; // AI Studio cap: 30 RPM
  if (model.includes("flash-lite")) return 12; // AI Studio cap: 15 RPM
  return 3; // AI Studio cap: 5 RPM
}

function getModelMinGapMs(model) {
  // Snappy spacing between requests to the SAME model (40% faster while still preventing burst 429/503)
  if (/^gemma-4-/i.test(model)) return 1050;
  if (model.includes("flash-lite")) return 2500;
  return 8500;
}

async function paceModelRequest(apiKey, model) {
  const rk = modelRateKey(apiKey, model);
  const gap = getModelMinGapMs(model);
  const prev = _modelLastSentAt.get(rk) || 0;
  const now = Date.now();
  const target = Math.max(now, prev + gap);
  // Reserve the slot immediately so concurrent workers stagger cleanly instead of bursting together
  _modelLastSentAt.set(rk, target);
  const waitMs = target - now;
  if (waitMs > 0) {
    await sleep(Math.min(waitMs, 10000));
  }
}

function isModelCoolingDown(apiKey, model) {
  const until = _modelCooldownUntil.get(modelRateKey(apiKey, model)) || 0;
  return Date.now() < until;
}

function recordModelRequest(apiKey, model) {
  const rk = modelRateKey(apiKey, model);
  const now = Date.now();
  const list = (_modelRequests.get(rk) || []).filter((t) => now - t < 61000);
  list.push(now);
  _modelRequests.set(rk, list);
}

function isModelNearRpmCap(apiKey, model) {
  const rk = modelRateKey(apiKey, model);
  const now = Date.now();
  const list = (_modelRequests.get(rk) || []).filter((t) => now - t < 61000);
  _modelRequests.set(rk, list);
  return list.length >= getModelRpmCap(model);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetrySeconds(rawText) {
  const m =
    String(rawText || "").match(/retry\s+in\s+(\d+(?:\.\d+)?)s/i) ||
    String(rawText || "").match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  if (m) {
    return Math.min(3600, Math.max(15, Math.ceil(parseFloat(m[1])) + 2));
  }
  return 65;
}

async function callGeminiWithRetryAndFallback(settings, prompt, mimeType, base64Data, preferredModel = "", exhaustedModels = new Set(), singleBubble = false, onRawUsage = null, onRequestAttempt = null) {
  await hydrateModelCapabilities();
  const apiKey = (settings.geminiApiKey || "").trim();
  if (!apiKey) {
    throw new TranslationError(
      "Chưa nhập Gemini API Key. Hãy bấm biểu tượng Extension để mở Hub và dán API Key miễn phí từ Google AI Studio."
    );
  }

  const chain = buildModelChain(settings, preferredModel, exhaustedModels);
  if (chain.length === 0) {
    throw new QuotaExceededError(
      "Tất cả model AI bạn bật đều đã hết hạn mức token/RPD hôm nay. Hãy bật thêm model trong tab 'AI & Hạn mức' hoặc chờ giờ reset 00:00 PT."
    );
  }
  const triedModels = [];
  const dailyExhausted = [];
  let lastError = null;

  // Pass 1: try every model that isn't cooling down or at RPM cap for THIS API key
  for (const model of chain) {
    if (isModelCoolingDown(apiKey, model) || isModelNearRpmCap(apiKey, model)) {
      continue;
    }
    triedModels.push(model);
    const rk = modelRateKey(apiKey, model);
    try {
      await paceModelRequest(apiKey, model);
      recordModelRequest(apiKey, model);
      return await callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble, onRawUsage, onRequestAttempt);
    } catch (err) {
      lastError = err;
      if (err instanceof QuotaExceededError) {
        const waitSec = err.retrySeconds || 65;
        _modelCooldownUntil.set(rk, Date.now() + waitSec * 1000);
        if (err.isDailyQuota) {
          dailyExhausted.push({ model, reason: err.dailyReason || "Chạm RPD Google AI Studio" });
        }
        continue; // Immediately rotate to next free model!
      }
      if (err?.isNotFound) {
        _modelCooldownUntil.set(rk, Date.now() + 3600 * 1000);
        continue;
      }
      if (err?.isBadRequest) {
        // Model rejected payload with 400 even after stripping optional config -> park briefly & rotate
        _modelCooldownUntil.set(rk, Date.now() + 300 * 1000);
        continue;
      }
      if (err?.isEmptyOrBadJson) {
        // Model returned empty content (e.g. MAX_TOKENS eaten by thinking) or invalid JSON -> try next model in chain!
        continue;
      }
      if (err?.isOverloaded) {
        // Rotate immediately on 503 / timeout / network blip; keep cooldown <= 14s so Pass 2 can safely recover when few models remain
        _modelCooldownUntil.set(rk, Date.now() + (err?.isTimeout ? 14000 : 12000));
        continue;
      }
      throw err;
    }
  }

  // Pass 2: safely try up to 2 soonest-recovering models (<=22s, under MV3 idle cutoff) with jitter & full try/catch
  const sortedByCooldown = [...chain].sort(
    (a, b) =>
      (_modelCooldownUntil.get(modelRateKey(apiKey, a)) || 0) -
      (_modelCooldownUntil.get(modelRateKey(apiKey, b)) || 0)
  );
  for (const cand of sortedByCooldown.slice(0, 2)) {
    const rk = modelRateKey(apiKey, cand);
    const until = _modelCooldownUntil.get(rk) || 0;
    const waitMs = until - Date.now();
    if (waitMs > 22000) break;
    const jitter = 800 + Math.floor(Math.random() * 1200);
    await sleep(Math.min(22000, Math.max(1500, waitMs + jitter)));
    try {
      await paceModelRequest(apiKey, cand);
      recordModelRequest(apiKey, cand);
      return await callGeminiSingle(apiKey, cand, prompt, mimeType, base64Data, singleBubble, onRawUsage, onRequestAttempt);
    } catch (retryErr) {
      lastError = retryErr;
      if (retryErr instanceof QuotaExceededError) {
        _modelCooldownUntil.set(rk, Date.now() + (retryErr.retrySeconds || 65) * 1000);
        if (retryErr.isDailyQuota) {
          dailyExhausted.push({ model: cand, reason: retryErr.dailyReason || "Chạm RPD Google AI Studio" });
        }
      } else {
        _modelCooldownUntil.set(rk, Date.now() + 35000);
      }
    }
  }

  const listStr = (triedModels.length ? triedModels : chain).join(", ");
  const saw503 = /503|quá tải|UNAVAILABLE|timeout|quá chậm/i.test(String(lastError?.message || ""));
  const finalErr = new QuotaExceededError(
    saw503
      ? `Đã thử xoay vòng các model (${listStr}) nhưng server AI đang quá tải (503) hoặc phản hồi quá chậm. Hãy đợi ~1 phút rồi thử lại.`
      : `Đã thử xoay vòng các model (${listStr}) nhưng đều đang chạm giới hạn (429) hoặc hết lượt tạm thời. Hãy đợi ~1 phút hoặc chờ reset 00:00 PT.`
  );
  finalErr.dailyExhausted = dailyExhausted;
  throw finalErr;
}

// Per-model learned capabilities (persisted across MV3 SW restarts to prevent repeat 400 errors!)
const CAPS_CACHE_VERSION = 2;
const _modelThinkingMode = new Map();
const _noMediaResModels = new Set();
const _noJsonMimeModels = new Set();
let _capsHydrated = false;

async function hydrateModelCapabilities() {
  if (_capsHydrated) return;
  _capsHydrated = true;
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const { modelCapabilitiesCache = {} } = await chrome.storage.local.get("modelCapabilitiesCache");
      // Reset stale v1 cache where Gemma 4 was poisoned into "none" (which defaults Gemma 4 to slow HIGH thinking!)
      if (modelCapabilitiesCache.version === CAPS_CACHE_VERSION) {
        if (modelCapabilitiesCache.thinkingMode && typeof modelCapabilitiesCache.thinkingMode === "object") {
          for (const [k, v] of Object.entries(modelCapabilitiesCache.thinkingMode)) {
            _modelThinkingMode.set(k, v);
          }
        }
        if (Array.isArray(modelCapabilitiesCache.noMediaRes)) {
          for (const m of modelCapabilitiesCache.noMediaRes) _noMediaResModels.add(m);
        }
        if (Array.isArray(modelCapabilitiesCache.noJsonMime)) {
          for (const m of modelCapabilitiesCache.noJsonMime) _noJsonMimeModels.add(m);
        }
      } else {
        persistModelCapabilities();
      }
    }
  } catch {
    // non-fatal
  }
}

function persistModelCapabilities() {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      chrome.storage.local.set({
        modelCapabilitiesCache: {
          version: CAPS_CACHE_VERSION,
          thinkingMode: Object.fromEntries(_modelThinkingMode.entries()),
          noMediaRes: Array.from(_noMediaResModels),
          noJsonMime: Array.from(_noJsonMimeModels)
        }
      }).catch(() => {});
    }
  } catch {
    // non-fatal
  }
}

async function callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble = false, onRawUsage = null, onRequestAttempt = null) {
  if (!base64Data || typeof base64Data !== "string") {
    throw new TranslationError("Dữ liệu ảnh trống, bỏ qua để tránh lỗi 400.");
  }
  const safeMime = /^image\/(jpeg|png|webp|gif)$/i.test(String(mimeType || "")) ? mimeType : "image/jpeg";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const isGemma = /^gemma-/i.test(model);
  // Both Gemma 4 and Gemini 3+ support thinkingLevel: "MINIMAL" (0 thought tokens, 2-3x faster!).
  // Gemma 4 defaults to slow HIGH thinking if thinkingConfig is omitted, and rejects thinkingBudget with 400.
  const thinkMode = _modelThinkingMode.get(model) || "level_minimal";
  const useMediaRes = !isGemma && !_noMediaResModels.has(model);
  const useJsonMime = !_noJsonMimeModels.has(model);

  const generationConfig = {
    temperature: 0.2,
    // With 0 thought tokens under MINIMAL, compact output cap finishes fast without truncating JSON
    maxOutputTokens: singleBubble ? 280 : (thinkMode === "none" && isGemma ? 1500 : 1100)
  };
  if (useJsonMime) {
    generationConfig.responseMimeType = "application/json";
  }
  if (thinkMode === "level_minimal") {
    generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
  } else if (thinkMode === "budget_zero" && !isGemma) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  if (useMediaRes) {
    generationConfig.mediaResolution = singleBubble ? "MEDIA_RESOLUTION_LOW" : "MEDIA_RESOLUTION_MEDIUM";
  }

  // Fast-fail 16s timeout (11s single bubble) so a stalled Google server rotates immediately instead of hanging 28s
  const timeoutMs = singleBubble ? 11000 : 16000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  // Google AI Studio counts EVERY generateContent request sent to the server (including 429/503/400/timeouts!)
  if (typeof onRequestAttempt === "function") {
    try {
      await onRequestAttempt({ model });
    } catch {
      // non-fatal
    }
  }

  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              { inline_data: { mime_type: safeMime, data: base64Data } }
            ]
          }
        ],
        generationConfig
      })
    });
  } catch (fetchErr) {
    if (fetchErr?.name === "AbortError") {
      const tErr = new TranslationError(`Model ${model} phản hồi quá chậm (>${Math.round(timeoutMs / 1000)}s), tự chuyển model khác...`);
      tErr.isOverloaded = true;
      tErr.isTimeout = true;
      throw tErr;
    }
    const netErr = new TranslationError(`Lỗi mạng tạm thời (${model}): ${fetchErr?.message || "Failed to fetch"}`);
    netErr.isOverloaded = true;
    throw netErr;
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  if (res.status === 400) {
    if (useMediaRes && /mediaResolution/i.test(text)) {
      _noMediaResModels.add(model);
      persistModelCapabilities();
      return callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble, onRawUsage, onRequestAttempt);
    }
    if (thinkMode === "level_minimal" && /think/i.test(text)) {
      // Gemma 4 rejects thinkingBudget with 400 -> skip straight to "none" only if thinkingLevel itself was rejected
      _modelThinkingMode.set(model, isGemma ? "none" : "budget_zero");
      persistModelCapabilities();
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt);
    }
    if (thinkMode === "budget_zero") {
      _modelThinkingMode.set(model, "none");
      persistModelCapabilities();
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt);
    }
    if (useMediaRes) {
      _noMediaResModels.add(model);
      persistModelCapabilities();
      return callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble, onRawUsage, onRequestAttempt);
    }
    if (useJsonMime && /json|mime/i.test(text)) {
      _noJsonMimeModels.add(model);
      persistModelCapabilities();
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt);
    }
    const badReqErr = new TranslationError(`Model ${model} từ chối yêu cầu (400), tự chuyển model khác...`);
    badReqErr.isBadRequest = true;
    throw badReqErr;
  }
  if (res.status === 429 || text.includes("RESOURCE_EXHAUSTED")) {
    const isZeroQuota = /limit:\s*0\b|quota.*0\b/i.test(text);
    const isDailyQuota = /PerDay|RequestsPerDay|TokensPerDay|generate_requests_per_model_per_day|\bRPD\b/i.test(text);
    const metricMatch = text.match(/"quotaMetric"\s*:\s*"([^"]+)"/i);
    const valueMatch = text.match(/"quotaValue"\s*:\s*"?(\d+)"?/i);
    const shortMetric = metricMatch ? metricMatch[1].split("/").pop() : "";
    const detailLabel = valueMatch ? `${shortMetric} (max ${valueMatch[1]})` : shortMetric;
    const err = new QuotaExceededError(
      isZeroQuota
        ? `Model ${model} không có quota miễn phí (0/0). Tự bỏ qua sang model khác...`
        : isDailyQuota
          ? `Model ${model} đã chạm giới hạn NGÀY trên Google AI Studio (${detailLabel || "RPD"}).`
          : `Model ${model} đã chạm giới hạn phút (${detailLabel || "RPM/TPM"}). Đang chuyển model dự phòng...`
    );
    // If a model has 0/0 free quota or hit daily RPD cap, park it longer
    err.retrySeconds = isZeroQuota || isDailyQuota ? 3600 : parseRetrySeconds(text);
    err.isDailyQuota = isZeroQuota || isDailyQuota;
    err.dailyReason = isZeroQuota
      ? "Quota 0/0 (không có gói miễn phí)"
      : isDailyQuota
        ? `Chạm RPD Google${valueMatch ? ` (${valueMatch[1]}/ngày)` : ""}`
        : "";
    throw err;
  }
  if (res.status === 404) {
    const err = new TranslationError(`Model ${model} không khả dụng trên project này (404).`);
    err.isNotFound = true;
    throw err;
  }
  if (res.status === 503 || res.status === 500 || text.includes("UNAVAILABLE")) {
    const err = new TranslationError(`Model ${model} đang quá tải (503).`);
    err.isOverloaded = true;
    throw err;
  }
  if (!res.ok) {
    throw new TranslationError(`Gemini API lỗi (${res.status}): ${text.slice(0, 260)}`);
  }

  const json = JSON.parse(text);
  const parts = json?.candidates?.[0]?.content?.parts || [];
  // Prefer non-thought text parts (Gemma 4 / Gemini reasoning models may put thought in parts[0])
  const out =
    parts.filter((p) => p && !p.thought && typeof p.text === "string").map((p) => p.text).join("\n").trim() ||
    parts[0]?.text ||
    "";

  // Immediately record exact AI Studio usageMetadata on EVERY HTTP 200 response
  // (even if JSON parsing later fails or content is empty/blocked, Google already counted it!)
  const usage = json?.usageMetadata || {};
  const promptTokens = Number(usage.promptTokenCount || 0);
  const candidatesTokens = Number(usage.candidatesTokenCount || 0);
  const thoughtsTokens = Number(usage.thoughtsTokenCount || 0);
  const exactTotal =
    Number(usage.totalTokenCount || 0) ||
    promptTokens + candidatesTokens + thoughtsTokens;
  const isEstimated = !exactTotal;
  const tokensUsed = exactTotal || Math.round((prompt.length + out.length) / 4 + 258);
  const usageMeta = {
    promptTokens,
    candidatesTokens,
    thoughtsTokens,
    totalTokens: tokensUsed,
    // If onRequestAttempt already counted +1 RPD before fetch, don't double-count requests here!
    requests: typeof onRequestAttempt === "function" ? 0 : 1,
    isEstimated
  };
  if (typeof onRawUsage === "function") {
    try {
      await onRawUsage({ model, usageMeta, tokensUsed });
    } catch {
      // non-fatal
    }
  }

  if (!out) {
    const emptyErr = new TranslationError("Gemini không trả về nội dung (có thể bị bộ lọc an toàn chặn trang này).");
    emptyErr.isEmptyOrBadJson = true;
    throw emptyErr;
  }

  // Verify JSON early so if a model returns broken JSON we automatically rotate to the next model
  extractJson(out);

  return {
    rawText: out,
    tokensUsed,
    usageMeta,
    usedModel: model
  };
}

async function callOpenAI(settings, prompt, mimeType, base64Data, onRawUsage = null, onRequestAttempt = null) {
  const apiKey = (settings.openaiApiKey || "").trim();
  if (!apiKey) {
    throw new TranslationError("Chưa nhập OpenAI API Key trong Cài đặt.");
  }

  const baseUrl = (settings.openaiBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = settings.openaiModel || "gpt-4o-mini";
  if (typeof onRequestAttempt === "function") {
    try {
      await onRequestAttempt({ model });
    } catch {
      // non-fatal
    }
  }
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.25,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: `data:${mimeType};base64,${base64Data}` } }
          ]
        }
      ]
    })
  });

  const text = await res.text();
  if (res.status === 429) {
    throw new QuotaExceededError("Đã chạm giới hạn lượt gọi API (429). Vui lòng thử lại sau.");
  }
  if (!res.ok) {
    throw new TranslationError(`OpenAI API lỗi (${res.status}): ${text.slice(0, 260)}`);
  }

  const json = JSON.parse(text);
  const out = json?.choices?.[0]?.message?.content;
  if (!out) {
    throw new TranslationError("API không trả về kết quả hợp lệ.");
  }
  const promptTokens = Number(json?.usage?.prompt_tokens || 0);
  const candidatesTokens = Number(json?.usage?.completion_tokens || 0);
  const exactTotal = Number(json?.usage?.total_tokens || 0) || promptTokens + candidatesTokens;
  const tokensUsed = exactTotal || Math.round((prompt.length + out.length) / 4 + 258);

  const usageMeta = {
    promptTokens,
    candidatesTokens,
    thoughtsTokens: 0,
    totalTokens: tokensUsed,
    requests: 1,
    isEstimated: !exactTotal
  };
  if (typeof onRawUsage === "function") {
    try {
      await onRawUsage({ model, usageMeta, tokensUsed });
    } catch {
      // non-fatal
    }
  }

  return {
    rawText: out,
    tokensUsed,
    usageMeta,
    usedModel: model
  };
}
