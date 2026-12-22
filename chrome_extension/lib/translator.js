import { selectTopGlossary } from "./storage.js";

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
  "4koma": "Nhật: cậu/tớ, anh/em, tôi/cậu, senpai/đàn anh, giữ tên Nhật",
  manhwa: "Hàn: anh/em, cậu/tôi, tiền bối, hệ thống, giữ tên Hàn",
  manhua: "Trung: ta/ngươi, huynh/đệ, sư huynh, bản tọa, giữ từ tu luyện",
  comic: "Âu Mỹ: tự nhiên, ngắn gọn, hiện đại"
};

function buildAutoScanPrompt({
  comicType,
  genre,
  readingOrder,
  sourceLang,
  glossary,
  prevContext,
  pageIndex,
  totalPages,
  fastMode = false,
  allowLearningSample = false,
  seriesProfile = "",
  worldSummary = "",
  pronounRules = [],
  corrections = [],
  styleExamples = []
}) {
  const glossaryLines = selectTopGlossary(glossary || [], 30)
    .map((g) => {
      const note = String(g.note || "").trim().slice(0, 22);
      return note ? `${g.source}=${g.target}(${note})` : `${g.source}=${g.target}`;
    })
    .join(",");

  const typeKey = comicType || "manga";
  const pronounHint = COMIC_PRONOUN_ANCHORS[typeKey] || COMIC_PRONOUN_ANCHORS.manga;
  const shortCtx = String(prevContext || "").slice(0, 220);
  const cleanWorld = String(worldSummary || "").trim().slice(0, 260);
  const cleanProfile = String(seriesProfile || "").trim().slice(0, 220);
  const orderLabel = readingOrder === "RTL" ? "R→L" : "L→R";
  const yonkomaRule =
    typeKey === "manga" || typeKey === "4koma"
      ? `\nNếu trang là manga 4-koma (Yonkoma) gồm 2 cột dọc song song (thường 4 khung bằng nhau mỗi cột): BẮT BUỘC đọc hết toàn bộ 4 khung cột PHẢI từ trên xuống dưới trước (khung 1 đến khung 4), sau đó mới đọc tiếp 4 khung cột TRÁI từ trên xuống dưới. Tuyệt đối KHÔNG đọc ngang qua lại giữa hai cột.\nGiữ mỗi bóng thoại hẹp/kéo dài theo chiều dọc hoặc tràn ra ngoài viền khung tranh là 1 phần tử riêng trong "b", dịch súc tích để vừa gọn bề ngang hẹp.`
      : "";

  const dedupeProfileParts = (parts) => {
    const out = [];
    for (const raw of parts) {
      const clean = String(raw || "").trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (out.some((existing) => existing.toLowerCase().includes(lower))) continue;
      out.push(clean);
    }
    return out;
  };

  const extraLines = [];
  const pRules = Array.isArray(pronounRules)
    ? pronounRules.map((r) => String(r || "").trim()).filter(Boolean).slice(0, 8)
    : [];
  if (pRules.length) {
    extraLines.push(`Xưng hô:${pRules.join("; ").slice(0, 260)}`);
  }
  const corrPairs = Array.isArray(corrections)
    ? corrections
        .filter((c) => c && c.before && c.after)
        .slice(-4)
        .map((c) => {
          const b = String(c.before).trim().slice(0, 60);
          const a = String(c.after).trim().slice(0, 60);
          return b && a && b.toLowerCase() !== a.toLowerCase() ? `${b}→${a}` : "";
        })
        .filter(Boolean)
    : [];
  if (corrPairs.length) {
    extraLines.push(`Tránh lỗi cũ:${corrPairs.join("; ").slice(0, 360)}`);
  }
  const styles = Array.isArray(styleExamples)
    ? styleExamples.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 3)
    : [];
  if (styles.length) {
    extraLines.push(`Văn phong:${styles.join(" | ").slice(0, 200)}`);
  }
  const extraBlock = extraLines.length ? `\n${extraLines.join("\n")}` : "";

  if (fastMode) {
    const profileLine = dedupeProfileParts([cleanWorld, cleanProfile]).join(" | ").slice(0, 260) || shortCtx || "theo bộ";
    const fastOutputRule = allowLearningSample
      ? `JSON (không trả tóm tắt; "u" chỉ ghi tên riêng/thuật ngữ MỚI nếu có): {"b":[{"r":[y1,x1,y2,x2],"s":"d","g":"s","t":"..."}],"u":[["Gốc","Việt"]]}`
      : `CHỈ JSON (không trả tóm tắt/từ điển): {"b":[{"r":[y1,x1,y2,x2],"s":"d","g":"s","t":"..."}]}`;
    return `Dịch nhanh ${typeKey} (${orderLabel}, p${pageIndex}/${totalPages}) sang TIẾNG VIỆT sát nghĩa (${pronounHint}; cấm giữ chữ gốc).
Hồ sơ bộ:${profileLine}. Từ điển:${glossaryLines || "nhất quán"}.${extraBlock}
Nối từ gạch nối cuối dòng. CHỈ dịch thoại chính trong bong bóng/khung dẫn truyện rõ ràng; BỎ QUA chữ siêu nhỏ ngoài bóng/chibi nền, SFX (HUH?!, SHOCK, yay!, VRRR), dấu câu lẻ, credit/Ko-fi & chữ Nhật rác.
r=[y1,x1,y2,x2] (0..1000) ôm trọn LÒNG TRẮNG từng bong bóng; KHÔNG bỏ sót bất kỳ bong bóng trắng lớn nào; 2 bong bóng đứng sát nhau (dù chung 1 câu) PHẢI tách thành 2 phần tử riêng đúng tọa độ r, tuyệt đối không dồn 2 bóng vào 1 ô (thứ tự ${orderLabel}).${yonkomaRule}
s:d|a|k|n. g:s(bóng trắng kín)|o(nền tối không viền)|n(khung vuông).
${fastOutputRule}`;
  }

  const contextBlock = dedupeProfileParts([cleanWorld, cleanProfile, shortCtx]).join(" | ").slice(0, 320) || "đầu";
  return `Dịch ${typeKey} (${genre}, ${orderLabel}, p${pageIndex}/${totalPages}) sang TIẾNG VIỆT sát nghĩa, súc tích (${pronounHint}; cấm giữ chữ gốc).
Bối cảnh:${contextBlock}. Từ điển:${glossaryLines || "nhất quán"}.${extraBlock}
Nối từ gạch nối cuối dòng (SUBTE-RRÁNEOS→SUBTERRÁNEOS). CHỈ dịch thoại chính trong bong bóng/khung dẫn truyện rõ ràng; BỎ QUA chữ siêu nhỏ ngoài bóng/chibi nền, SFX (HUH?!, SHOCK, yay!, VRRR), dấu câu lẻ, credit/Ko-fi & chữ Nhật rác.
r=[y1,x1,y2,x2] (0..1000) ôm trọn LÒNG TRẮNG từng bong bóng; KHÔNG bỏ sót bất kỳ bong bóng trắng lớn nào; 2 bong bóng đứng sát nhau (dù chung 1 câu) PHẢI tách thành 2 phần tử riêng đúng tọa độ r, tuyệt đối không dồn 2 bóng vào 1 ô (thứ tự ${orderLabel}).${yonkomaRule}
s:d(thoại)|a(hét)|k(chiêu)|n(dẫn). g:s(bóng trắng kín)|o(nền tối không viền)|n(khung vuông).
JSON duy nhất (dùng ' trong câu; "u" chỉ ghi tên riêng mới): {"b":[{"r":[y1,x1,y2,x2],"s":"d","g":"s","t":"..."}],"c":"diễn biến ≤12 từ","u":[["Gốc","Việt"]]}`;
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
  fastMode = false,
  allowLearningSample = false,
  seriesProfile = "",
  worldSummary = "",
  pronounRules = [],
  corrections = [],
  styleExamples = [],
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
        totalPages,
        fastMode,
        allowLearningSample,
        seriesProfile,
        worldSummary,
        pronounRules,
        corrections,
        styleExamples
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

  const rawGlossary = Array.isArray(parsed.u)
    ? parsed.u
        .map((pair) =>
          Array.isArray(pair) && pair.length >= 2
            ? {
                source: String(pair[0] || "").trim(),
                target: String(pair[1] || "").trim(),
                note: String(pair[2] || "").trim(),
                kind: String(pair[3] || "").trim()
              }
            : pair && typeof pair === "object" && pair.source && pair.target
              ? {
                  source: String(pair.source).trim(),
                  target: String(pair.target).trim(),
                  note: String(pair.note || "").trim(),
                  kind: String(pair.kind || "").trim()
                }
              : null
        )
        .filter((g) => g && g.source && g.target)
    : Array.isArray(parsed.glossary_updates)
      ? parsed.glossary_updates
      : [];

  const finalBubbles = normalizeBubbles(parsed.b || parsed.bubbles).filter(
    (b) => !/^[\s.…!?؟¡¿,\-~—–·•]+$/.test(String(b.text_vi || ""))
  );
  console.debug("[CTH] Page", pageIndex, "model:", result.usedModel || "", "bubbles:", finalBubbles);

  return {
    bubbles: finalBubbles,
    context_summary: String(parsed.c ?? parsed.context_summary ?? prevContext ?? "").trim(),
    glossary_updates: rawGlossary,
    fastModeUsed: Boolean(fastMode),
    tokensUsed: result.tokensUsed || 0,
    usageMeta: result.usageMeta || { totalTokens: result.tokensUsed || 0, promptTokens: 0, candidatesTokens: 0, thoughtsTokens: 0, requests: 1 },
    usedModel: result.usedModel || ""
  };
}

