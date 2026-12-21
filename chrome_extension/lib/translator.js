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
  // Last-resort recovery when AI put an unescaped quote inside one bubble string
  const bubbles = [];
  const itemRe = /\{[^{}]*"box_2d"\s*:\s*\[([^\]]+)\][^{}]*"text_vi"\s*:\s*"([^"]*)"[^{}]*\}/g;
  let m;
  while ((m = itemRe.exec(rawText)) !== null) {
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
  return bubbles;
}

function extractJson(rawText) {
  let text = String(rawText || "").trim();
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

  // 3. Regex salvage individual bubbles (fixes unescaped quote inside one bubble)
  const salvaged = extractBubblesFallback(text);
  if (salvaged.length > 0) {
    return { bubbles: salvaged, context_summary: "", glossary_updates: [] };
  }

  throw new TranslationError("Không đọc được JSON hợp lệ từ phản hồi AI.");
}

const COMIC_TYPE_HINTS = {
  manga: "Manga Nhật (xưng hô tự nhiên kiểu Nhật: cậu/tớ, anh/em, tôi/cậu, senpai/đàn anh, giữ tên riêng Nhật)",
  manhwa: "Manhwa Hàn (văn phong hiện đại/thợ săn/học đường Hàn: anh/em, cậu/tôi, tiền bối, giữ tên Hàn/hệ thống)",
  manhua: "Manhua Trung (văn phong Trung/tu tiên/đô thị: ta/ngươi, huynh/đệ, sư huynh, bản tọa, giữ thuật ngữ tu luyện)",
  comic: "Comic Âu Mỹ (văn phong thoại tự nhiên, ngắn gọn, hiện đại)"
};

function buildAutoScanPrompt({ comicType, genre, readingOrder, sourceLang, glossary, prevContext, pageIndex, totalPages }) {
  // Cap glossary & context tightly to save input tokens
  const glossaryLines = (glossary || [])
    .filter((g) => g.source && g.target)
    .slice(-15)
    .map((g) => `${g.source}=>${g.target}`)
    .join("; ");

  const shortCtx = String(prevContext || "").slice(0, 140);
  const orderLabel = readingOrder === "RTL" ? "Phải→Trái" : "Trái→Phải";
  const typeHint = COMIC_TYPE_HINTS[comicType] || COMIC_TYPE_HINTS.manga;

  return `Dịch TOÀN BỘ lời thoại trong trang truyện tranh sang TIẾNG VIỆT (${typeHint}; thể loại: ${genre}; nguồn ${sourceLang}; đọc ${orderLabel}; trang ${pageIndex}/${totalPages}).
Ngữ cảnh trước: ${shortCtx || "Trang đầu"}.
Xưng hô/tên: ${glossaryLines || "Tự giữ nhất quán"}.

BẮT BUỘC:
1. 100% giá trị "text_vi" PHẢI ĐƯỢC DỊCH SANG TIẾNG VIỆT tự nhiên, giàu nghĩa, hợp ngữ cảnh truyện (KHÔNG dịch thô kệch từng chữ; tên chiêu thức dịch hay/gọn kiểu manga/game fantasy). TUYỆT ĐỐI KHÔNG chép lại nguyên văn tiếng nước ngoài vào "text_vi".
2. PHÁT HIỆN HẾT mọi bong bóng thoại, suy nghĩ, tên chiêu thức, khung thuyết minh, VÀ chữ dẫn truyện viết trên nền tranh/nền tối không viền.
3. BỎ QUA âm thanh SFX (clank, keng, clang, boom, bang, crack, swoosh, slash, thud, whoosh, tep, fidg, climb, mmngh, ドン, んっ, よじ, そわ, とっ, 두근, 콰앙, 철컹, 챙, 탁...), watermark/logo, trang credit/donate (Ko-fi, Patreon, Discord, Master/Servant, cảm ơn ủng hộ -> trả về "bubbles":[]).

Tọa độ box_2d = [ymin,xmin,ymax,xmax] thang 0..1000:
- CHỈ ôm sát khối chữ bên trong (từ ký tự ngoài cùng trái đến phải, trên đến dưới). TUYỆT ĐỐI KHÔNG bao trùm ra đường viền đen của bong bóng.
- Nếu 2 khối chữ nằm cạnh nhau trong khung nối/chữ L hoặc chia 2 cột riêng, BẮT BUỘC tách thành 2 phần tử bubbles riêng biệt (mỗi phần tử đúng 1 ô chữ).
style: "dialogue" | "action" | "skill" | "narration".
bg_type: "solid_bubble" | "action_overlay" | "narration_box".

Trả DUY NHẤT JSON (dùng dấu nháy đơn ' bên trong lời thoại thay vì dấu nháy kép "):
{"bubbles":[{"id":"1","box_2d":[y1,x1,y2,x2],"style":"dialogue","bg_type":"solid_bubble","text_vi":"..."}],"context_summary":"1 câu ngắn","glossary_updates":[]}`;
}

