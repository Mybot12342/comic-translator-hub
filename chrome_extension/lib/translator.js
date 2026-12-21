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

function extractJson(rawText) {
  let text = String(rawText || "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  }
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (match) {
      return JSON.parse(match[0]);
    }
    throw new TranslationError("Không đọc được JSON hợp lệ từ phản hồi AI.");
  }
}

function buildAutoScanPrompt({ genre, readingOrder, sourceLang, glossary, prevContext, pageIndex, totalPages }) {
  // Cap glossary & context tightly to save input tokens
  const glossaryLines = (glossary || [])
    .filter((g) => g.source && g.target)
    .slice(-15)
    .map((g) => `${g.source}=>${g.target}`)
    .join("; ");

  const shortCtx = String(prevContext || "").slice(0, 140);
  const orderLabel = readingOrder === "RTL" ? "Phải→Trái" : "Trái→Phải";

  return `Dịch truyện tranh sang tiếng Việt (${genre}, ${sourceLang}, đọc ${orderLabel}, trang ${pageIndex}/${totalPages}).
Ngữ cảnh trước: ${shortCtx || "Trang đầu"}.
Xưng hô/tên: ${glossaryLines || "Tự giữ nhất quán"}.

CHỈ DỊCH: bong bóng thoại, suy nghĩ, tên chiêu thức, khung thuyết minh, VÀ chữ dẫn truyện viết trên nền tranh/nền tối không viền.
BỎ QUA TUYỆT ĐỐI:
- Mọi âm thanh SFX (clank, keng, clang, boom, bang, crack, swoosh, slash, thud, whoosh, climb, mmngh, ドン, んっ, よじ, 두근, 콰앙, 철컹, 챙, 탁...).
- Watermark, logo, chữ trang trí nền, trang credit/tuyển nhân sự/donate (nếu cả trang là credit thì trả "bubbles":[]).

Tọa độ \`box_2d\` = [ymin,xmin,ymax,xmax] thang 0..1000: BẮT BUỘC ôm trọn TOÀN BỘ khối chữ từ ký tự ngoài cùng trái đến phải, trên đến dưới bên trong bong bóng.
Phân loại \`style\`: "dialogue" | "action" | "skill" | "narration".
Phân loại \`bg_type\`: "solid_bubble" | "action_overlay" | "narration_box".

Trả DUY NHẤT JSON ngắn gọn (không lặp lại chữ gốc để tiết kiệm token):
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

export async function translateComicImage({
  settings,
  mimeType,
  base64Data,
  genre,
  readingOrder,
  sourceLang,
  glossary,
  prevContext,
  pageIndex = 1,
  totalPages = 1
}) {
  const prompt = buildAutoScanPrompt({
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
    result = await callGeminiWithRetryAndFallback(settings, prompt, mimeType, base64Data);
  }

  const parsed = extractJson(result.rawText);
  return {
    bubbles: normalizeBubbles(parsed.bubbles),
    context_summary: String(parsed.context_summary || prevContext || "").trim(),
    glossary_updates: Array.isArray(parsed.glossary_updates) ? parsed.glossary_updates : [],
    tokensUsed: result.tokensUsed || 0,
    usedModel: result.usedModel || ""
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Sliding 60-second window to stay comfortably under Gemini Free Tier 15 RPM
const _recentRequestTimestamps = [];
const MAX_RPM_WINDOW = 13;

async function paceForRpmLimit() {
  const now = Date.now();
  while (_recentRequestTimestamps.length && now - _recentRequestTimestamps[0] > 61000) {
    _recentRequestTimestamps.shift();
  }
  if (_recentRequestTimestamps.length >= MAX_RPM_WINDOW) {
    const waitMs = Math.max(1500, 61500 - (now - _recentRequestTimestamps[0]));
    await sleep(waitMs);
    const after = Date.now();
    while (_recentRequestTimestamps.length && after - _recentRequestTimestamps[0] > 61000) {
      _recentRequestTimestamps.shift();
    }
  }
  _recentRequestTimestamps.push(Date.now());
}

function parseRetrySeconds(rawText) {
  const m = String(rawText || "").match(/retry\s+in\s+(\d+(?:\.\d+)?)s/i) ||
    String(rawText || "").match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  if (m) {
    return Math.min(65, Math.max(5, Math.ceil(parseFloat(m[1])) + 1));
  }
  return 20;
}

async function callGeminiWithRetryAndFallback(settings, prompt, mimeType, base64Data) {
  const apiKey = (settings.geminiApiKey || "").trim();
  if (!apiKey) {
    throw new TranslationError(
      "Chưa nhập Gemini API Key. Hãy bấm biểu tượng Extension để mở Hub và dán API Key miễn phí từ Google AI Studio."
    );
  }

  const primary = (settings.geminiModel || "gemini-3.5-flash-lite").trim();
  const fallback = (settings.geminiFallbackModel || "gemini-3.1-flash-lite").trim();
  const modelsToTry = [primary];
  if (fallback && fallback !== primary) {
    modelsToTry.push(fallback);
  }

  const retryDelays = [2500, 5000, 8000];
  let lastError = null;

  for (const model of modelsToTry) {
    let rateLimitRetries = 0;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        await paceForRpmLimit();
        return await callGeminiSingle(apiKey, model, prompt, mimeType, base64Data);
      } catch (err) {
        lastError = err;
        if (err instanceof QuotaExceededError) {
          // If it's a per-minute (RPM) spike, auto-wait and retry up to 2 times before switching/giving up
          if (rateLimitRetries < 2) {
            rateLimitRetries++;
            const waitSec = err.retrySeconds || 20;
            await sleep(waitSec * 1000);
            attempt = Math.max(0, attempt - 1);
            continue;
          }
          // Try fallback model if available
          break;
        }
        const isOverloaded = Boolean(err?.isOverloaded);
        if (!isOverloaded) {
          throw err;
        }
        if (attempt < retryDelays.length) {
          await sleep(retryDelays[attempt]);
        }
      }
    }
  }

  throw lastError || new TranslationError("Máy chủ Gemini đang quá tải. Vui lòng thử lại sau ít phút.");
}

async function callGeminiSingle(apiKey, model, prompt, mimeType, base64Data) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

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
      generationConfig: {
        temperature: 0.25,
        responseMimeType: "application/json"
      }
    })
  });

  const text = await res.text();
  if (res.status === 429 || text.includes("RESOURCE_EXHAUSTED")) {
    const err = new QuotaExceededError(
      "Đã chạm giới hạn tốc độ (15 lượt/phút) hoặc hạn mức ngày của Gemini miễn phí (429). Đợi 1 phút rồi bấm quét tiếp — không cần bật thanh toán."
    );
    err.retrySeconds = parseRetrySeconds(text);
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