const FREE_MODEL_POOL = [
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

  // Ordered enabled models: #1–#3 are PRIMARY (+ gemini-3.1-flash-lite 500-RPD safety net if enabled);
  // 20-RPD models (Helium, Hydrogen, 3.x Flash) are strictly last-resort when ALL high-quota models are exhausted.
  const orderedEnabled = [];
  const enabledSet = new Set(enabledList);
  for (const m of orderList) {
    if (m && enabledSet.has(m) && !orderedEnabled.includes(m)) orderedEnabled.push(m);
  }
  for (const m of enabledList) {
    if (m && !orderedEnabled.includes(m)) orderedEnabled.push(m);
  }

  const top3 = orderedEnabled.slice(0, 3);
  const highQuotaTier = [...top3];
  if (enabledSet.has("gemini-3.1-flash-lite") && !highQuotaTier.includes("gemini-3.1-flash-lite")) {
    highQuotaTier.push("gemini-3.1-flash-lite");
  }
  const highQuotaSet = new Set(highQuotaTier);
  const lowQuotaFallbackTier = orderedEnabled.filter((m) => !highQuotaSet.has(m));
  const preferred = (preferredModel || top3[0] || settings.geminiModel || "").trim();

  const seen = new Set();
  const addUnique = (target, m) => {
    if (!m || seen.has(m) || exhaustedModels.has(m)) return;
    seen.add(m);
    target.push(m);
  };

  const primaryChain = [];
  if (preferred && highQuotaSet.has(preferred)) addUnique(primaryChain, preferred);
  for (const m of highQuotaTier) addUnique(primaryChain, m);

  if (primaryChain.length > 0) {
    return primaryChain;
  }

  // Only spill into 20-RPD fallback models when ALL high-quota models (top 3 + 3.1-flash-lite) are daily-exhausted
  const fallbackChain = [];
  if (preferred && !highQuotaSet.has(preferred) && enabledSet.has(preferred)) addUnique(fallbackChain, preferred);
  for (const m of lowQuotaFallbackTier) addUnique(fallbackChain, m);
  return fallbackChain;
}

