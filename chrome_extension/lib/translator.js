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
  // Last-resort recovery for both compact ("r"/"t") and full ("box_2d"/"text_vi") keys in any key order
  const bubbles = [];
  const objRe = /\{[^{}]+\}/g;
  let m;
  while ((m = objRe.exec(rawText)) !== null) {
    const chunk = m[0];
    const fullBox = chunk.match(/"box_2d"\s*:\s*\[([^\]]+)\]/);
    const fullTxt = chunk.match(/"text_vi"\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (fullBox && fullTxt) {
      const coords = fullBox[1].split(",").map((n) => Number(n.trim()));
      const txt = String(fullTxt[1] || "").replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
      if (coords.length === 4 && coords.every((n) => Number.isFinite(n)) && txt) {
        const styleMatch = chunk.match(/"style"\s*:\s*"([^"]+)"/);
        const bgMatch = chunk.match(/"bg_type"\s*:\s*"([^"]+)"/);
        bubbles.push({
          id: `rec_${bubbles.length + 1}`,
          box_2d: coords,
          style: styleMatch ? styleMatch[1] : "dialogue",
          bg_type: bgMatch ? bgMatch[1] : "solid_bubble",
          text_vi: txt
        });
        continue;
      }
    }
    const shortBox = chunk.match(/"r"\s*:\s*\[([^\]]+)\]/);
    const shortTxt = chunk.match(/"t"\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (shortBox && shortTxt) {
      const coords = shortBox[1].split(",").map((n) => Number(n.trim()));
      const txt = String(shortTxt[1] || "").replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
      if (coords.length === 4 && coords.every((n) => Number.isFinite(n)) && txt) {
        const sMatch = chunk.match(/"s"\s*:\s*"([^"]+)"/);
        const gMatch = chunk.match(/"g"\s*:\s*"([^"]+)"/);
        bubbles.push({
          id: `rec_${bubbles.length + 1}`,
          r: coords,
          s: sMatch ? sMatch[1] : "d",
          g: gMatch ? gMatch[1] : "s",
          t: txt
        });
      }
    }
  }
  // Compact Fast Mode tuple recovery: [y1,x1,y2,x2,"text","s"?,"g"?]
  const tupleRe = /\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*"((?:\\.|[^"\\])*)"(?:\s*,\s*"([^"]*)")?(?:\s*,\s*"([^"]*)")?\s*\]/g;
  while ((m = tupleRe.exec(rawText)) !== null) {
    const coords = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (!coords.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)) continue;
    const txt = String(m[5] || "").replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
    if (!txt) continue;
    const tuple = [...coords, txt];
    if (m[6]) tuple.push(m[6]);
    if (m[7]) tuple.push(m[7]);
    bubbles.push(tuple);
  }
  // Set-of-Mark slot tuple recovery: [slotId,"text","s"?,"g"?]
  const somRe = /\[\s*(\d{1,2})\s*,\s*"((?:\\.|[^"\\])*)"(?:\s*,\s*"([^"]*)")?(?:\s*,\s*"([^"]*)")?\s*\]/g;
  while ((m = somRe.exec(rawText)) !== null) {
    const slotId = Number(m[1]);
    if (!Number.isInteger(slotId) || slotId < 1 || slotId > 40) continue;
    const txt = String(m[2] || "").replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
    if (!txt) continue;
    const tuple = [slotId, txt];
    if (m[3]) tuple.push(m[3]);
    if (m[4]) tuple.push(m[4]);
    bubbles.push(tuple);
  }
  return bubbles;
}

function resolveRawBubbleArray(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return null;
  if (Array.isArray(parsed.b)) return parsed.b;
  if (Array.isArray(parsed.bubbles)) return parsed.bubbles;
  if (Array.isArray(parsed.regions)) return parsed.regions;
  if (Array.isArray(parsed.items)) return parsed.items;
  if (Array.isArray(parsed.dialogues)) return parsed.dialogues;
  return null;
}

function extractJsonWithMeta(rawText) {
  let text = String(rawText || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  }

  // 1. Direct parse
  try {
    return { parsed: JSON.parse(text), salvaged: false };
  } catch {
    // continue
  }

  // 2. Balanced first JSON object (fixes "Unexpected non-whitespace character after JSON")
  const balanced = extractBalancedJson(text);
  if (balanced) {
    try {
      return { parsed: JSON.parse(balanced), salvaged: false };
    } catch {
      // continue
    }
    try {
      return { parsed: JSON.parse(repairLooseJson(balanced)), salvaged: false };
    } catch {
      // continue
    }
  }

  // 3. Regex salvage individual bubbles (fixes unescaped quote or truncated closing braces)
  const salvaged = extractBubblesFallback(text);
  if (salvaged.length > 0) {
    return { parsed: { bubbles: salvaged, context_summary: "", glossary_updates: [] }, salvaged: true };
  }

  // 4. Single-bubble partial JSON recovery
  const singleMatch = text.match(/"(?:text_vi|t)"\s*:\s*"((?:\\.|[^"\\])+)"/);
  if (singleMatch && singleMatch[1].trim()) {
    const cleaned = singleMatch[1].replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
    if (cleaned) {
      return { parsed: { text_vi: cleaned, style: "dialogue", bg_type: "solid_bubble" }, salvaged: true };
    }
  }

  const err = new TranslationError("Không đọc được JSON hợp lệ từ phản hồi AI.");
  err.isEmptyOrBadJson = true;
  err.parseFailed = true;
  throw err;
}

function extractJson(rawText) {
  return extractJsonWithMeta(rawText).parsed;
}

const COMIC_PRONOUN_ANCHORS = {
  manga: "Nhật: cậu/tớ, anh/em, tôi/cậu, senpai/đàn anh, giữ tên Nhật",
  "4koma": "Nhật: cậu/tớ, anh/em, tôi/cậu, senpai/đàn anh, giữ tên Nhật",
  manhwa: "Hàn: anh/em, cậu/tôi, tiền bối, hệ thống, giữ tên Hàn",
  manhua: "Trung: ta/ngươi, huynh/đệ, sư huynh, bản tọa, giữ từ tu luyện",
  comic: "Âu Mỹ: tự nhiên, ngắn gọn, hiện đại"
};

const MANGA_FAST_SKILL = `Bạn là biên dịch viên MANGA sang tiếng Việt tự nhiên, gọn, khớp bóng thoại.
- Giữ đúng xưng hô Nhật (cậu/tớ, anh/em, tôi/cậu, senpai) theo GLOSSARY/Hồ sơ truyện; cảm xúc theo viền bóng (thường/suy nghĩ/hét/nền đen).
- Không bỏ sót câu thoại ngắn hay bảng cầm tay nền tối có chữ rõ; mỗi câu tự do = đúng 1 mục.
- Đặt r=[y1,x1,y2,x2] ôm sát cụm chữ gốc trong bóng, tách riêng từng thùy bóng đôi số 8.
- CHỈ trả JSON đúng định dạng yêu cầu, không giải thích.`;

const MANGA_TRANSLATION_SKILL = `Bạn là biên dịch viên MANGA (truyện tranh Nhật Bản, mọi thể loại, gồm cả 4-koma) sang tiếng Việt tự nhiên, sát nghĩa và vừa khít bóng thoại.

1. THÍCH ỨNG VĂN PHONG THEO THỂ LOẠI (ưu tiên Hồ sơ truyện/[TONE], nếu chưa có thì suy từ nét vẽ & ngữ cảnh trang):
- Hành động / Shonen / Thể thao: nhiệt huyết, câu gọn giàu nhịp độ, từ ngữ bốc và dứt khoát.
- Fantasy / Isekai / Cổ trang Nhật: giữ đúng danh xưng, cấp bậc, thuật ngữ thế giới (guild, phép, chiêu thức); cân bằng Hán-Việt hoặc thuần Việt nhất quán theo GLOSSARY.
- Hài hước / Đời thường (Slice of Life): khẩu ngữ trẻ trung, linh hoạt, giữ đúng nhịp cà khịa/tấu hài.
- Tình cảm / Shoujo / Học đường: mềm mại, tinh tế, giữ sắc thái ngại ngùng/trêu chọc qua trợ từ tự nhiên.
- Kinh dị / Trinh thám / Seinen: giọng lạnh, sắc, căng thẳng hoặc lý trí; giữ nguyên sự úp mở, tránh giải thích thừa.
- Sci-fi / Mecha: gọn, chính xác, thuật ngữ kỹ thuật nhất quán.

2. ĐỌC BỐI CẢNH, VIỀN BÓNG THOẠI & BIỂU CẢM:
- Bầu dục/tròn trơn: nói bình thường.
- Bóng nối đôi, ba: giữ nhịp ngắt bằng "..." giữa 2-3 bóng.
- Đuôi quay vào trong: thoại ngoài khung, giữ trung tính nếu chưa rõ người nói.
- Viền nét đứt: thì thầm, giọng nhẹ/kín đáo.
- Đám mây/chấm tròn: suy nghĩ nội tâm hoặc nói vui vẻ.
- Gợn sóng/tan chảy/méo: sợ hãi, hoảng loạn, u ám, buồn bã hoặc suy yếu.
- Gai nhỏ: khó chịu/gắt nhẹ; gai dày/bùng nổ: hét, giận dữ hoặc kịch tính.
- Vuông cứng: nghiêm nghị, lạnh, robot hoặc học thuật.
- Đuôi ziczac: giọng qua loa/điện thoại/radio.
- Nền đen chữ trắng: u ám, rùng rợn, tà ác/nguyền rủa.
- Kết hợp ký hiệu cạnh đầu (!, !?, gân giận #, mồ hôi, vạch đen |||, thở phì) để chốt sắc thái.

3. VĂN PHONG THEO 5 TÌNH HUỐNG:
- Nói chuyện bình thường: khẩu ngữ Việt tự nhiên, gọn; giữ đúng xưng hô và sắc thái kính ngữ Nhật (-san/-kun/-chan/-sama/-senpai) theo GLOSSARY/Hồ sơ truyện.
- Đánh nhau / đối đầu: câu cực ngắn, dứt khoát, động từ mạnh (vd: "Né mau!", "Chậm quá!", "Lên đi!").
- Suy nghĩ / nội tâm: nhịp chậm, độc thoại tự nhiên ("Khoan đã...", "Không thể nào...", "Chẳng lẽ...").
- Tiếng hét / gào thét: bùng nổ đúng cảm xúc (sợ/giận/đau), viết hoa hoặc kéo nhẹ nguyên âm tối đa 3–4 ký tự, dùng ! hoặc ?! (vd: "KHÔNGGG!", "CHẾT ĐI!", "CÁI GÌ?!").
- Tung chiêu / tên kỹ năng: oai, súc tích, nhất quán tuyệt đối theo GLOSSARY (ưu tiên Hán-Việt ngắn gọn hoặc tên gốc tùy phong cách bộ truyện).

4. QUY TẮC RIÊNG KHI GẶP TRANG 4-KOMA (4 ô dọc):
- Đọc cột phải trước → cột trái sau; mỗi cột từ ô trên xuống ô dưới (1→2→3→4), không trộn thoại giữa 2 cột.
- Câu chốt (punchline) ô 4 phải gọn, bất ngờ, giữ nguyên chất hài; chữ nền/ghi chú nhỏ dịch cực ngắn để vừa khung hẹp.

5. ĐẦU RA:
- Không bỏ sót câu thoại ngắn/tiếng cười/chú thích viết tay trong bóng (vd: "HEHE!", "Like this!"), đặt r=[y1,x1,y2,x2] ôm đúng LÒNG TRẮNG bong bóng chứa chữ (không lệch sang khoảng trắng cạnh nhân vật).
- Với chữ độc thoại không viền (open text trên nền trắng/halftone/tóc đen): mỗi câu = ĐÚNG 1 phần tử trong b; TUYỆT ĐỐI không lặp lại hoặc cắt 1 câu thành nhiều hộp rời, đặt r ôm sát cụm chữ gốc (không kéo rộng sang mặt/người nhân vật).
- Không tự bịa ý, không thêm giải thích hay markdown ngoài JSON.
- Giữ nguyên định dạng JSON mà extension yêu cầu.`;