function normalizeBubbles(rawBubbles) {
  if (!Array.isArray(rawBubbles)) return [];
  const validStyles = new Set(["dialogue", "action", "skill", "narration"]);
  const validBg = new Set(["solid_bubble", "action_overlay", "narration_box"]);

  return rawBubbles
    .filter((b) => b && Array.isArray(b.box_2d) && b.box_2d.length === 4 && String(b.text_vi || "").trim())
    .map((b, idx) => {
      let [ymin, xmin, ymax, xmax] = b.box_2d.map((n) => Math.max(0, Math.min(1000, Number(n) || 0)));
      if (ymax < ymin) [ymin, ymax] = [ymax, ymin];
      if (xmax < xmin) [xmin, xmax] = [xmax, xmin];
      const style = validStyles.has(b.style) ? b.style : "dialogue";
      const bgType = validBg.has(b.bg_type)
        ? b.bg_type
        : style === "action"
          ? "action_overlay"
          : style === "narration"
            ? "narration_box"
            : "solid_bubble";
      return {
        id: String(b.id || `b${idx + 1}`),
        order: idx + 1,
        box_2d: [ymin, xmin, ymax, xmax],
        style,
        bg_type: bgType,
        text_orig: String(b.text_orig || "").trim(),
        text_vi: String(b.text_vi || "").trim(),
        uppercase: Boolean(b.uppercase || style === "action"),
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
  singleBubble = false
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
    result = await callOpenAI(settings, prompt, mimeType, base64Data);
  } else {
    result = await callGeminiWithRetryAndFallback(settings, prompt, mimeType, base64Data, preferredModel, exhaustedModels, singleBubble);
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
      usedModel: result.usedModel || ""
    };
  }

  return {
    bubbles: normalizeBubbles(parsed.bubbles),
    context_summary: String(parsed.context_summary || prevContext || "").trim(),
    glossary_updates: Array.isArray(parsed.glossary_updates) ? parsed.glossary_updates : [],
    tokensUsed: result.tokensUsed || 0,
    usedModel: result.usedModel || ""
  };
}

const FREE_MODEL_POOL = [
  "gemini-3.5-flash-lite",
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite"
];

// Per-model sliding 60s request history & cooldown timestamp
const _modelRequests = new Map();
const _modelCooldownUntil = new Map();

function buildModelChain(settings, preferredModel = "", exhaustedModels = new Set()) {
  const enabledList =
    Array.isArray(settings.enabledModels) && settings.enabledModels.length > 0
      ? settings.enabledModels
      : FREE_MODEL_POOL;

  const primary = (preferredModel || settings.geminiModel || enabledList[0]).trim();
  const rawFallbacks = String(settings.geminiFallbackModel || "")
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const seen = new Set();
  const chain = [];
  for (const m of [primary, ...enabledList, ...rawFallbacks]) {
    if (!m || seen.has(m)) continue;
    if (exhaustedModels.has(m)) continue;
    if (enabledList.length > 0 && !enabledList.includes(m)) continue;
    seen.add(m);
    chain.push(m);
  }
  return chain;
}

function getModelRpmCap(model) {
  // Based on Google AI Studio Free Tier limits
  if (model.includes("flash-lite")) return 14;
  return 5;
}

function isModelCoolingDown(model) {
  const until = _modelCooldownUntil.get(model) || 0;
  return Date.now() < until;
}

function recordModelRequest(model) {
  const now = Date.now();
  const list = (_modelRequests.get(model) || []).filter((t) => now - t < 61000);
  list.push(now);
  _modelRequests.set(model, list);
}

function isModelNearRpmCap(model) {
  const now = Date.now();
  const list = (_modelRequests.get(model) || []).filter((t) => now - t < 61000);
  _modelRequests.set(model, list);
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

async function callGeminiWithRetryAndFallback(settings, prompt, mimeType, base64Data, preferredModel = "", exhaustedModels = new Set(), singleBubble = false) {
  const apiKey = (settings.geminiApiKey || "").trim();
  if (!apiKey) {
    throw new TranslationError(
      "Chưa nhập Gemini API Key. Hãy bấm biểu tượng Extension để mở Hub và dán API Key miễn phí từ Google AI Studio."
    );
  }

  const chain = buildModelChain(settings, preferredModel, exhaustedModels);
  if (chain.length === 0) {
    throw new QuotaExceededError(
      "Tất cả model AI bạn bật đều đã hết hạn mức token hôm nay. Hãy bật thêm model trong tab 'AI & Hạn mức' hoặc chờ sang ngày mai."
    );
  }
  let lastError = null;

  // Pass 1: try every model that isn't cooling down or at RPM cap
  for (const model of chain) {
    if (isModelCoolingDown(model) || isModelNearRpmCap(model)) {
      continue;
    }
    try {
      recordModelRequest(model);
      return await callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble);
    } catch (err) {
      lastError = err;
      if (err instanceof QuotaExceededError) {
        const waitSec = err.retrySeconds || 65;
        _modelCooldownUntil.set(model, Date.now() + waitSec * 1000);
        continue; // Immediately rotate to next free model!
      }
      if (err?.isNotFound) {
        // Model ID not enabled on this project -> skip for 1 hour
        _modelCooldownUntil.set(model, Date.now() + 3600 * 1000);
        continue;
      }
      if (err?.isOverloaded) {
        // One quick retry on 503 before rotating to next model
        await sleep(2000);
        try {
          recordModelRequest(model);
          return await callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble);
        } catch (retryErr) {
          lastError = retryErr;
          _modelCooldownUntil.set(model, Date.now() + 30000);
          continue;
        }
      }
      throw err;
    }
  }

  // Pass 2: if all models are briefly cooling down, wait for the soonest one (up to 65s) and retry once
  let soonestModel = null;
  let soonestTime = Infinity;
  for (const model of chain) {
    const until = _modelCooldownUntil.get(model) || 0;
    if (until < soonestTime) {
      soonestTime = until;
      soonestModel = model;
    }
  }

  if (soonestModel && soonestTime - Date.now() <= 65000) {
    const waitMs = Math.max(1500, soonestTime - Date.now());
    await sleep(waitMs);
    recordModelRequest(soonestModel);
    return await callGeminiSingle(apiKey, soonestModel, prompt, mimeType, base64Data, singleBubble);
  }

  throw (
    lastError ||
    new QuotaExceededError(
      "Tất cả model miễn phí trong danh sách đều đã hết lượt/token tạm thời. Vui lòng nghỉ vài phút hoặc đợi sang ngày mai."
    )
  );
}