function getModelRpmCap(model) {
  // Safe steady caps tuned for 1-tile Vision images: Gemma 4 stays safely under 16K TPM (no 65s cooldowns!)
  if (/^gemma-4-/i.test(model)) return 10; // AI Studio cap: 30 RPM, 16K TPM
  if (model.includes("flash-lite")) return 13; // AI Studio cap: 15 RPM, 250K TPM
  return 4; // AI Studio cap: 5 RPM
}

function getModelMinGapMs(model) {
  // 5.2s on Gemma 4 keeps 1-tile usage ~8-9.5K TPM (zero 429 stalls!); 4.1s on Flash Lite runs ~13 req/min per model
  if (/^gemma-4-/i.test(model)) return 5200;
  if (model.includes("flash-lite")) return 4100;
  return 12500;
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

function parseRetrySeconds(rawText, retryAfterHeader = "") {
  const hdr = String(retryAfterHeader || "").trim();
  if (hdr) {
    if (/^\d+(?:\.\d+)?$/.test(hdr)) {
      return Math.min(3600, Math.max(10, Math.ceil(parseFloat(hdr)) + 1));
    }
    const parsedDate = Date.parse(hdr);
    if (Number.isFinite(parsedDate)) {
      const diffSec = Math.ceil((parsedDate - Date.now()) / 1000);
      if (diffSec > 0) return Math.min(3600, Math.max(10, diffSec + 1));
    }
  }
  const m =
    String(rawText || "").match(/retry\s+in\s+(\d+(?:\.\d+)?)s/i) ||
    String(rawText || "").match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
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
      if (err?.isSafetyBlocked) {
        // Content itself was blocked by Google safety filter; rotating across 9 models wastes RPD
        throw err;
      }
      if (err?.isEmptyOrBadJson) {
        // Model returned empty content or malformed JSON -> try next model in chain!
        continue;
      }
      if (err?.isOverloaded) {
        // Rotate on 503/500/timeout with 14–19s jittered cooldown so Pass 2 doesn't immediately hammer the same model
        const backoffMs = (err?.isTimeout ? 15000 : 14000) + Math.floor(Math.random() * 5000);
        _modelCooldownUntil.set(rk, Date.now() + backoffMs);
        continue;
      }
      throw err;
    }
  }

  // Pass 2: safely try up to 2 soonest-recovering models (<=22s, under MV3 idle cutoff) with backoff + jitter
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
    const jitter = 1200 + Math.floor(Math.random() * 1800);
    await sleep(Math.min(22000, Math.max(2000, waitMs + jitter)));
    try {
      await paceModelRequest(apiKey, cand);
      recordModelRequest(apiKey, cand);
      return await callGeminiSingle(apiKey, cand, prompt, mimeType, base64Data, singleBubble, onRawUsage, onRequestAttempt);
    } catch (retryErr) {
      lastError = retryErr;
      if (retryErr?.isSafetyBlocked) {
        throw retryErr;
      }
      if (retryErr instanceof QuotaExceededError) {
        _modelCooldownUntil.set(rk, Date.now() + (retryErr.retrySeconds || 65) * 1000);
        if (retryErr.isDailyQuota) {
          dailyExhausted.push({ model: cand, reason: retryErr.dailyReason || "Chạm RPD Google AI Studio" });
        }
      } else {
        _modelCooldownUntil.set(rk, Date.now() + 30000 + Math.floor(Math.random() * 6000));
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

// Per-model learned capabilities (persisted across MV3 SW restarts; v3 purges poisoned v1/v2 cache)
const CAPS_CACHE_VERSION = 3;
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

async function callGeminiSingle(
  apiKey,
  model,
  prompt,
  mimeType,
  base64Data,
  singleBubble = false,
  onRawUsage = null,
  onRequestAttempt = null,
  retriedCaps = new Set()
) {
  if (!base64Data || typeof base64Data !== "string") {
    throw new TranslationError("Dữ liệu ảnh trống, bỏ qua để tránh lỗi 400.");
  }
  const safeMime = /^image\/(jpeg|png|webp|gif)$/i.test(String(mimeType || "")) ? mimeType : "image/jpeg";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const isGemma = /^gemma-/i.test(model);
  // Both Gemma 4 and Gemini 3+ support thinkingLevel: "MINIMAL" (0 thought tokens, 2-3x faster!).
  const thinkMode = _modelThinkingMode.get(model) || "level_minimal";
  const useMediaRes = !isGemma && !_noMediaResModels.has(model);
  const useJsonMime = !_noJsonMimeModels.has(model);

  const generationConfig = {
    temperature: 0.2,
    // Generous output cap prevents JSON truncation on dense 20+ bubble manga/manhwa pages
    maxOutputTokens: singleBubble ? 450 : (isGemma ? 3072 : 2400)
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

  // Adequate timeout (38s Gemma 4 / 25s Gemini / 16s single bubble) avoids aborting live requests into fake 503s
  const timeoutMs = singleBubble ? 16000 : (isGemma ? 38000 : 25000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  // Count +1 request attempt once per logical call (don't double-count internal 400 capability-downgrade retries)
  if (retriedCaps.size === 0 && typeof onRequestAttempt === "function") {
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
    // 1. Fatal/shared 400 errors (bad API key, unsupported region, corrupt image): stop immediately without rotating or poisoning capabilities!
    if (/API_KEY_INVALID|API key not valid/i.test(text)) {
      throw new TranslationError(`API Key không hợp lệ (400): ${text.slice(0, 200)}`);
    }
    if (/location is not supported/i.test(text)) {
      throw new TranslationError(`Khu vực mạng không được Gemini API hỗ trợ (400): ${text.slice(0, 200)}`);
    }
    if (/unable to process.*image|invalid.*image|Provided image is not valid/i.test(text)) {
      throw new TranslationError(`Ảnh trang truyện không hợp lệ hoặc bị hỏng (400): ${text.slice(0, 200)}`);
    }

    // 2. Targeted, once-only capability downgrades ONLY when response text explicitly cites that field
    if (useMediaRes && !retriedCaps.has("mediaResolution") && /mediaResolution|media_resolution/i.test(text)) {
      _noMediaResModels.add(model);
      persistModelCapabilities();
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("mediaResolution");
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt, nextCaps);
    }
    if (
      thinkMode === "level_minimal" &&
      !retriedCaps.has("thinkingLevel") &&
      /thinkingLevel|thinking_level|thinkingConfig|thinking_config/i.test(text)
    ) {
      _modelThinkingMode.set(model, isGemma ? "none" : "budget_zero");
      persistModelCapabilities();
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("thinkingLevel");
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt, nextCaps);
    }
    if (
      thinkMode === "budget_zero" &&
      !retriedCaps.has("thinkingBudget") &&
      /thinkingBudget|thinking_budget|thinkingConfig|thinking_config/i.test(text)
    ) {
      _modelThinkingMode.set(model, "none");
      persistModelCapabilities();
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("thinkingBudget");
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt, nextCaps);
    }
    if (
      useJsonMime &&
      !retriedCaps.has("responseMimeType") &&
      /responseMimeType|response_mime_type|json.*mime|mime.*json/i.test(text)
    ) {
      _noJsonMimeModels.add(model);
      persistModelCapabilities();
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("responseMimeType");
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt, nextCaps);
    }

    const badReqErr = new TranslationError(`Model ${model} từ chối yêu cầu (${res.status}): ${text.slice(0, 240)}`);
    badReqErr.isBadRequest = true;
    throw badReqErr;
  }
  if (!res.ok && (res.status === 429 || text.includes("RESOURCE_EXHAUSTED"))) {
    const metricMatch = text.match(/"quotaMetric"\s*:\s*"([^"]+)"/i);
    const idMatch = text.match(/"quotaId"\s*:\s*"([^"]+)"/i);
    const valueMatch = text.match(/"quotaValue"\s*:\s*"?(\d+)"?/i);
    const metricStr = metricMatch ? metricMatch[1] : "";
    const idStr = idMatch ? idMatch[1] : "";
    const metricOrId = `${metricStr} ${idStr}`.trim();

    const isZeroQuota =
      /\blimit:\s*0\b/i.test(text) || Boolean(valueMatch && valueMatch[1] === "0");
    const isDailyQuota = metricOrId
      ? /PerDay|Daily|\bRPD\b/i.test(metricOrId)
      : /PerDay|RequestsPerDay|TokensPerDay|generate_requests_per_model_per_day|\bRPD\b/i.test(text);

    const shortMetric = metricStr ? metricStr.split("/").pop() : idStr;
    const detailLabel = valueMatch ? `${shortMetric || "quota"} (max ${valueMatch[1]})` : shortMetric;
    const retryAfterHdr = res.headers?.get?.("Retry-After") || "";

    const err = new QuotaExceededError(
      isZeroQuota
        ? `Model ${model} không có quota miễn phí (limit 0). Tự bỏ qua sang model khác...`
        : isDailyQuota
          ? `Model ${model} đã chạm giới hạn NGÀY trên Google AI Studio (${detailLabel || "RPD"}).`
          : `Model ${model} đã chạm giới hạn phút (${detailLabel || "RPM/TPM"}). Đang chuyển model dự phòng...`
    );
    err.retrySeconds = isZeroQuota || isDailyQuota ? 3600 : parseRetrySeconds(text, retryAfterHdr);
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
  if (!res.ok && (res.status === 503 || res.status === 500 || text.includes("UNAVAILABLE"))) {
    const err = new TranslationError(`Model ${model} đang quá tải (${res.status}): ${text.slice(0, 180)}`);
    err.isOverloaded = true;
    throw err;
  }
  if (!res.ok) {
    throw new TranslationError(`Gemini API lỗi (${res.status}): ${text.slice(0, 260)}`);
  }

  const json = JSON.parse(text);
  const candidate = json?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  // Strictly exclude thought parts — never fall back to raw first part (prevents feeding thought blocks into extractJson)
  const out = parts
    .filter((p) => p && !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n")
    .trim();

  // Immediately record exact AI Studio usageMetadata on EVERY HTTP 200 response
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
    const blockReason = json?.promptFeedback?.blockReason || "";
    const finishReason = candidate?.finishReason || "";
    const reasonTag = [blockReason && `blockReason=${blockReason}`, finishReason && `finishReason=${finishReason}`]
      .filter(Boolean)
      .join(", ");
    const isSafety =
      Boolean(blockReason) ||
      /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION|IMAGE_SAFETY/i.test(String(finishReason));
    const emptyErr = new TranslationError(
      `Gemini không trả về nội dung văn bản${reasonTag ? ` (${reasonTag})` : ""}.`
    );
    if (isSafety) {
      emptyErr.isSafetyBlocked = true;
    } else {
      emptyErr.isEmptyOrBadJson = true;
    }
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
    requests: typeof onRequestAttempt === "function" ? 0 : 1,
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

/**
 * Call Gemini / Gemma in pure text-only mode (NO inline_data image, NO mediaResolution)
 * for low-cost background memory consolidation. Does NOT alter callGeminiSingle's image guard.
 */
async function callGeminiTextOnly(
  settings,
  prompt,
  exhaustedModels = new Set(),
  onRawUsage = null,
  onRequestAttempt = null
) {
  await hydrateModelCapabilities();
  const apiKey = (settings?.geminiApiKey || "").trim();
  if (!apiKey) {
    throw new TranslationError("Chưa nhập Gemini API Key.");
  }

  const preferredOrder = [
    "gemini-3.5-flash-lite",
    "gemma-4-26b-a4b-it",
    "gemma-4-31b-it",
    "gemini-3.1-flash-lite"
  ];
  const enabledSet = new Set(
    Array.isArray(settings?.enabledModels) && settings.enabledModels.length > 0
      ? settings.enabledModels
      : preferredOrder
  );
  const chain = preferredOrder.filter(
    (m) => enabledSet.has(m) && !exhaustedModels.has(m)
  );
  if (!chain.length) {
    throw new QuotaExceededError("Không có model rảnh để chưng cất trí nhớ bộ truyện.");
  }

  const dailyExhausted = [];
  let lastError = null;

  const sendTextOnlyOnce = async (model, retriedCaps = new Set()) => {
    const isGemma = /^gemma-/i.test(model);
    const thinkMode = _modelThinkingMode.get(model) || "level_minimal";
    const useJsonMime = !_noJsonMimeModels.has(model);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const generationConfig = {
      temperature: 0.15,
      maxOutputTokens: isGemma ? 2400 : 2200
    };
    if (useJsonMime) generationConfig.responseMimeType = "application/json";
    if (thinkMode === "level_minimal") {
      generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
    } else if (thinkMode === "budget_zero" && !isGemma) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    if (retriedCaps.size === 0 && typeof onRequestAttempt === "function") {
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
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig
        })
      });
    } catch (fetchErr) {
      if (fetchErr?.name === "AbortError") {
        _modelCooldownUntil.set(modelRateKey(apiKey, model), Date.now() + 15000);
        const tErr = new TranslationError(`Model ${model} phản hồi quá chậm khi chưng cất trí nhớ (>25s).`);
        tErr.isTimeout = true;
        throw tErr;
      }
      throw fetchErr;
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    if (res.status === 400) {
      const isGlobalBadReq = /API_KEY_INVALID|API key not valid|location is not supported/i.test(text);
      if (isGlobalBadReq) {
        const gErr = new TranslationError(`Lỗi cấu hình API (${res.status}): ${text.slice(0, 240)}`);
        gErr.isGlobalBadRequest = true;
        throw gErr;
      }
      if (
        thinkMode === "level_minimal" &&
        !retriedCaps.has("thinkingConfig") &&
        /thinkingLevel|thinking_level|thinkingConfig|thinking_config/i.test(text)
      ) {
        _modelThinkingMode.set(model, isGemma ? "none" : "budget_zero");
        persistModelCapabilities();
        const nextCaps = new Set(retriedCaps);
        nextCaps.add("thinkingConfig");
        return sendTextOnlyOnce(model, nextCaps);
      }
      if (
        thinkMode === "budget_zero" &&
        !isGemma &&
        !retriedCaps.has("thinkingBudget") &&
        /thinkingBudget|thinking_budget|thinkingConfig|thinking_config/i.test(text)
      ) {
        _modelThinkingMode.set(model, "none");
        persistModelCapabilities();
        const nextCaps = new Set(retriedCaps);
        nextCaps.add("thinkingBudget");
        return sendTextOnlyOnce(model, nextCaps);
      }
      if (
        useJsonMime &&
        !retriedCaps.has("responseMimeType") &&
        /responseMimeType|response_mime_type|json.*mime|mime.*json/i.test(text)
      ) {
        _noJsonMimeModels.add(model);
        persistModelCapabilities();
        const nextCaps = new Set(retriedCaps);
        nextCaps.add("responseMimeType");
        return sendTextOnlyOnce(model, nextCaps);
      }
      throw new TranslationError(`Gemini text-only 400 (${model}): ${text.slice(0, 220)}`);
    }
    if (res.status === 404) {
      _modelCooldownUntil.set(modelRateKey(apiKey, model), Date.now() + 3600 * 1000);
      const err404 = new TranslationError(`Model ${model} không khả dụng trên project này (404).`);
      err404.isNotFound = true;
      throw err404;
    }
    if (!res.ok && (res.status === 429 || text.includes("RESOURCE_EXHAUSTED"))) {
      const metricMatch = text.match(/"quotaMetric"\s*:\s*"([^"]+)"/i);
      const idMatch = text.match(/"quotaId"\s*:\s*"([^"]+)"/i);
      const valueMatch = text.match(/"quotaValue"\s*:\s*"?(\d+)"?/i);
      const metricOrId = `${metricMatch ? metricMatch[1] : ""} ${idMatch ? idMatch[1] : ""}`.trim();
      const isZeroQuota =
        /\blimit:\s*0\b/i.test(text) || Boolean(valueMatch && valueMatch[1] === "0");
      const isDailyQuota = metricOrId
        ? /PerDay|Daily|\bRPD\b/i.test(metricOrId)
        : /PerDay|RequestsPerDay|TokensPerDay|generate_requests_per_model_per_day|\bRPD\b/i.test(text);
      const retrySec = isZeroQuota || isDailyQuota ? 3600 : parseRetrySeconds(text, res.headers?.get?.("Retry-After") || "");
      _modelCooldownUntil.set(modelRateKey(apiKey, model), Date.now() + retrySec * 1000);
      if (isZeroQuota || isDailyQuota) {
        dailyExhausted.push({
          model,
          reason: isZeroQuota ? "Quota 0/0 (không có gói miễn phí)" : `Chạm RPD Google${valueMatch ? ` (${valueMatch[1]}/ngày)` : ""}`
        });
      }
      throw new QuotaExceededError(`Model ${model} chạm giới hạn khi chưng cất trí nhớ.`);
    }
    if (!res.ok) {
      if (res.status === 503 || res.status === 500 || text.includes("UNAVAILABLE")) {
        _modelCooldownUntil.set(modelRateKey(apiKey, model), Date.now() + 30000);
      }
      throw new TranslationError(`Gemini text-only lỗi (${res.status}): ${text.slice(0, 180)}`);
    }

    const json = JSON.parse(text);
    const candidate = json?.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    const out = parts
      .filter((p) => p && !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n")
      .trim();

    const usage = json?.usageMetadata || {};
    const promptTokens = Number(usage.promptTokenCount || 0);
    const candidatesTokens = Number(usage.candidatesTokenCount || 0);
    const thoughtsTokens = Number(usage.thoughtsTokenCount || 0);
    const exactTotal = Number(usage.totalTokenCount || 0) || promptTokens + candidatesTokens + thoughtsTokens;
    const tokensUsed = exactTotal || Math.round((prompt.length + out.length) / 4);
    const usageMeta = {
      promptTokens,
      candidatesTokens,
      thoughtsTokens,
      totalTokens: tokensUsed,
      requests: typeof onRequestAttempt === "function" ? 0 : 1,
      isEstimated: !exactTotal
    };
    if (typeof onRawUsage === "function") {
      try {
        await onRawUsage({ model, usageMeta, tokensUsed });
      } catch {
        // non-fatal
      }
    }

    if (!out) {
      throw new TranslationError(`Model ${model} trả nội dung rỗng khi chưng cất trí nhớ.`);
    }
    // Verify JSON structure before returning
    extractJson(out);
    return { rawText: out, tokensUsed, usageMeta, usedModel: model };
  };

  for (const model of chain) {
    if (isModelCoolingDown(apiKey, model) || isModelNearRpmCap(apiKey, model)) continue;
    try {
      await paceModelRequest(apiKey, model);
      recordModelRequest(apiKey, model);
      return await sendTextOnlyOnce(model);
    } catch (err) {
      lastError = err;
      if (err?.isGlobalBadRequest) throw err;
    }
  }

  const finalErr = lastError || new QuotaExceededError("Không có model rảnh để chưng cất trí nhớ.");
  if (dailyExhausted.length) finalErr.dailyExhausted = dailyExhausted;
  throw finalErr;
}