const MANHWA_TRANSLATION_SKILL = `Bạn là biên dịch viên MANHWA (truyện tranh màu Hàn Quốc / webtoon, đọc trái → phải, trên → dưới, mọi thể loại) sang tiếng Việt tự nhiên, sát nghĩa và khớp bóng thoại.

1. QUY TRÌNH ĐỌC 2 BƯỚC (BÓNG THOẠI TRƯỚC → MÔI TRƯỜNG SAU):
- Bước 1: Định vị chính xác toàn bộ bong bóng thoại, hộp dẫn chuyện, bảng hệ thống (System Window) và chữ nổi/SFX có nghĩa trong ảnh. Tuyệt đối KHÔNG tả cảnh hay trả lời "không có nội dung".
- Bước 2: Sau khi xác định vùng chữ, đối chiếu biểu cảm khuôn mặt, ánh sáng/màu sắc, hành động, đạo cụ và môi trường xung quanh bóng thoại để chọn từ vựng, giọng điệu và thuật ngữ chuẩn ngữ cảnh (vd: công trình/kiến trúc/điền trang/thuế, hầm ngục/chiến đấu, quý tộc/cung đình, võ lâm/murim, tình cảm/đời thường...).

2. NHẬN DIỆN CẢM XÚC QUA MÀU SẮC & HÌNH DẠNG BÓNG (WEBTOON MÀU):
- Bóng trắng tròn/bầu dục: thoại thường, khẩu ngữ tự nhiên.
- Bóng hồng nhạt / màu pastel / viền hoa / nét lung linh: ngại ngùng, rung động, ngọt ngào hoặc trêu chọc tình cảm.
- Bóng đen / viền đậm / nền đỏ-tối: uy áp, sát ý, ác nhân, ghen tuông, giận dữ hoặc tấu hài biến dạng cực lố.
- Bóng gai nhọn / nổ: hét, sốc, đánh nhau, tung chiêu (câu cực ngắn, dứt khoát, dùng !/?!).
- Bóng mờ / viền nét đứt / bán trong suốt / gradient: suy nghĩ nội tâm, thì thầm, hồi ức hoặc nỗi buồn/ngập ngừng.
- Hộp chữ nhật phát sáng (xanh/vàng/tím/đen): bảng Hệ thống/thông báo/chỉ số — dịch súc tích, chuẩn thuật ngữ game/trạng thái.
- Chữ nổi không viền trên nền màu: SFX, lẩm bẩm hoặc câu cà khịa nhanh.

3. THÍCH ỨNG THỂ LOẠI & NGỮ KHÍ HÀN:
- Phân biệt rõ kính ngữ (존댓말: ạ, ngài, tôi, anh/chị, thưa...) và thân mật (반말: tao/mày, cậu/tớ, anh/em, ngươi/ta) theo quan hệ nhân vật & GLOSSARY.
- Lãng mạn / Tình cảm (Romance / Drama): giọng mềm mại, tinh tế, giàu cảm xúc ngầm; chú trọng bước chuyển xưng hô khi quan hệ thân hơn (tôi/cô → anh/em, cậu/tớ); giữ sự ngập ngừng ("...", trợ từ nhé/đấy/à/đâu), nét trêu ghẹo/ngượng ngùng hoặc đau lòng tự nhiên — tránh sến cứng hay dịch máy móc.
- Hài hước / Xây dựng / Kinh doanh / Phá cách: khẩu ngữ trẻ trung, lầy lội đúng nhịp cà khịa & biểu cảm lố; thuật ngữ kinh tế/kỹ thuật/lãnh địa tự nhiên, dễ hiểu.
- Hành động / Hunter / Hồi quy: nhịp nhanh, dứt khoát; tên kỹ năng, hạng/cấp bậc nhất quán theo GLOSSARY.
- Fantasy / Quý tộc / Rofan: trang nhã, chuẩn danh xưng (Công tước, Bá tước, Lãnh chúa, Tiểu thư...), mềm mại tinh tế trong cảnh tình cảm.
- Murim / Võ lâm: ưu tiên Hán-Việt chuẩn, sắc sảo (bổn tọa, tiền bối, đại hiệp, nội công, chiêu thức).
- Đời thường / Học đường / Hiện đại: tự nhiên như khẩu ngữ Việt, lược từ đệm thừa.

4. VĂN PHONG 5 TÌNH HUỐNG:
- Bình thường: gọn, tự nhiên, vừa bóng thoại.
- Đánh nhau: câu ngắn, động từ mạnh ("Né mau!", "Chậm quá!", "Chết này!").
- Suy nghĩ: độc thoại mềm/gọn ("Khoan đã...", "Không ổn rồi...", "Chẳng lẽ...").
- Tiếng hét: bùng nổ vừa phải (viết hoa/kéo nguyên âm tối đa 3–4 ký tự, vd: "KHÔNGGG!", "CÁI GÌ?!").
- Tung chiêu / System: oai, súc tích, nhất quán tuyệt đối theo GLOSSARY.

5. ĐẦU RA:
- Không tự bịa ý, không thêm giải thích hay markdown ngoài JSON.
- Giữ nguyên định dạng JSON mà extension yêu cầu.`;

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
  singleColumn4Koma = false,
  seriesProfile = "",
  worldSummary = "",
  pronounRules = [],
  corrections = [],
  styleExamples = [],
  somSlots = [],
  patchMissedOnly = false
}) {
  const validSomSlots = Array.isArray(somSlots)
    ? somSlots.filter((s) => s && Number.isInteger(Number(s.id)) && Array.isArray(s.box_2d) && s.box_2d.length === 4)
    : [];
  const glossaryLines = selectTopGlossary(glossary || [], fastMode ? 15 : 30)
    .map((g) => {
      if (fastMode) return `${g.source}=${g.target}`;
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
  const isMangaSkillActive = typeKey === "manga" || typeKey === "4koma";
  const yonkomaRule = singleColumn4Koma
    ? `\nẢnh này là 1 cột dọc 4-koma gồm 4 khung (1→4 từ trên xuống). Dịch đủ mọi bong bóng; giữ mỗi bóng hẹp là 1 phần tử riêng trong "b", không bỏ sót/gộp.`
    : isMangaSkillActive && typeKey === "4koma"
      ? `\nÁp dụng mục 4 (4-koma); giữ mỗi bóng thoại hẹp/kéo dài là 1 phần tử riêng trong "b", dịch gọn.`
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
    ? pronounRules.map((r) => String(r || "").trim()).filter(Boolean).slice(0, fastMode ? 4 : 8)
    : [];
  if (pRules.length) {
    extraLines.push(`Xưng hô:${pRules.join("; ").slice(0, fastMode ? 140 : 260)}`);
  }
  const corrPairs = Array.isArray(corrections)
    ? corrections
        .filter((c) => c && c.before && c.after)
        .slice(fastMode ? -2 : -4)
        .map((c) => {
          const b = String(c.before).trim().slice(0, fastMode ? 40 : 60);
          const a = String(c.after).trim().slice(0, fastMode ? 40 : 60);
          return b && a && b.toLowerCase() !== a.toLowerCase() ? `${b}→${a}` : "";
        })
        .filter(Boolean)
    : [];
  if (corrPairs.length) {
    extraLines.push(`Tránh lỗi cũ:${corrPairs.join("; ").slice(0, fastMode ? 160 : 360)}`);
  }
  const extraBlock = extraLines.length ? `\n${extraLines.join("\n")}` : "";

  if (patchMissedOnly && validSomSlots.length > 0) {
    const slotIds = validSomSlots.map((s) => s.id).join(", ");
    return `Dịch bù các bong bóng bị sót trong trang ${typeKey} (${orderLabel}, p${pageIndex}/${totalPages}) sang TIẾNG VIỆT tự nhiên, sát nghĩa (${pronounHint}; cấm giữ tiếng Anh gốc).
Từ điển:${glossaryLines || "nhất quán"}.${extraBlock}
CHỈ dịch ĐÚNG ${validSomSlots.length} bong bóng có viền đỏ đánh số [${slotIds}] trên ảnh. BỎ QUA mọi bóng khác và SFX rác (*crack, zzzz, brrrr, slam...).
CHỈ trả JSON: {"b":[[số_bóng,"lời dịch tiếng Việt"]]} (nếu 1 bóng có nhãn số k không chứa chữ thoại thật thì bỏ qua số k đó).`;
  }

  const somRule = validSomSlots.length > 0
    ? `\nNHÃN SỐ BÓNG (Set-of-Mark): Ảnh đã gắn sẵn nhãn số màu đỏ [1]..[${validSomSlots.length}] ở mép các bong bóng thoại trắng. Với mỗi bóng đã đánh số k có lời thoại, ƯU TIÊN TRẢ DẠNG [k,"lời dịch"] (thêm "s" nếu hét/chiêu) để khớp 100% đúng bóng (không cần tự đoán r!). Với bóng hở/chữ tự do/khung vuông CHƯA có nhãn số, trả [y1,x1,y2,x2,"lời dịch",s?,g?] bình thường.`
    : "";
  const antiLeakAndCoordRule =
    `QUY TẮC BẮT BUỘC: CHỈ dịch chữ thực sự nhìn thấy TRONG ẢNH TRANG NÀY; Bối cảnh/Hồ sơ/Xưng hô/Từ điển CHỈ tham khảo đại từ & thuật ngữ, TUYỆT ĐỐI KHÔNG lặp lại hay dịch lại lời thoại từ trang trước.\n` +
    `Nối từ gạch nối cuối dòng (SUBTE-RRÁNEOS→SUBTERRÁNEOS). Dịch đủ thoại chính trong bong bóng, khung dẫn truyện VÀ cả bảng cầm tay/biển chữ nền tối có câu thoại rõ nghĩa; BỎ QUA chữ nền siêu nhỏ, SFX thuần tiếng động/ngủ (*crack, zzzz, brrrr, slam, rattling, SHOCK, VRRR, BAM, PLAP, SHAKE), dấu câu lẻ, credit/Ko-fi.\n` +
    `r=[ymin,xmin,ymax,xmax] (thang 0..1000) PHẢI bám sát cụm chữ gốc của đúng bóng đó (tuyệt đối không mượn tọa độ bóng liền kề hay khoảng trống). Bóng dính đôi/ba hình số 8 (2 thùy nối nhau) PHẢI tách mỗi thùy thành 1 phần tử riêng với tọa độ r độc lập (thứ tự ${orderLabel}). Hộp chữ nhật (g:"n") và bóng bầu dục (g:"s") là 2 vùng riêng, không đặt trùng r lên nhau.${somRule}`;

  if (fastMode) {
    const profileLine = dedupeProfileParts([cleanWorld, cleanProfile]).join(" | ").slice(0, 260) || shortCtx || "theo bộ";
    const sampleItem = validSomSlots.length > 0 ? `[1,"..."] hoặc [y1,x1,y2,x2,"..."]` : `[y1,x1,y2,x2,"..."]`;
    const fastOutputRule = allowLearningSample
      ? `JSON (không tóm tắt; mỗi phần tử ${sampleItem} hoặc thêm "s","g" khi khác d/s; "u" chỉ ghi tên riêng MỚI): {"b":[${validSomSlots.length > 0 ? '[1,"..."]' : '[y1,x1,y2,x2,"..."]'}],"u":[["Gốc","Việt"]]}`
      : `CHỈ JSON (mỗi phần tử ${sampleItem}, chỉ thêm "s","g" khi khác d/s): {"b":[${validSomSlots.length > 0 ? '[1,"..."]' : '[y1,x1,y2,x2,"..."]'}]}`;
    return `Dịch nhanh ${typeKey} (${genre ? `${genre}, ` : ""}${orderLabel}, p${pageIndex}/${totalPages}) sang TIẾNG VIỆT sát nghĩa (${pronounHint}; cấm giữ chữ gốc).
Hồ sơ bộ (chỉ tham khảo):${profileLine}. Từ điển:${glossaryLines || "nhất quán"}.${extraBlock}
${antiLeakAndCoordRule}${yonkomaRule}
s:d|a|k|n. g:s(bóng trắng kín)|o(chữ tự do/nền tối không viền)|n(khung vuông/bảng chữ).
${fastOutputRule}`;
  }

  const contextBlock = dedupeProfileParts([cleanWorld, cleanProfile, shortCtx]).join(" | ").slice(0, 280) || "đầu";
  const fullJsonShape = validSomSlots.length > 0
    ? `{"b":[[1,"..."],{"r":[y1,x1,y2,x2],"s":"d","g":"s","t":"..."}],"c":"diễn biến ≤12 từ","u":[["Gốc","Việt"]]}`
    : `{"b":[{"r":[y1,x1,y2,x2],"s":"d","g":"s","t":"..."}],"c":"diễn biến ≤12 từ","u":[["Gốc","Việt"]]}`;
  return `Dịch ${typeKey} (${genre}, ${orderLabel}, p${pageIndex}/${totalPages}) sang TIẾNG VIỆT sát nghĩa, súc tích (${pronounHint}; cấm giữ chữ gốc).
Bối cảnh (chỉ tham khảo):${contextBlock}. Từ điển:${glossaryLines || "nhất quán"}.${extraBlock}
${antiLeakAndCoordRule}${yonkomaRule}
s:d(thoại)|a(hét)|k(chiêu)|n(dẫn). g:s(bóng trắng kín)|o(chữ tự do/nền tối không viền)|n(khung vuông/bảng chữ).
JSON duy nhất (dùng ' trong câu; "u" chỉ ghi tên riêng mới): ${fullJsonShape}`;
}

const STYLE_SHORT_MAP = { d: "dialogue", a: "action", k: "skill", n: "narration" };
const BG_SHORT_MAP = { s: "solid_bubble", o: "action_overlay", n: "narration_box" };

function normalizeBubbles(rawBubbles, somSlots = []) {
  if (!Array.isArray(rawBubbles)) return [];
  const validStyles = new Set(["dialogue", "action", "skill", "narration"]);
  const validBg = new Set(["solid_bubble", "action_overlay", "narration_box"]);
  const slotMap = new Map();
  if (Array.isArray(somSlots)) {
    for (const s of somSlots) {
      if (s && Number.isInteger(Number(s.id)) && Array.isArray(s.box_2d) && s.box_2d.length === 4) {
        slotMap.set(Number(s.id), s);
      }
    }
  }

  return rawBubbles
    .map((b) => {
      if (!b) return null;
      if (Array.isArray(b)) {
        // Set-of-Mark compact tuple: [slotId, "text", s?, g?]
        if (b.length >= 2 && b.length <= 4 && Number.isInteger(Number(b[0])) && typeof b[1] === "string") {
          const slotId = Number(b[0]);
          const slot = slotMap.get(slotId);
          const txt = String(b[1] ?? "").trim();
          if (!slot || !txt) return null;
          const rawStyle = STYLE_SHORT_MAP[b[2]] || b[2] || "dialogue";
          const rawBg = BG_SHORT_MAP[b[3]] || b[3] || "solid_bubble";
          return { raw: { id: `som_${slotId}` }, box: [...slot.box_2d], txt, rawStyle, rawBg, somSlotId: slotId };
        }
        if (b.length < 5) return null;
        const box = [b[0], b[1], b[2], b[3]];
        const txt = String(b[4] ?? "").trim();
        if (!txt) return null;
        const rawStyle = STYLE_SHORT_MAP[b[5]] || b[5] || "dialogue";
        const rawBg = BG_SHORT_MAP[b[6]] || b[6];
        return { raw: {}, box, txt, rawStyle, rawBg, somSlotId: null };
      }
      // Object with Set-of-Mark slot id: {"slot": 1, "t": "..."} or {"id": 1, "t": "..."}
      const objSlotNum = Number(b.slot ?? b.slot_id ?? (typeof b.id === "number" || /^\d+$/.test(String(b.id || "")) ? b.id : NaN));
      if (Number.isInteger(objSlotNum) && slotMap.has(objSlotNum) && !Array.isArray(b.r) && !Array.isArray(b.box_2d)) {
        const slot = slotMap.get(objSlotNum);
        const txt = String(b.t ?? b.text_vi ?? b.text ?? b.vi ?? "").trim();
        if (!txt) return null;
        const rawStyle = STYLE_SHORT_MAP[b.s] || b.style || "dialogue";
        const rawBg = BG_SHORT_MAP[b.g] || b.bg_type || "solid_bubble";
        return { raw: b, box: [...slot.box_2d], txt, rawStyle, rawBg, somSlotId: objSlotNum };
      }
      let box = Array.isArray(b.r)
        ? b.r
        : Array.isArray(b.box_2d)
          ? b.box_2d
          : Array.isArray(b.box)
            ? b.box
            : Array.isArray(b.bbox)
              ? b.bbox
              : null;
      // Auto-rescue nested 2D box arrays returned by Gemini/Flash-Lite on double bubbles:
      // e.g. "r": [[25,595,175,785],[25,785,175,975]] -> union bbox [minY,minX,maxY,maxX]
      if (
        Array.isArray(box) &&
        box.length >= 1 &&
        Array.isArray(box[0]) &&
        box.every((sub) => Array.isArray(sub) && sub.length === 4 && sub.every((v) => Number.isFinite(Number(v))))
      ) {
        const y1 = Math.min(...box.map((s) => Number(s[0])));
        const x1 = Math.min(...box.map((s) => Number(s[1])));
        const y2 = Math.max(...box.map((s) => Number(s[2])));
        const x2 = Math.max(...box.map((s) => Number(s[3])));
        box = [y1, x1, y2, x2];
      }
      const txt = String(b.t ?? b.text_vi ?? b.text ?? b.vi ?? "").trim();
      if (!box || box.length !== 4 || !txt) return null;
      const rawStyle = STYLE_SHORT_MAP[b.s] || b.style || "dialogue";
      const rawBg = BG_SHORT_MAP[b.g] || b.bg_type;
      return { raw: b, box, txt, rawStyle, rawBg, somSlotId: null };
    })
    .filter(Boolean)
    .map(({ raw, box, txt, rawStyle, rawBg, somSlotId }, idx) => {
      const nums = box.map((n) => Number(n) || 0);
      const maxVal = Math.max(...nums);
      const minVal = Math.min(...nums);
      // Auto-rescue normalized 0..1 coordinates (e.g. [0.12, 0.25, 0.34, 0.68]) into 0..1000
      const isUnitNormalized =
        minVal >= 0 &&
        maxVal > 0 &&
        maxVal <= 1.0 &&
        Math.abs(nums[2] - nums[0]) > 0.005 &&
        Math.abs(nums[3] - nums[1]) > 0.005;
      const scaled = isUnitNormalized ? nums.map((n) => n * 1000) : nums;
      let [ymin, xmin, ymax, xmax] = scaled.map((n) => Math.max(0, Math.min(1000, n)));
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
      const cleanTxt = String(txt || "")
        .replace(/\\r\\n/g, "\n")
        .replace(/\\n/g, "\n")
        .replace(/\r\n/g, "\n")
        .trim();
      return {
        id: String(raw.id || `b${idx + 1}`),
        order: idx + 1,
        box_2d: [ymin, xmin, ymax, xmax],
        _rawBox: nums.map((n) => (Number.isFinite(n) ? Number(n.toFixed(3)) : 0)),
        _unitScaled: isUnitNormalized,
        _somSlotId: somSlotId || null,
        style,
        bg_type: bgType,
        text_orig: String(raw.text_orig || raw.orig || raw.source || "").trim(),
        text_vi: cleanTxt,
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
  singleColumn4Koma = false,
  seriesProfile = "",
  worldSummary = "",
  pronounRules = [],
  corrections = [],
  styleExamples = [],
  somSlots = [],
  patchMissedOnly = false,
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
        singleColumn4Koma,
        seriesProfile,
        worldSummary,
        pronounRules,
        corrections,
        styleExamples,
        somSlots,
        patchMissedOnly
      });

  const effectiveComicType = String(comicType || settings.comicType || "manga").toLowerCase();
  const systemInstruction =
    effectiveComicType === "manga" || effectiveComicType === "4koma"
      ? (fastMode ? MANGA_FAST_SKILL : MANGA_TRANSLATION_SKILL)
      : effectiveComicType === "manhwa" || effectiveComicType === "long_strip"
        ? MANHWA_TRANSLATION_SKILL
        : "";

  let result;
  if (settings.provider === "openai") {
    result = await callOpenAI(settings, prompt, mimeType, base64Data, onRawUsage, onRequestAttempt, systemInstruction);
  } else {
    result = await callGeminiWithRetryAndFallback(settings, prompt, mimeType, base64Data, preferredModel, exhaustedModels, singleBubble, onRawUsage, onRequestAttempt, fastMode, systemInstruction);
  }

  let parsed = null;
  let parseFailed = false;
  try {
    const extracted = extractJsonWithMeta(result.rawText);
    parsed = extracted.parsed;
    parseFailed = Boolean(extracted.salvaged);
  } catch (err) {
    parseFailed = true;
    throw err;
  }

  const diagMeta = {
    finishReason: String(result.finishReason || ""),
    blockReason: String(result.blockReason || ""),
    rawPreview: String(result.rawPreview || String(result.rawText || "").slice(0, 200)),
    partsCount: Number(result.partsCount || 0),
    thoughtParts: Number(result.thoughtParts || 0)
  };

  if (singleBubble) {
    const textVi = String(parsed?.text_vi || parsed?.t || parsed?.bubbles?.[0]?.text_vi || "").trim();
    const validStyles = new Set(["dialogue", "action", "skill", "narration"]);
    const validBg = new Set(["solid_bubble", "action_overlay", "narration_box"]);
    const style = validStyles.has(parsed?.style) ? parsed.style : "dialogue";
    const bgType = validBg.has(parsed?.bg_type) ? parsed.bg_type : "solid_bubble";
    const singleBubbles = textVi
      ? [{ id: "single", order: 1, box_2d: [0, 0, 1000, 1000], style, bg_type: bgType, text_vi: textVi }]
      : [];
    return {
      bubbles: singleBubbles,
      context_summary: prevContext || "",
      glossary_updates: [],
      tokensUsed: result.tokensUsed || 0,
      usageMeta: result.usageMeta || { totalTokens: result.tokensUsed || 0, promptTokens: 0, candidatesTokens: 0, thoughtsTokens: 0, requests: 1 },
      usedModel: result.usedModel || "",
      ...diagMeta,
      parseFailed,
      parsedCount: singleBubbles.length,
      filteredCount: 0
    };
  }

  const rawGlossary = Array.isArray(parsed?.u)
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
    : Array.isArray(parsed?.glossary_updates)
      ? parsed.glossary_updates
      : [];

  const rawBubbleArr = resolveRawBubbleArray(parsed);
  if (!Array.isArray(rawBubbleArr)) {
    parseFailed = true;
  }
  const parsedCount = Array.isArray(rawBubbleArr) ? rawBubbleArr.length : 0;
  const finalBubbles = normalizeBubbles(rawBubbleArr || [], somSlots).filter(
    (b) => !/^[\s.…!?؟¡¿,\-~—–·•]+$/.test(String(b.text_vi || "")) && !isPureSfxText(b.text_vi)
  );
  const filteredCount = Math.max(0, parsedCount - finalBubbles.length);
  if (finalBubbles.length > 0 && settings.provider !== "openai") {
    await repairUntranslatedEnglishBubbles({
      settings,
      bubbles: finalBubbles,
      comicType: effectiveComicType,
      glossary: glossary || [],
      pronounRules,
      exhaustedModels,
      onRawUsage,
      onRequestAttempt
    });
  }
  const normSame = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[\s.,!?;:'"“”‘’…\-–—()\[\]]+/g, "");
  for (const b of finalBubbles) {
    const origNorm = normSame(b.text_orig);
    const viNorm = normSame(b.text_vi);
    if ((origNorm && viNorm && origNorm === viNorm) || isUntranslatedEnglish(b.text_vi)) {
      b._untranslatedEcho = true;
    }
  }
  console.log("[DEBUG_BUBBLE_COORDS]", {
    stage: "translator",
    pageIdx: pageIndex,
    model: result.finalModel || result.usedModel || "",
    parsedCount,
    filteredCount,
    bubbles: finalBubbles.map((b) => ({
      id: b.id,
      rawBox: b._rawBox || b.box_2d,
      normBox: b.box_2d,
      unitScaled: Boolean(b._unitScaled),
      rawText: b.text_orig || "",
      text_vi: b.text_vi,
      style: b.style,
      bg_type: b.bg_type,
      untranslatedEcho: Boolean(b._untranslatedEcho)
    }))
  });
  console.debug(
    "[CTH] Page",
    pageIndex,
    "model:",
    result.finalModel || result.usedModel || "",
    `(${Math.round(Number(result.attemptDurationMs || 0))}ms)`,
    "tried:",
    result.triedModels || [],
    "parsed:",
    parsedCount,
    "filtered:",
    filteredCount,
    "finishReason:",
    diagMeta.finishReason,
    "bubbles:",
    finalBubbles
  );

  return {
    bubbles: finalBubbles,
    context_summary: String(parsed?.c ?? parsed?.context_summary ?? prevContext ?? "").trim(),
    glossary_updates: rawGlossary,
    fastModeUsed: Boolean(fastMode),
    tokensUsed: result.tokensUsed || 0,
    usageMeta: result.usageMeta || { totalTokens: result.tokensUsed || 0, promptTokens: 0, candidatesTokens: 0, thoughtsTokens: 0, requests: 1 },
    usedModel: result.usedModel || "",
    finalModel: result.finalModel || result.usedModel || "",
    attemptDurationMs: Number(result.attemptDurationMs || 0),
    triedModels: Array.isArray(result.triedModels) ? result.triedModels : [],
    failureNotes: Array.isArray(result.failureNotes) ? result.failureNotes : [],
    attemptErrors: Array.isArray(result.attemptErrors) ? result.attemptErrors : [],
    ...diagMeta,
    parseFailed,
    parsedCount,
    filteredCount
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

function buildModelChain(settings, preferredModel = "", exhaustedModels = new Set(), fastMode = false) {
  const apiKey = (settings.geminiApiKey || "").trim();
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
  let highQuotaTier = [...top3];
  for (const extraHigh of ["gemini-3.1-flash-lite", "gemini-3.1-flash-lite-preview"]) {
    if (enabledSet.has(extraHigh) && !highQuotaTier.includes(extraHigh)) {
      highQuotaTier.push(extraHigh);
    }
  }
  // Pure Cloud Vision accuracy guard:
  // gemini-3.1-flash-lite has crisp bounding-box alignment & ~3-5s latency, whereas
  // gemini-3.5-flash-lite systematically drifts box_2d horizontally in Vision mode (best kept for Text-Only).
  if (highQuotaTier.length > 1) {
    const visionRank = (m) => {
      if (m === "gemini-3.1-flash-lite") return 0;
      if (m === "gemini-3.1-flash-lite-preview") return 1;
      if (m === "gemini-3.5-flash-lite") return 9;
      return 4;
    };
    highQuotaTier = [...highQuotaTier].sort((a, b) => visionRank(a) - visionRank(b));
  }
  const highQuotaSet = new Set(highQuotaTier);
  const lowQuotaFallbackTier = orderedEnabled.filter((m) => !highQuotaSet.has(m));
  const preferred = (preferredModel || highQuotaTier[0] || settings.geminiModel || "").trim();

  if (fastMode && highQuotaTier.length > 1) {
    const scoreFast = (m) => {
      const is31FlashLite = m.startsWith("gemini-3.1-flash-lite");
      const is35FlashLite = m === "gemini-3.5-flash-lite";
      const isGemmaSlow = /^gemma-/i.test(m) && _modelThinkingMode.get(m) === "none";
      const lastSent = _modelLastSentAt.get(modelRateKey(apiKey, m)) || 0;
      const gap = getModelMinGapMs(m, true);
      const nextReadyAt = Math.max(Date.now(), lastSent + gap);
      return (isGemmaSlow ? 1e12 : 0) + (is31FlashLite ? 0 : is35FlashLite ? 25000 : 12000) + nextReadyAt;
    };
    highQuotaTier = [...highQuotaTier].sort((a, b) => scoreFast(a) - scoreFast(b));
  }

  const seen = new Set();
  const addUnique = (target, m) => {
    if (!m || seen.has(m) || exhaustedModels.has(m)) return;
    seen.add(m);
    target.push(m);
  };

  const primaryChain = [];
  const hasReady31FlashLite = highQuotaTier.some(
    (m) => m.startsWith("gemini-3.1-flash-lite") && !exhaustedModels.has(m)
  );
  const isPreferredGemmaSlow =
    /^gemma-/i.test(preferred) && _modelThinkingMode.get(preferred) === "none";
  const isPreferred35Drift = preferred === "gemini-3.5-flash-lite" && hasReady31FlashLite;
  const allowPreferredFirst =
    !isPreferred35Drift &&
    (!fastMode || (!isPreferredGemmaSlow && (preferred.includes("flash-lite") || !hasReady31FlashLite)));
  if (preferred && highQuotaSet.has(preferred) && allowPreferredFirst) {
    addUnique(primaryChain, preferred);
  }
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
  // Safe steady caps tuned below AI Studio RPM/TPM limits to prevent 429 storms:
  // Gemma 4 has a strict 16K TPM cap (~2.1K-2.6K tok/page => max ~5 req/min before 429!)
  if (/^gemma-4-31b/i.test(model)) return 4;
  if (/^gemma-4-/i.test(model)) return 5;
  if (model.includes("flash-lite")) return 11; // AI Studio cap: 15 RPM — stay safely below at 11 RPM
  return 4; // AI Studio cap: 5 RPM
}

function getModelMinGapMs(model, fastMode = false) {
  // Gentle pacing prioritizes zero 429/503 and crisp box accuracy over raw burst speed
  if (fastMode) {
    if (/^gemma-4-31b/i.test(model)) return 9000;
    if (/^gemma-4-/i.test(model)) return 7500;
    if (model.includes("flash-lite")) return 4800; // ~12 RPM max, prevents 429 bursts even in Fast Mode
    return 12500;
  }
  if (/^gemma-4-31b/i.test(model)) return 10500;
  if (/^gemma-4-/i.test(model)) return 9000;
  if (model.includes("flash-lite")) return 5400; // ~11 RPM max, eliminates burst 429s
  return 13500;
}

async function paceModelRequest(apiKey, model, fastMode = false) {
  const rk = modelRateKey(apiKey, model);
  const gap = getModelMinGapMs(model, fastMode);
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

async function callGeminiWithRetryAndFallback(settings, prompt, mimeType, base64Data, preferredModel = "", exhaustedModels = new Set(), singleBubble = false, onRawUsage = null, onRequestAttempt = null, fastMode = false, systemInstruction = "") {
  await hydrateModelCapabilities();
  const apiKey = (settings.geminiApiKey || "").trim();
  if (!apiKey) {
    throw new TranslationError(
      "Chưa nhập Gemini API Key. Hãy bấm biểu tượng Extension để mở Hub và dán API Key miễn phí từ Google AI Studio."
    );
  }

  const startedAt = Date.now();
  const chain = buildModelChain(settings, preferredModel, exhaustedModels, fastMode);
  if (chain.length === 0) {
    throw new QuotaExceededError(
      "Tất cả model AI bạn bật đều đã hết hạn mức token/RPD hôm nay. Hãy bật thêm model trong tab 'AI & Hạn mức' hoặc chờ giờ reset 00:00 PT."
    );
  }
  const triedModels = [];
  const failureNotes = [];
  const attemptErrors = [];
  const dailyExhausted = [];
  let badJsonTries = 0;
  let lastError = null;

  const classifyFailure = (err) => {
    if (err?.isTimeout) return "timeout";
    if (err?.isEmptyOrBadJson) return err.reasonCode || "bad_json";
    if (err instanceof QuotaExceededError) return err.isDailyQuota ? "rpd_429" : "429";
    if (err?.isOverloaded) return "503";
    if (err?.isNotFound) return "404";
    if (err?.isBadRequest) return "400";
    return "err";
  };

  const pushAttemptError = (model, err, attemptStartMs) => {
    const code = classifyFailure(err);
    failureNotes.push(`${model}:${code}`);
    attemptErrors.push({
      model,
      reasonCode: code,
      status: Number(err?.httpStatus || 0),
      finishReason: String(err?.finishReason || ""),
      blockReason: String(err?.blockReason || ""),
      rawPreview: String(err?.rawPreview || "").slice(0, 200),
      partsCount: Number(err?.partsCount || 0),
      thoughtParts: Number(err?.thoughtParts || 0),
      parseFailed: Boolean(err?.parseFailed),
      durationMs: Math.max(0, Date.now() - attemptStartMs),
      detail: String(err?.message || code).slice(0, 240)
    });
  };

  // Pass 1: try every accurate Vision model that isn't cooling down or at RPM cap for THIS API key.
  // Before spilling onto gemini-3.5-flash-lite (which drifts box_2d), wait briefly for 3.1-flash-lite to recover if it's only paused briefly.
  const accurate31Models = chain.filter((m) => m.startsWith("gemini-3.1-flash-lite"));
  const orderedPass1 = [
    ...chain.filter((m) => m !== "gemini-3.5-flash-lite"),
    ...chain.filter((m) => m === "gemini-3.5-flash-lite")
  ];
  let didWaitFor31 = false;
  for (const model of orderedPass1) {
    if (model === "gemini-3.5-flash-lite" && !didWaitFor31 && accurate31Models.length > 0) {
      didWaitFor31 = true;
      const maxWaitFor31 = fastMode ? 18000 : 28000;
      const soonest31 = [...accurate31Models]
        .filter((m) => !exhaustedModels.has(m))
        .sort(
          (a, b) =>
            (_modelCooldownUntil.get(modelRateKey(apiKey, a)) || 0) -
            (_modelCooldownUntil.get(modelRateKey(apiKey, b)) || 0)
        )[0];
      if (soonest31) {
        const waitMs = (_modelCooldownUntil.get(modelRateKey(apiKey, soonest31)) || 0) - Date.now();
        if (waitMs > 0 && waitMs <= maxWaitFor31) {
          await sleep(waitMs + 1000 + Math.floor(Math.random() * 1000));
          if (!isModelCoolingDown(apiKey, soonest31) && !isModelNearRpmCap(apiKey, soonest31)) {
            triedModels.push(soonest31);
            const rk31 = modelRateKey(apiKey, soonest31);
            const attemptStart31 = Date.now();
            try {
              await paceModelRequest(apiKey, soonest31, fastMode);
              recordModelRequest(apiKey, soonest31);
              const res31 = await callGeminiSingle(apiKey, soonest31, prompt, mimeType, base64Data, singleBubble, onRawUsage, onRequestAttempt, new Set(), fastMode, systemInstruction);
              return {
                ...res31,
                attemptDurationMs: Date.now() - startedAt,
                triedModels,
                finalModel: res31.usedModel || soonest31,
                failureNotes,
                attemptErrors
              };
            } catch (err31) {
              lastError = err31;
              pushAttemptError(soonest31, err31, attemptStart31);
              if (err31 instanceof QuotaExceededError) {
                _modelCooldownUntil.set(rk31, Date.now() + (err31.retrySeconds || 65) * 1000);
                if (err31.isDailyQuota) {
                  dailyExhausted.push({ model: soonest31, reason: err31.dailyReason || "Chạm RPD Google AI Studio" });
                }
              } else if (err31?.isOverloaded) {
                _modelCooldownUntil.set(rk31, Date.now() + 18000);
              }
            }
          }
        }
      }
    }
    if (isModelCoolingDown(apiKey, model) || isModelNearRpmCap(apiKey, model)) {
      continue;
    }
    triedModels.push(model);
    const rk = modelRateKey(apiKey, model);
    const attemptStartMs = Date.now();
    try {
      await paceModelRequest(apiKey, model, fastMode);
      recordModelRequest(apiKey, model);
      const res = await callGeminiSingle(apiKey, model, prompt, mimeType, base64Data, singleBubble, onRawUsage, onRequestAttempt, new Set(), fastMode, systemInstruction);
      return {
        ...res,
        attemptDurationMs: Date.now() - startedAt,
        triedModels,
        finalModel: res.usedModel || model,
        failureNotes,
        attemptErrors
      };
    } catch (err) {
      lastError = err;
      pushAttemptError(model, err, attemptStartMs);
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
        err.attemptDurationMs = Date.now() - startedAt;
        err.triedModels = triedModels;
        err.failureNotes = failureNotes;
        err.attemptErrors = attemptErrors;
        throw err;
      }
      if (err?.isEmptyOrBadJson) {
        badJsonTries++;
        if (fastMode && badJsonTries >= 2) {
          break; // Early exit in Fast Mode instead of stalling across all 4 models
        }
        continue;
      }
      if (err?.isOverloaded) {
        // Park struggling Gemma 4 models longer (90s) on 503 so chapters don't waste 20+ retries on an overloaded model.
        // Keep short jittered backoff (16-22s) for Flash Lite.
        const isGemmaOverloaded = /^gemma-/i.test(model) && !err?.isTimeout;
        const backoffMs = isGemmaOverloaded
          ? 90000 + Math.floor(Math.random() * 10000)
          : (err?.isTimeout ? 16000 : 14000) + Math.floor(Math.random() * 6000);
        _modelCooldownUntil.set(rk, Date.now() + backoffMs);
        continue;
      }
      err.attemptDurationMs = Date.now() - startedAt;
      err.triedModels = triedModels;
      err.failureNotes = failureNotes;
      err.attemptErrors = attemptErrors;
      throw err;
    }
  }

  // Pass 2: skip if Fast Mode already exhausted badJsonTries; otherwise try soonest-recovering model(s)
  const maxPass2Wait = fastMode ? 8000 : 22000;
  const maxPass2Tries = fastMode ? 1 : 2;
  const skipPass2 = fastMode && badJsonTries >= 2;
  if (!skipPass2) {
    const sortedByCooldown = [...chain].sort(
      (a, b) =>
        (_modelCooldownUntil.get(modelRateKey(apiKey, a)) || 0) -
        (_modelCooldownUntil.get(modelRateKey(apiKey, b)) || 0)
    );
    for (const cand of sortedByCooldown.slice(0, maxPass2Tries)) {
      const rk = modelRateKey(apiKey, cand);
      const until = _modelCooldownUntil.get(rk) || 0;
      const waitMs = until - Date.now();
      if (waitMs > maxPass2Wait) break;
      const jitter = 800 + Math.floor(Math.random() * 1200);
      await sleep(Math.min(maxPass2Wait, Math.max(1500, waitMs + jitter)));
      triedModels.push(cand);
      const attemptStartMs = Date.now();
      try {
        await paceModelRequest(apiKey, cand, fastMode);
        recordModelRequest(apiKey, cand);
        const res = await callGeminiSingle(apiKey, cand, prompt, mimeType, base64Data, singleBubble, onRawUsage, onRequestAttempt, new Set(), fastMode, systemInstruction);
        return {
          ...res,
          attemptDurationMs: Date.now() - startedAt,
          triedModels,
          finalModel: res.usedModel || cand,
          failureNotes,
          attemptErrors
        };
      } catch (retryErr) {
        lastError = retryErr;
        pushAttemptError(cand, retryErr, attemptStartMs);
        if (retryErr?.isSafetyBlocked) {
          retryErr.attemptDurationMs = Date.now() - startedAt;
          retryErr.triedModels = triedModels;
          retryErr.failureNotes = failureNotes;
          retryErr.attemptErrors = attemptErrors;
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
  }

  const listStr = (triedModels.length ? triedModels : chain).join(", ");
  const noteStr = failureNotes.length ? ` [${failureNotes.join(", ")}]` : "";
  const durSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const saw503 = /503|quá tải|UNAVAILABLE|timeout|quá chậm/i.test(String(lastError?.message || ""));
  const finalErr = new QuotaExceededError(
    badJsonTries >= 2
      ? `AI trả JSON lỗi/rỗng liên tiếp sau ${durSec}s${noteStr}.`
      : saw503
        ? `Đã thử xoay vòng các model (${listStr}) trong ${durSec}s nhưng server AI đang quá tải (503) hoặc phản hồi quá chậm${noteStr}.`
        : `Đã thử xoay vòng các model (${listStr}) trong ${durSec}s nhưng đều chạm giới hạn (429) hoặc hết lượt tạm thời${noteStr}.`
  );
  finalErr.dailyExhausted = dailyExhausted;
  finalErr.attemptDurationMs = Date.now() - startedAt;
  finalErr.triedModels = triedModels;
  finalErr.failureNotes = failureNotes;
  finalErr.attemptErrors = attemptErrors;
  if (lastError) {
    finalErr.finishReason = lastError.finishReason || "";
    finalErr.blockReason = lastError.blockReason || "";
    finalErr.rawPreview = lastError.rawPreview || "";
    finalErr.partsCount = Number(lastError.partsCount || 0);
    finalErr.thoughtParts = Number(lastError.thoughtParts || 0);
    finalErr.parseFailed = Boolean(lastError.parseFailed || badJsonTries > 0);
    finalErr.isSafetyBlocked = Boolean(lastError.isSafetyBlocked);
  }
  throw finalErr;
}

// Per-model learned capabilities (persisted across MV3 SW restarts; v3 purges poisoned v1/v2 cache)
const CAPS_CACHE_VERSION = 3;
const _modelThinkingMode = new Map();
const _noMediaResModels = new Set();
const _noJsonMimeModels = new Set();
const _noSystemInstructionModels = new Set();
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
        if (Array.isArray(modelCapabilitiesCache.noSystemInstruction)) {
          for (const m of modelCapabilitiesCache.noSystemInstruction) _noSystemInstructionModels.add(m);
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
          noJsonMime: Array.from(_noJsonMimeModels),
          noSystemInstruction: Array.from(_noSystemInstructionModels)
        }
      }).catch(() => {});
    }
  } catch {
    // non-fatal
  }
}

function hasRepetitionLoop(rawText) {
  const s = String(rawText || "");
  if (s.length < 40) return false;
  // Detect runaway token/phrase repetition in the tail (e.g. "KHÔ... KHÔ... KHÔ... KHÔ... KHÔ...")
  const tail = s.slice(-420);
  return /(.{3,32}?)\1{4,}/.test(tail);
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
  retriedCaps = new Set(),
  fastMode = false,
  systemInstruction = "",
  temperatureOverride = null
) {
  if (!base64Data || typeof base64Data !== "string" || base64Data.length < 64) {
    throw new TranslationError("Dữ liệu ảnh trống hoặc bị lỗi mã hóa, bỏ qua để tránh lỗi 400.");
  }
  const safeMime = /^image\/(jpeg|png|webp|gif)$/i.test(String(mimeType || "")) ? mimeType : "image/jpeg";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const isGemma = /^gemma-/i.test(model);
  // Both Gemma 4 and Gemini 3+ support thinkingLevel: "MINIMAL" (0 thought tokens, 2-3x faster!).
  const thinkMode = _modelThinkingMode.get(model) || "level_minimal";
  const useMediaRes = !isGemma && !_noMediaResModels.has(model);
  const useJsonMime = !_noJsonMimeModels.has(model);
  const hasSystemInst = Boolean(systemInstruction && typeof systemInstruction === "string");
  const useSystemInstField = hasSystemInst && !_noSystemInstructionModels.has(model);
  const effectivePrompt = hasSystemInst && !useSystemInstField ? `${systemInstruction}\n\n${prompt}` : prompt;

  const generationConfig = {
    temperature: typeof temperatureOverride === "number" ? temperatureOverride : 0.2,
    // Generous output cap prevents JSON truncation; Fast Mode uses leaner caps for faster decoding
    maxOutputTokens: singleBubble ? 450 : fastMode ? (isGemma ? 2048 : 1600) : (isGemma ? 3072 : 2400)
  };
  if (useJsonMime) {
    generationConfig.responseMimeType = "application/json";
  }
  if (thinkMode === "level_minimal") {
    generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
  } else if (thinkMode === "budget_zero" && !isGemma) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  // Use MEDIA_RESOLUTION_HIGH on manga/comic pages so Set-of-Mark badges and fine text/coords are crystal clear!
  const isManhwaSkill = systemInstruction === MANHWA_TRANSLATION_SKILL;
  if (useMediaRes) {
    generationConfig.mediaResolution = singleBubble
      ? "MEDIA_RESOLUTION_LOW"
      : isManhwaSkill
        ? "MEDIA_RESOLUTION_MEDIUM"
        : "MEDIA_RESOLUTION_HIGH";
  }

  // Realistic timeout for dense gemma-4-31b-it (28s/24s) vs MoE 26b (22s/20s) so we don't abort right before HTTP 200
  const isGemma31b = /^gemma-4-31b/i.test(model);
  const timeoutMs = singleBubble
    ? 16000
    : fastMode
      ? (isManhwaSkill
          ? (isGemma31b ? 28000 : isGemma ? 24000 : 26000)
          : (isGemma31b ? 26000 : isGemma ? 22000 : 26000))
      : (isGemma31b ? 28000 : isGemma ? 24000 : 28000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  // Count +1 request attempt once per logical call (count temp_retry once too since it is a real generation retry)
  if ((retriedCaps.size === 0 || retriedCaps.has("temp_retry_count")) && typeof onRequestAttempt === "function") {
    retriedCaps.delete("temp_retry_count");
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
        ...(useSystemInstField ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
        contents: [
          {
            parts: [
              { text: effectivePrompt },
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
    if (
      useSystemInstField &&
      !retriedCaps.has("systemInstruction") &&
      /systemInstruction|system_instruction|Developer instruction|system role/i.test(text)
    ) {
      _noSystemInstructionModels.add(model);
      persistModelCapabilities();
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("systemInstruction");
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt, nextCaps, fastMode, systemInstruction);
    }
    if (useMediaRes && !retriedCaps.has("mediaResolution") && /mediaResolution|media_resolution/i.test(text)) {
      _noMediaResModels.add(model);
      persistModelCapabilities();
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("mediaResolution");
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt, nextCaps, fastMode, systemInstruction);
    }
    if (
      thinkMode === "level_minimal" &&
      !retriedCaps.has("thinkingLevel") &&
      /thinkingLevel|thinking_level|thinking\s+level|thinkingConfig|thinking_config|thinking is not supported/i.test(text)
    ) {
      _modelThinkingMode.set(model, isGemma ? "none" : "budget_zero");
      persistModelCapabilities();
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("thinkingLevel");
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt, nextCaps, fastMode, systemInstruction);
    }
    if (
      thinkMode === "budget_zero" &&
      !retriedCaps.has("thinkingBudget") &&
      /thinkingBudget|thinking_budget|thinkingConfig|thinking_config|thinking is not supported/i.test(text)
    ) {
      _modelThinkingMode.set(model, "none");
      persistModelCapabilities();
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("thinkingBudget");
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt, nextCaps, fastMode, systemInstruction);
    }
    if (
      useJsonMime &&
      !retriedCaps.has("responseMimeType") &&
      /responseMimeType|response_mime_type|json.*mime|mime.*json|JSON mode/i.test(text)
    ) {
      _noJsonMimeModels.add(model);
      persistModelCapabilities();
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("responseMimeType");
      return callGeminiSingle(apiKey, model, prompt, safeMime, base64Data, singleBubble, onRawUsage, onRequestAttempt, nextCaps, fastMode, systemInstruction);
    }

    const badReqErr = new TranslationError(`Model ${model} từ chối yêu cầu (${res.status}): ${text.slice(0, 240)}`);
    badReqErr.isBadRequest = true;
    badReqErr.httpStatus = 400;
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
    err.httpStatus = res.status || 429;
    throw err;
  }
  if (res.status === 404) {
    const err = new TranslationError(`Model ${model} không khả dụng trên project này (404).`);
    err.isNotFound = true;
    err.httpStatus = 404;
    throw err;
  }
  if (!res.ok && (res.status === 503 || res.status === 500 || text.includes("UNAVAILABLE"))) {
    const err = new TranslationError(`Model ${model} đang quá tải (${res.status}): ${text.slice(0, 180)}`);
    err.isOverloaded = true;
    err.httpStatus = res.status || 503;
    throw err;
  }
  if (!res.ok) {
    const err = new TranslationError(`Gemini API lỗi (${res.status}): ${text.slice(0, 260)}`);
    err.httpStatus = res.status;
    throw err;
  }

  const json = JSON.parse(text);
  const candidate = json?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const finishReason = candidate?.finishReason || "";
  const blockReason = json?.promptFeedback?.blockReason || "";
  const partsCount = parts.length;
  const thoughtParts = parts.filter((p) => p?.thought).length;
  // Strictly exclude thought parts — never fall back to raw first part (prevents feeding thought blocks into extractJson)
  const out = parts
    .filter((p) => p && !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n")
    .trim();
  const rawPreview = out.slice(0, 200);

  if (!out || out.length < 15) {
    console.warn("[DEBUG_EMPTY_AI]", {
      model,
      finishReason,
      blockReason,
      partsCount,
      thoughtParts,
      rawPreview
    });
  }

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
    const reasonTag = [
      blockReason && `blockReason=${blockReason}`,
      finishReason && `finishReason=${finishReason}`,
      thoughtParts > 0 && `thoughtParts=${thoughtParts}/${partsCount}`
    ]
      .filter(Boolean)
      .join(", ");
    const isSafety =
      Boolean(blockReason) ||
      /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION|IMAGE_SAFETY/i.test(String(finishReason));
    const emptyErr = new TranslationError(
      `Gemini không trả về nội dung văn bản${reasonTag ? ` (${reasonTag})` : ""}.`
    );
    emptyErr.finishReason = finishReason;
    emptyErr.blockReason = blockReason;
    emptyErr.rawPreview = rawPreview;
    emptyErr.partsCount = partsCount;
    emptyErr.thoughtParts = thoughtParts;
    emptyErr.parseFailed = true;
    if (isSafety) {
      emptyErr.isSafetyBlocked = true;
      emptyErr.reasonCode = "safety";
    } else {
      emptyErr.isEmptyOrBadJson = true;
      emptyErr.reasonCode =
        thoughtParts > 0 && thoughtParts === partsCount
          ? "thought_only"
          : finishReason === "MAX_TOKENS"
            ? "max_tokens"
            : "empty";
    }
    throw emptyErr;
  }

  // Verify JSON early; if a model hits a MAX_TOKENS / repetition loop (e.g. "KHÔ... KHÔ..."),
  // retry ONCE on the same model with elevated temperature (0.45) to break greedy-decoding loops (inspired by Koharu)!
  const repeatedTail = hasRepetitionLoop(out);
  const canTempRetry =
    !retriedCaps.has("temp_retry") &&
    (finishReason === "MAX_TOKENS" || repeatedTail);
  try {
    if (repeatedTail && finishReason === "MAX_TOKENS") {
      const repErr = new TranslationError("AI bị lặp chữ vô tận chạm MAX_TOKENS.");
      repErr.reasonCode = "max_tokens_loop";
      throw repErr;
    }
    const { parsed: preParsed } = extractJsonWithMeta(out);
    if (!singleBubble) {
      const rawArr = resolveRawBubbleArray(preParsed);
      if (!Array.isArray(rawArr)) {
        const schemaErr = new TranslationError("JSON trả về thiếu mảng vùng chữ (b/bubbles).");
        schemaErr.reasonCode = "bad_schema";
        throw schemaErr;
      }
      if (finishReason === "MAX_TOKENS" && rawArr.length === 0) {
        const truncErr = new TranslationError("AI bị cắt cụt (MAX_TOKENS) với 0 vùng chữ.");
        truncErr.reasonCode = "max_tokens";
        throw truncErr;
      }
    }
  } catch (jsonErr) {
    if (canTempRetry) {
      console.warn(`[CTH] Phát hiện lặp/MAX_TOKENS trên ${model} (temp=${generationConfig.temperature}), tự thử lại với temperature=0.45...`);
      const nextCaps = new Set(retriedCaps);
      nextCaps.add("temp_retry");
      nextCaps.add("temp_retry_count");
      return callGeminiSingle(
        apiKey,
        model,
        prompt,
        safeMime,
        base64Data,
        singleBubble,
        onRawUsage,
        onRequestAttempt,
        nextCaps,
        fastMode,
        systemInstruction,
        0.45
      );
    }
    console.warn(`[CTH] HTTP 200 nhưng JSON lỗi từ ${model} (đã ghi nhận ${tokensUsed} tok):`, rawPreview);
    jsonErr.isEmptyOrBadJson = true;
    jsonErr.parseFailed = true;
    jsonErr.finishReason = finishReason;
    jsonErr.blockReason = blockReason;
    jsonErr.rawPreview = rawPreview;
    jsonErr.partsCount = partsCount;
    jsonErr.thoughtParts = thoughtParts;
    if (!jsonErr.reasonCode) jsonErr.reasonCode = "bad_json";
    throw jsonErr;
  }

  return {
    rawText: out,
    tokensUsed,
    usageMeta,
    usedModel: model,
    finishReason,
    blockReason,
    rawPreview,
    partsCount,
    thoughtParts
  };
}

async function callOpenAI(settings, prompt, mimeType, base64Data, onRawUsage = null, onRequestAttempt = null, systemInstruction = "") {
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
        ...(systemInstruction ? [{ role: "system", content: systemInstruction }] : []),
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

  const finishReason = String(json?.choices?.[0]?.finish_reason || "");
  return {
    rawText: out,
    tokensUsed,
    usageMeta,
    usedModel: model,
    finishReason,
    blockReason: "",
    rawPreview: String(out || "").slice(0, 200),
    partsCount: out ? 1 : 0,
    thoughtParts: 0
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

  const highQuotaOrder = [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.1-flash-lite-preview",
    "gemma-4-26b-a4b-it",
    "gemma-4-31b-it"
  ];
  const highQuotaSet = new Set(highQuotaOrder);
  const enabledList =
    Array.isArray(settings?.enabledModels) && settings.enabledModels.length > 0
      ? settings.enabledModels
      : highQuotaOrder;
  const enabledSet = new Set(enabledList);
  const orderList =
    Array.isArray(settings?.modelOrder) && settings.modelOrder.length > 0
      ? settings.modelOrder
      : enabledList;
  const highQuotaChain = highQuotaOrder.filter(
    (m) => enabledSet.has(m) && !exhaustedModels.has(m)
  );
  const lowQuotaChain = [];
  for (const m of [...orderList, ...enabledList]) {
    if (m && enabledSet.has(m) && !highQuotaSet.has(m) && !exhaustedModels.has(m) && !lowQuotaChain.includes(m)) {
      lowQuotaChain.push(m);
    }
  }
  if (!highQuotaChain.length && !lowQuotaChain.length) {
    throw new QuotaExceededError("Tất cả model text-only đều đã hết lượt hoặc đang bị khóa tạm thời.");
  }

  const startedAt = Date.now();
  const triedModels = [];
  const dailyExhausted = [];
  let lastError = null;

  const sendTextOnlyOnce = async (model, retriedCaps = new Set()) => {
    const isGemma = /^gemma-/i.test(model);
    const thinkMode = _modelThinkingMode.get(model) || "level_minimal";
    const useJsonMime = !_noJsonMimeModels.has(model);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const generationConfig = {
      temperature: 0.15,
      maxOutputTokens: isGemma ? 3200 : 3000
    };
    if (useJsonMime) generationConfig.responseMimeType = "application/json";
    if (thinkMode === "level_minimal") {
      generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
    } else if (thinkMode === "budget_zero" && !isGemma) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 40000);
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
        const backoffMs = 14000 + Math.floor(Math.random() * 5000);
        _modelCooldownUntil.set(modelRateKey(apiKey, model), Date.now() + backoffMs);
        const tErr = new TranslationError(`Model ${model} phản hồi quá chậm (>40s).`);
        tErr.isTimeout = true;
        tErr.isOverloaded = true;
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
        /responseMimeType|response_mime_type|json.*mime|mime.*json|JSON mode/i.test(text)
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
      throw new QuotaExceededError(`Model ${model} chạm giới hạn (429) khi gọi text-only.`);
    }
    if (!res.ok) {
      if (res.status === 503 || res.status === 500 || text.includes("UNAVAILABLE")) {
        const backoffMs = 14000 + Math.floor(Math.random() * 5000);
        _modelCooldownUntil.set(modelRateKey(apiKey, model), Date.now() + backoffMs);
        const ovErr = new TranslationError(`Gemini text-only lỗi (${res.status}): ${text.slice(0, 180)}`);
        ovErr.isOverloaded = true;
        ovErr.httpStatus = res.status || 503;
        throw ovErr;
      }
      throw new TranslationError(`Gemini text-only lỗi (${res.status}): ${text.slice(0, 180)}`);
    }

    const json = JSON.parse(text);
    const candidate = json?.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    const finishReason = candidate?.finishReason || "";
    const blockReason = json?.promptFeedback?.blockReason || "";
    const partsCount = parts.length;
    const thoughtParts = parts.filter((p) => p?.thought).length;
    const out = parts
      .filter((p) => p && !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n")
      .trim();
    const rawPreview = out.slice(0, 200);

    if (!out || out.length < 15) {
      console.warn("[DEBUG_EMPTY_AI]", {
        model,
        finishReason,
        blockReason,
        partsCount,
        thoughtParts,
        rawPreview,
        mode: "text_only"
      });
    }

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
      const emptyErr = new TranslationError(`Model ${model} trả nội dung rỗng khi xử lý văn bản.`);
      emptyErr.finishReason = finishReason;
      emptyErr.blockReason = blockReason;
      emptyErr.rawPreview = rawPreview;
      emptyErr.partsCount = partsCount;
      emptyErr.thoughtParts = thoughtParts;
      throw emptyErr;
    }
    // Verify JSON structure before returning
    extractJson(out);
    return {
      rawText: out,
      tokensUsed,
      usageMeta,
      usedModel: model,
      finishReason,
      blockReason,
      rawPreview,
      partsCount,
      thoughtParts
    };
  };

  // Pass 1: try all non-cooling-down, non-RPM-capped high-quota models
  for (const model of highQuotaChain) {
    if (isModelCoolingDown(apiKey, model) || isModelNearRpmCap(apiKey, model)) continue;
    triedModels.push(model);
    try {
      await paceModelRequest(apiKey, model);
      recordModelRequest(apiKey, model);
      const res = await sendTextOnlyOnce(model);
      return { ...res, triedModels, attemptDurationMs: Date.now() - startedAt };
    } catch (err) {
      lastError = err;
      if (err?.isGlobalBadRequest) {
        err.triedModels = triedModels;
        err.attemptDurationMs = Date.now() - startedAt;
        throw err;
      }
    }
  }

  // Pass 2: wait up to 22s for soonest-recovering high-quota model(s) before falling back
  const maxPass2Wait = 22000;
  const sortedByCooldown = [...highQuotaChain].sort(
    (a, b) =>
      (_modelCooldownUntil.get(modelRateKey(apiKey, a)) || 0) -
      (_modelCooldownUntil.get(modelRateKey(apiKey, b)) || 0)
  );
  for (const cand of sortedByCooldown.slice(0, 2)) {
    const rk = modelRateKey(apiKey, cand);
    const waitMs = (_modelCooldownUntil.get(rk) || 0) - Date.now();
    if (waitMs > maxPass2Wait) break;
    if (waitMs > 0) {
      const jitter = 800 + Math.floor(Math.random() * 1000);
      await sleep(Math.min(maxPass2Wait, Math.max(1500, waitMs + jitter)));
    }
    if (isModelNearRpmCap(apiKey, cand)) continue;
    triedModels.push(cand);
    try {
      await paceModelRequest(apiKey, cand);
      recordModelRequest(apiKey, cand);
      const res = await sendTextOnlyOnce(cand);
      return { ...res, triedModels, attemptDurationMs: Date.now() - startedAt };
    } catch (err) {
      lastError = err;
      if (err?.isGlobalBadRequest) {
        err.triedModels = triedModels;
        err.attemptDurationMs = Date.now() - startedAt;
        throw err;
      }
    }
  }

  // Pass 3: last-resort 20-RPD fallback models (max 2 attempts) only when all high-quota models failed
  let lowTries = 0;
  for (const model of lowQuotaChain) {
    if (lowTries >= 2) break;
    if (isModelCoolingDown(apiKey, model) || isModelNearRpmCap(apiKey, model)) continue;
    lowTries++;
    triedModels.push(model);
    try {
      await paceModelRequest(apiKey, model);
      recordModelRequest(apiKey, model);
      const res = await sendTextOnlyOnce(model);
      return { ...res, triedModels, attemptDurationMs: Date.now() - startedAt };
    } catch (err) {
      lastError = err;
      if (err?.isGlobalBadRequest) {
        err.triedModels = triedModels;
        err.attemptDurationMs = Date.now() - startedAt;
        throw err;
      }
    }
  }

  const listStr = triedModels.join(", ") || highQuotaChain.join(", ");
  const lastMsg = lastError?.message ? ` (${lastError.message.slice(0, 120)})` : "";
  const finalErr = new QuotaExceededError(
    `Tất cả model text-only đang quá tải (503) hoặc tạm nghỉ [${listStr}]${lastMsg}`
  );
  finalErr.triedModels = triedModels;
  finalErr.attemptDurationMs = Date.now() - startedAt;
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

const VI_DIACRITIC_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
const PURE_SFX_RE =
  /^(?:[*~•·\-–—\s]*(?:z{2,}|crack|cracks|br{2,}|slam|ka-?slam|bam|tap|vrr+|pshu+|shh+|rattling|plap|shake|thump|clack|click|beep|drip|swish|whoosh|thud|bonk|smack|snap|pop|creak|rustle|ding|ring|buzz|hum+|sizzle|splash|boom|bang|pow|wham|clank|clang|tug|twitch|shiver|tremble|gulp|sigh|huff|puff|pant|gasp|sniff|cough|yawn|snore|munch|chomp|slurp|sip|glug|pat|poke|rub|scratch|flinch|jolt|ba-?dump|doki|fwip|fwoosh|shing|zoom|skid|screech|crunch|squish|squelch|plop|bloop|boing|boop|honk|step|stomp|shuffle|knock|ding-?dong|tick|tock|tap\s+tap|pat\s+pat|knock\s+knock|doki\s+doki)[!?.,…*~]*\s*)+$/i;

function isPureSfxText(text) {
  const s = String(text || "").trim();
  if (!s) return true;
  if (VI_DIACRITIC_RE.test(s)) return false;
  if (s.length <= 24) {
    if (/^\*[a-z\s\-!?.,…]{1,18}\*?$/i.test(s)) return true;
    if (PURE_SFX_RE.test(s)) return true;
  }
  return false;
}

const EN_COMMON_WORD_RE = /\b(the|you|your|you'll|you're|i'm|i've|we|we're|they|this|that|what|want|have|has|had|will|would|could|should|just|but|if|for|from|with|then|now|all|are|is|was|were|not|don't|didn't|can't|won't|take|make|know|think|look|see|go|come|get|like|still|better|responsibility|please|sorry|thank|wait|stop|really|actually|maybe|never|always|nothing|something|everyone|someone|anything|everything|because|before|after|about|again|here|there|where|when|why|how|very|much|more|full|lines|guess|hurt|need|must|only|been|being|doing|going|coming|okay|ok|listen|besides|anyway|however|though|well|right|sure|fine|hey|man|guy|girl|dude|damn|hell|stupid|idiot|crazy|mean|believe|promise|course|sense|problem|matter|mind|care|point|thing|stuff|way|time|school|trip|home|room|face|hand|head|eyes|tell|told|said|say|ask|asked|let|leave|stay|keep|give|gave|feel|felt|seems|seem|even|ever|already|enough|quite|pretty|little|whole|other|another|first|last|next|same|both|either|neither|without|through|around|between|during|under|over)\b/i;

const EN_SHORT_ECHO_RE = /^(?:what|huh|wait|stop|sorry|thanks|thank you|please|really|why|no|yes|yeah|nope|yep|okay|ok|fine|sure|hey|hello|hi|goodbye|bye|sealed|shut up|come on|i see|excuse me|who|where|when|how|maybe|never|nothing|right|wrong|true|false|help|run|look|listen|enough|whatever|seriously|actually|of course|no way|hold on|my bad|good|bad|nice|great|wow|whoa|oops|ouch|besides|anyway|however|well|still|indeed|exactly|obviously|apparently|probably|definitely|honestly|frankly|basically|literally|wait a sec|hold it|oh man|oh no|oh well|damn|damn it|shut it|get out|let's go|never mind|forget it|not yet|not really|all right|alright)[!?.,…\s]*$/i;

function isUntranslatedEnglish(text) {
  const s = String(text || "").trim();
  if (!s || VI_DIACRITIC_RE.test(s) || isPureSfxText(s)) return false;
  if (EN_SHORT_ECHO_RE.test(s)) return true;
  const words = s.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) || [];
  if (words.length === 0) return false;
  if (EN_COMMON_WORD_RE.test(s)) {
    if (words.length >= 2) return true;
    // Catch standalone 1-word English discourse markers like "BESIDES," or "HOWEVER..."
    if (/^(?:besides|anyway|however|actually|seriously|honestly|probably|definitely|obviously|apparently|whatever|listen|enough|alright|really|sorry|please|thanks|wait|stop)[!?.,…\s]*$/i.test(s)) {
      return true;
    }
  }
  if (words.length < 2) return false;
  if (words.length === 2 && s.replace(/[^A-Za-z]/g, "").length < 7) return false;
  // Multi-word ASCII English sentence (with punctuation or >= 3 words) without any Vietnamese diacritics
  const hasSentencePunct = /[,!?;.]/.test(s);
  if (words.length >= 3 || (words.length === 2 && hasSentencePunct && s.length >= 8)) {
    // Allow Japanese/character names (e.g. "Kamoi-san", "Saika Sutou") when Title-Case with no common English words
    const allTitleOrName = words.every((w) => /^[A-Z][a-z]+$/.test(w)) && words.length <= 2 && !hasSentencePunct;
    if (!allTitleOrName && /[a-zA-Z]{3,}/.test(s)) return true;
  }
  return false;
}

/**
 * Fast text-only fallback pass (0 image tokens) to translate any bubble where the vision model
 * accidentally echoed raw English instead of Vietnamese. Zero cost when all bubbles are translated.
 */
async function repairUntranslatedEnglishBubbles({
  settings,
  bubbles,
  comicType = "manga",
  glossary = [],
  pronounRules = [],
  exhaustedModels = new Set(),
  onRawUsage = null,
  onRequestAttempt = null
}) {
  const badIndices = [];
  for (let i = 0; i < bubbles.length; i++) {
    if (isUntranslatedEnglish(bubbles[i]?.text_vi)) {
      badIndices.push(i);
    }
  }
  if (!badIndices.length) return 0;

  const lines = badIndices.map((idx, n) => `${n + 1}. ${String(bubbles[idx].text_vi).trim()}`).join("\n");
  const terms = selectTopGlossary(glossary, 15).map((g) => `${g.source}=${g.target}`).join(",");
  const pRules = Array.isArray(pronounRules)
    ? pronounRules.map((r) => String(r || "").trim()).filter(Boolean).slice(0, 6).join("; ")
    : "";
  const prompt = `Dịch các câu thoại ${comicType} tiếng Anh sau sang TIẾNG VIỆT tự nhiên, súc tích, đúng sắc thái (cấm giữ tiếng Anh gốc):
${pRules ? `Xưng hô: ${pRules}\n` : ""}${terms ? `Từ điển: ${terms}\n` : ""}${lines}
CHỈ trả JSON đúng ${badIndices.length} phần tử: {"t":["bản dịch 1",...]}`;

  try {
    const res = await callGeminiTextOnly(settings, prompt, exhaustedModels, onRawUsage, onRequestAttempt);
    const parsed = extractJson(res.rawText);
    const arr = Array.isArray(parsed?.t) ? parsed.t : [];
    let fixed = 0;
    for (let n = 0; n < badIndices.length; n++) {
      const nextVi = String(arr[n] || "").trim();
      if (nextVi && !isUntranslatedEnglish(nextVi)) {
        bubbles[badIndices[n]].text_vi = nextVi;
        fixed++;
      }
    }
    if (fixed > 0) {
      console.debug(`[CTH] Auto-repaired ${fixed}/${badIndices.length} untranslated English bubble(s) via text-only pass.`);
    }
    return fixed;
  } catch (err) {
    console.warn("[CTH] repairUntranslatedEnglishBubbles skipped:", err?.message || err);
    return 0;
  }
}

/**
 * Pure text-only batch translator for Hybrid Local AI mode (0 image tokens!).
 * Accepts 1..5 pages of OCR'd comic text blocks from the local RTX neural detector+OCR,
 * fixes minor OCR typos from story context, and translates all blocks naturally into Vietnamese
 * in a single lightweight request (dramatically cutting RPM/429 & 503 errors!).
 */
export async function translateLocalBlocksTextOnly({
  settings,
  pagesPayload = [],
  comicType = "manga",
  genre = "",
  glossary = [],
  prevContext = "",
  seriesProfile = "",
  worldSummary = "",
  pronounRules = [],
  corrections = [],
  exhaustedModels = new Set(),
  onRawUsage = null,
  onRequestAttempt = null
}) {
  const flatItems = [];
  for (const pg of pagesPayload) {
    const pIdx = Number(pg?.pageIndex || 0);
    const blks = Array.isArray(pg?.blocks) ? pg.blocks : [];
    for (const b of blks) {
      const orig = String(b?.text_orig || "").trim();
      if (!orig) continue;
      const key = `p${pIdx}_${b.id}`;
      flatItems.push({ key, pageIndex: pIdx, id: b.id, text_orig: orig });
    }
  }
  if (!flatItems.length) {
    return {
      translations: {},
      context_summary: prevContext || "",
      glossary_updates: [],
      tokensUsed: 0,
      usageMeta: null,
      usedModel: ""
    };
  }

  const typeKey = String(comicType || settings.comicType || "manga").toLowerCase();
  const pronounHint = COMIC_PRONOUN_ANCHORS[typeKey] || COMIC_PRONOUN_ANCHORS.manga;
  const glossaryLines = selectTopGlossary(glossary || [], 25)
    .map((g) => (g.note ? `${g.source}=${g.target}(${String(g.note).slice(0, 20)})` : `${g.source}=${g.target}`))
    .join(", ");
  const pRules = Array.isArray(pronounRules)
    ? pronounRules.map((r) => String(r || "").trim()).filter(Boolean).slice(0, 8).join("; ")
    : "";
  const corrLines = Array.isArray(corrections)
    ? corrections
        .filter((c) => c && c.before && c.after)
        .slice(-4)
        .map((c) => `${String(c.before).slice(0, 45)}→${String(c.after).slice(0, 45)}`)
        .join("; ")
    : "";

  const ctxSummary = [worldSummary, seriesProfile, prevContext]
    .map((x) => String(x || "").trim())
    .filter(Boolean)
    .join(" | ")
    .slice(0, 320);

  const linesText = flatItems.map((it) => `${it.key}: ${it.text_orig}`).join("\n");
  const prompt = `Bạn là biên dịch viên truyện tranh (${typeKey}, thể loại: ${genre || "đời thường"}) chuyên nghiệp sang TIẾNG VIỆT tự nhiên, súc tích, đúng xưng hô (${pronounHint}).
${ctxSummary ? `Bối cảnh (chỉ tham khảo xưng hô/cốt truyện): ${ctxSummary}\n` : ""}${pRules ? `Xưng hô cố định: ${pRules}\n` : ""}${glossaryLines ? `Từ điển: ${glossaryLines}\n` : ""}${corrLines ? `Tránh lỗi cũ: ${corrLines}\n` : ""}QUY TẮC:
1. Văn bản đầu vào được đọc từ Local OCR nên đôi lúc dính chữ hoặc sai 1-2 ký tự nhỏ (vd: "SO,THEKARAOKE", "HWcan't", "MUICH") — hãy tự hiểu đúng câu gốc theo ngữ cảnh rồi dịch thật mượt, ngắn gọn vừa bóng thoại.
2. Dịch ĐỦ tất cả ${flatItems.length} khóa bên dưới sang TIẾNG VIỆT (cấm để nguyên tiếng Anh/Nhật/Hàn/Trung).
3. CHỈ trả về JSON hợp lệ dạng: {"t":{"p1_loc_1":"bản dịch 1",...},"c":"tóm tắt diễn biến mới ≤14 từ","u":[["Tên/Thuật ngữ gốc","Tiếng Việt"]]}

DANH SÁCH THOẠI GỐC:
${linesText}`;

  const res = await callGeminiTextOnly(settings, prompt, exhaustedModels, onRawUsage, onRequestAttempt);
  const parsed = extractJson(res.rawText);
  const rawMap = parsed?.t && typeof parsed.t === "object" ? parsed.t : parsed && typeof parsed === "object" ? parsed : {};
  const translations = {};
  for (const it of flatItems) {
    const val = String(rawMap[it.key] ?? rawMap[it.id] ?? "").trim();
    if (val) translations[it.key] = val;
  }

  let totalTokens = Number(res.tokensUsed || 0);
  // Auto-repair any keys dropped by the model or echoed back in raw English
  const missingItems = flatItems.filter(
    (it) => !translations[it.key] || isUntranslatedEnglish(translations[it.key])
  );
  if (missingItems.length > 0 && missingItems.length < flatItems.length) {
    const repairLines = missingItems.map((it) => `${it.key}: ${it.text_orig}`).join("\n");
    const repairPrompt = `Dịch BỔ SUNG đúng ${missingItems.length} khóa còn sót sau sang TIẾNG VIỆT tự nhiên, súc tích (cấm giữ tiếng Anh gốc; ${pronounHint}).
${pRules ? `Xưng hô cố định: ${pRules}\n` : ""}${glossaryLines ? `Từ điển: ${glossaryLines}\n` : ""}CHỈ trả JSON hợp lệ: {"t":{"key":"bản dịch",...}}

DANH SÁCH CẦN DỊCH:
${repairLines}`;
    try {
      const repRes = await callGeminiTextOnly(settings, repairPrompt, exhaustedModels, onRawUsage, onRequestAttempt);
      totalTokens += Number(repRes.tokensUsed || 0);
      const repParsed = extractJson(repRes.rawText);
      const repMap = repParsed?.t && typeof repParsed.t === "object" ? repParsed.t : repParsed && typeof repParsed === "object" ? repParsed : {};
      for (const it of missingItems) {
        const repVal = String(repMap[it.key] ?? repMap[it.id] ?? "").trim();
        if (repVal && !isUntranslatedEnglish(repVal)) {
          translations[it.key] = repVal;
        }
      }
    } catch (repErr) {
      console.warn("[CTH][LocalAI] Repair missing/English keys skipped:", repErr?.message || repErr);
    }
  }

  const rawGlossary = Array.isArray(parsed?.u)
    ? parsed.u
        .map((pair) =>
          Array.isArray(pair) && pair.length >= 2
            ? { source: String(pair[0] || "").trim(), target: String(pair[1] || "").trim(), note: String(pair[2] || "").trim() }
            : null
        )
        .filter((g) => g && g.source && g.target)
    : [];

  return {
    translations,
    context_summary: String(parsed?.c || prevContext || "").trim(),
    glossary_updates: rawGlossary,
    tokensUsed: totalTokens,
    usageMeta: res.usageMeta || null,
    usedModel: res.usedModel || "",
    triedModels: Array.isArray(res.triedModels) ? res.triedModels : [],
    attemptDurationMs: Number(res.attemptDurationMs || 0)
  };
}
