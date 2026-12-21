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
  const glossaryLines = (glossary || [])
    .filter((g) => g.source && g.target)
    .map((g) => `- ${g.source} => ${g.target}${g.note ? ` (${g.note})` : ""}`)
    .join("\n");

  const orderLabel =
    readingOrder === "RTL"
      ? "Phải sang Trái, Trên xuống Dưới (Manga Nhật)"
      : "Trái sang Phải, Trên xuống Dưới (Manhwa / Manhua / Comic)";

  return `Bạn là chuyên gia scanlation & dịch giả truyện tranh chuyên nghiệp sang tiếng Việt.
Hãy QUÉT TOÀN BỘ trang truyện này (Trang ${pageIndex}/${totalPages}) để:
1. TỰ ĐỘNG PHÁT HIỆN MỌI KHUNG THOẠI và CHỮ NỔI NGOÀI KHUNG có chứa lời thoại, suy nghĩ, thuyết minh hoặc tên chiêu thức (bỏ qua watermark web nhỏ ở mép ảnh và chữ SFX quá nhỏ không mang nghĩa thoại).
2. DỊCH TOÀN BỘ SANG TIẾNG VIỆT ĐÚNG NGỮ CẢNH theo mạch truyện xuyên suốt cả chapter.

Thông tin ngữ cảnh:
- Thể loại / Văn phong: ${genre}
- Ngôn ngữ gốc: ${sourceLang}
- Thứ tự đọc: ${orderLabel}
- Ngữ cảnh các trang trước: ${prevContext || "(Trang đầu của chapter)"}
- Bảng thuật ngữ & xưng hô bắt buộc:
${glossaryLines || "(Tự xác định theo ngữ cảnh và giữ nhất quán)"}

Phân loại PHONG CÁCH CHỮ (\`style\`) thật chính xác để app đồng bộ font với khung tranh:
- "skill": Tên chiêu thức, kỹ năng, phép thuật, câu niệm chú hoặc thoại mang tính fantasy/nghi lễ (thường nằm trong khung sáng/bầu dục, chữ kiểu serif/calligraphy).
- "action": Tiếng hét, cảm thán mạnh, câu thoại hành động khẩn cấp, hoặc chữ lớn đậm nghiêng nằm trực tiếp trên nền tranh / đường tốc độ (speedline).
- "narration": Khung thuyết minh hình chữ nhật hoặc lời dẫn chuyện.
- "dialogue": Lời thoại, suy nghĩ thông thường trong bong bóng thoại.

Phân loại KIỂU NỀN (\`bg_type\`):
- "solid_bubble": Chữ nằm trong bong bóng thoại nền đơn sắc (trắng, kem, xám, đen).
- "action_overlay": Chữ nằm đè trực tiếp lên nét vẽ, nền tối hoặc đường tốc độ (không có bong bóng trắng kín).
- "narration_box": Chữ nằm trong khung chữ nhật / khung vuông.

Yêu cầu tọa độ \`box_2d\`:
- Dùng hệ tọa độ chuẩn hóa \`[ymin, xmin, ymax, xmax]\` theo thang \`0\` đến \`1000\` (bao gọn phần CHỮ bên trong bong bóng thoại, không trùm ra ngoài viền đen của bong bóng).
- Sắp xếp danh sách \`bubbles\` theo đúng thứ tự đọc (${orderLabel}).
- Bản dịch tiếng Việt phải tự nhiên, ngắn gọn, đúng xưng hô nhân vật, không dịch cứng kiểu Google Translate.

Trả về DUY NHẤT một JSON hợp lệ theo cấu trúc:
{
  "bubbles": [
    {
      "id": "b1",
      "box_2d": [100, 200, 220, 380],
      "style": "dialogue",
      "bg_type": "solid_bubble",
      "text_orig": "chữ gốc",
      "text_vi": "bản dịch tiếng Việt",
      "uppercase": false
    }
  ],
  "context_summary": "Tóm tắt ngắn 1-2 câu diễn biến và cách xưng hô giữa các nhân vật ở trang này để trang sau tiếp nối",
  "glossary_updates": [
    {"source": "tên nhân vật/chiêu thức gốc", "target": "tên tiếng Việt thống nhất", "note": "xưng hô hoặc vai trò"}
  ]
}
Nếu trang không có chữ cần dịch (tranh bìa/tranh hành động không thoại), trả về \`"bubbles": []\`.`;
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

  let rawText = "";
  if (settings.provider === "openai") {
    rawText = await callOpenAI(settings, prompt, mimeType, base64Data);
  } else {
    rawText = await callGemini(settings, prompt, mimeType, base64Data);
  }

  const parsed = extractJson(rawText);
  return {
    bubbles: normalizeBubbles(parsed.bubbles),
    context_summary: String(parsed.context_summary || prevContext || "").trim(),
    glossary_updates: Array.isArray(parsed.glossary_updates) ? parsed.glossary_updates : []
  };
}

async function callGemini(settings, prompt, mimeType, base64Data) {
  const apiKey = (settings.geminiApiKey || "").trim();
  if (!apiKey) {
    throw new TranslationError(
      "Chưa nhập Gemini API Key. Hãy bấm biểu tượng Extension để mở Hub và dán API Key miễn phí từ Google AI Studio."
    );
  }

  const model = (settings.geminiModel || "gemini-2.5-flash").trim();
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
    throw new QuotaExceededError(
      "Đã chạm giới hạn miễn phí của Gemini API (429 / RESOURCE_EXHAUSTED). Hãy nghỉ vài phút hoặc đợi sang ngày mai — không bật thanh toán nếu bạn chỉ muốn dùng miễn phí."
    );
  }
  if (!res.ok) {
    throw new TranslationError(`Gemini API lỗi (${res.status}): ${text.slice(0, 260)}`);
  }

  const json = JSON.parse(text);
  const out = json?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!out) {
    throw new TranslationError("Gemini không trả về nội dung (có thể bị bộ lọc an toàn chặn trang này).");
  }
  return out;
}

async function callOpenAI(settings, prompt, mimeType, base64Data) {
  const apiKey = (settings.openaiApiKey || "").trim();
  if (!apiKey) {
    throw new TranslationError("Chưa nhập OpenAI API Key trong Cài đặt.");
  }

  const baseUrl = (settings.openaiBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: settings.openaiModel || "gpt-4o-mini",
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
  return out;
}