export async function consolidateSeriesMemory({
  settings,
  seriesTitle,
  comicType = "manga",
  bible = {},
  glossary = [],
  recentLines = [],
  exhaustedModels = new Set(),
  onRawUsage = null,
  onRequestAttempt = null
}) {
  const topTerms = selectTopGlossary(glossary || [], 40)
    .map((g) => {
      const note = g.note ? `(${g.note.slice(0, 20)})` : "";
      const pin = g.pinned ? "[PIN]" : "";
      return `${g.source}=${g.target}${note}${pin}`;
    })
    .join("; ");
  const curSummary = String(bible?.worldSummary || bible?.setting || "").trim().slice(0, 260);
  const notes = Array.isArray(bible?.worldNotes) ? bible.worldNotes.slice(-6).join(" | ") : "";
  const corr = Array.isArray(bible?.corrections)
    ? bible.corrections
        .slice(-10)
        .map((c) => `${String(c.before || "").slice(0, 40)}→${String(c.after || "").slice(0, 40)}`)
        .join("; ")
    : "";
  const lines = Array.isArray(recentLines) ? recentLines.slice(-20).join(" / ") : "";

  const curPronouns = Array.isArray(bible?.pronounRules)
    ? bible.pronounRules.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 10).join("; ")
    : "";
  const curStyles = Array.isArray(bible?.styleExamples)
    ? bible.styleExamples.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 5).join(" | ")
    : "";

  const prompt = `Chưng cất trí nhớ dịch truyện "${String(seriesTitle || "").slice(0, 60)}" (${comicType}) thành hồ sơ ngắn để dịch nhanh & nhất quán hơn.
Tóm tắt cũ:${curSummary || "chưa có"}. Ghi chú:${notes || "không"}.
Xưng hô hiện có:${curPronouns || "chưa có"}.
Văn phong mẫu hiện có:${curStyles || "chưa có"}.
Từ điển hiện có:${topTerms || "chưa có"}.
Sửa tay của người dùng:${corr || "chưa có"}.
Câu thoại gần đây:${lines || "chưa có"}.
Yêu cầu:
- "worldSummary": tóm tắt nhân vật chính + bối cảnh + giọng truyện (<=240 ký tự).
- "pronounRules": gộp trùng, chuẩn hóa và giữ lại các quy tắc xưng hô cũ còn đúng (tối đa 8 quy tắc dạng "A->B: xưng/gọi").
- "styleExamples": giữ lại & bổ sung các câu tiếng Việt mẫu ngắn đúng giọng nhân vật (tối đa 5 câu).
- "cleanGlossary": chuẩn hóa tối đa 30 mục [["Gốc","Việt","note ngắn","kind"]], KHÔNG đổi nghĩa mục có [PIN].
CHỈ trả JSON: {"worldSummary":"...","pronounRules":["..."],"styleExamples":["..."],"cleanGlossary":[["Gốc","Việt","note","kind"]]}`;

  const result = await callGeminiTextOnly(
    settings,
    prompt,
    exhaustedModels,
    onRawUsage,
    onRequestAttempt
  );
  const parsed = extractJson(result.rawText);

  const worldSummary = String(parsed.worldSummary || "").trim().slice(0, 260);
  const pronounRules = Array.isArray(parsed.pronounRules)
    ? parsed.pronounRules.map((s) => String(s || "").trim().slice(0, 80)).filter(Boolean).slice(0, 10)
    : [];
  const styleExamples = Array.isArray(parsed.styleExamples)
    ? parsed.styleExamples.map((s) => String(s || "").trim().slice(0, 110)).filter(Boolean).slice(0, 5)
    : [];
  const cleanGlossary = Array.isArray(parsed.cleanGlossary)
    ? parsed.cleanGlossary
        .map((entry) => {
          if (Array.isArray(entry) && entry.length >= 2) {
            return [
              String(entry[0] || "").trim().slice(0, 80),
              String(entry[1] || "").trim().slice(0, 80),
              String(entry[2] || "").trim().slice(0, 60),
              String(entry[3] || "").trim().slice(0, 24)
            ];
          }
          return null;
        })
        .filter((e) => e && e[0] && e[1])
        .slice(0, 30)
    : [];

  return {
    consolidated: { worldSummary, pronounRules, styleExamples, cleanGlossary },
    usedModel: result.usedModel || "",
    tokensUsed: result.tokensUsed || 0,
    usageMeta: result.usageMeta || null
  };
}