// Per-model learned thinking mode: "level_minimal" -> "budget_zero" -> "none"
const _modelThinkingMode = new Map();
const _noMediaResModels = new Set();

async function callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble = false) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const thinkMode = _modelThinkingMode.get(model) || "level_minimal";
  const useLowMedia = singleBubble && !_noMediaResModels.has(model);

  const generationConfig = {
    temperature: 0.2,
    responseMimeType: "application/json",
    maxOutputTokens: singleBubble ? 256 : 1024
  };
  if (thinkMode === "level_minimal") {
    // Gemini 3.x / 4.x uses thinkingLevel: "minimal" to stop burning 500-1000 hidden thought tokens!
    generationConfig.thinkingConfig = { thinkingLevel: "minimal" };
  } else if (thinkMode === "budget_zero") {
    // Gemini 2.5 uses thinkingBudget: 0
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  if (useLowMedia) {
    generationConfig.mediaResolution = "MEDIA_RESOLUTION_LOW";
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: base64Data } }
          ]
        }
      ],
      generationConfig
    })
  });

  const text = await res.text();
  if (res.status === 400) {
    if (useLowMedia && /mediaResolution/i.test(text)) {
      _noMediaResModels.add(model);
      return callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble);
    }
    if (thinkMode === "level_minimal") {
      _modelThinkingMode.set(model, "budget_zero");
      return callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble);
    }
    if (thinkMode === "budget_zero") {
      _modelThinkingMode.set(model, "none");
      return callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble);
    }
    if (useLowMedia) {
      _noMediaResModels.add(model);
      return callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble);
    }
  }
  if (res.status === 429 || text.includes("RESOURCE_EXHAUSTED")) {
    const isZeroQuota = /limit:\s*0\b|quota.*0\b/i.test(text);
    const err = new QuotaExceededError(
      isZeroQuota
        ? `Model ${model} không có quota miễn phí (0/0). Tự bỏ qua sang model khác...`
        : `Model ${model} đã chạm giới hạn miễn phí (429). Đang chuyển model dự phòng...`
    );
    // If a model has 0/0 free quota on this account, park it for 1 hour so it's never retried
    err.retrySeconds = isZeroQuota ? 3600 : parseRetrySeconds(text);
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
  const out = json?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!out) {
    throw new TranslationError("Gemini không trả về nội dung (có thể bị bộ lọc an toàn chặn trang này).");
  }
  const usage = json?.usageMetadata || {};
  const tokensUsed =
    Number(usage.totalTokenCount) ||
    Number(usage.promptTokenCount || 0) + Number(usage.candidatesTokenCount || 0) ||
    Math.round((prompt.length + out.length) / 4 + 258);

  return { rawText: out, tokensUsed, usedModel: model };
}

async function callOpenAI(settings, prompt, mimeType, base64Data) {
  const apiKey = (settings.openaiApiKey || "").trim();
  if (!apiKey) {
    throw new TranslationError("Chưa nhập OpenAI API Key trong Cài đặt.");
  }

  const baseUrl = (settings.openaiBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = settings.openaiModel || "gpt-4o-mini";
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
  const tokensUsed =
    Number(json?.usage?.total_tokens) ||
    Math.round((prompt.length + out.length) / 4 + 258);

  return { rawText: out, tokensUsed, usedModel: model };
}
