// Register this Hub view with background.js so clicking the overlay "Hub" button toggles it open/closed cleanly
try {
  const _hubPort = chrome.runtime.connect({ name: "cth-hub-panel" });
  _hubPort.onMessage.addListener((msg) => {
    if (msg?.type === "CLOSE_HUB") {
      window.close();
    }
  });
} catch {
  // non-fatal
}

function sendBg(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!resp || !resp.ok) return reject(new Error(resp?.error || "Lỗi kết nối background"));
      resolve(resp);
    });
  });
}

async function sendToActiveTab(payload) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("Không tìm thấy tab đang mở.");
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tab.id, payload, (resp) => {
      if (chrome.runtime.lastError) {
        reject(new Error("Hãy tải lại trang truyện (F5) rồi thử bấm lại nhé!"));
        return;
      }
      resolve(resp);
    });
  });
}

let currentSettings = {};

function renderQuota(quota) {
  const box = document.getElementById("quota-box");
  if (!box) return;
  const label = document.getElementById("quota-label");
  const pct = document.getElementById("quota-pct");
  const fill = document.getElementById("quota-fill");
  if (!label || !pct || !fill) return;

  const usedReqs = Number(quota.usedRequests || 0).toLocaleString("vi-VN");
  const rpdLimit = Number(quota.dailyRpdLimit || 14400).toLocaleString("vi-VN");
  const usedTok = Number(quota.usedTokens || 0).toLocaleString("vi-VN");

  box.className = "quota-box";
  if (quota.isReached) {
    box.classList.add("reached");
    label.textContent = `⛔ Đã hết RPD hôm nay: ${usedReqs} / ${rpdLimit} lượt (${usedTok} tok)`;
  } else if (quota.isWarning) {
    box.classList.add("warn");
    label.textContent = `⚠ Sắp hết RPD: ${usedReqs} / ${rpdLimit} lượt (${usedTok} tok)`;
  } else {
    label.textContent = `Hôm nay (PT): ${usedReqs} / ${rpdLimit} RPD • ${usedTok} tok`;
  }
  pct.textContent = `${quota.percent}%`;
  fill.style.width = `${quota.percent}%`;
}

function attachInlineConfirm(btn, defaultLabel, confirmLabel, onConfirm) {
  let armed = false;
  let timer = null;
  btn.textContent = defaultLabel;
  btn.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      btn.textContent = confirmLabel;
      btn.style.background = "#dc2626";
      btn.style.color = "#fff";
      timer = setTimeout(() => {
        armed = false;
        btn.textContent = defaultLabel;
        btn.style.background = "";
        btn.style.color = "";
      }, 3000);
      return;
    }
    clearTimeout(timer);
    armed = false;
    btn.textContent = defaultLabel;
    btn.style.background = "";
    btn.style.color = "";
    await onConfirm();
  });
}

let activeSeriesFilter = "all"; // "all" | "manga" | "manhwa_manhua"
const expandedSeriesSet = new Set();
let latestSeriesLibrary = {};

function getSeriesGroup(comicType) {
  const t = String(comicType || "").toLowerCase();
  return t === "manhwa" || t === "manhua" ? "manhwa_manhua" : "manga";
}

function updateSeriesFilterButtons(mangaCount, manhwaCount) {
  const total = mangaCount + manhwaCount;
  const bAll = document.getElementById("series-filter-all");
  const bManga = document.getElementById("series-filter-manga");
  const bManhwa = document.getElementById("series-filter-manhwa");
  if (bAll) {
    bAll.textContent = `Tất cả (${total})`;
    bAll.classList.toggle("active", activeSeriesFilter === "all");
  }
  if (bManga) {
    bManga.textContent = `1. Manga (${mangaCount})`;
    bManga.classList.toggle("active", activeSeriesFilter === "manga");
  }
  if (bManhwa) {
    bManhwa.textContent = `2. Manhwa/Manhua (${manhwaCount})`;
    bManhwa.classList.toggle("active", activeSeriesFilter === "manhwa_manhua");
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatChapterShortTitle(rawTitle, seriesTitle) {
  const t = String(rawTitle || "").trim();
  if (!t) return "Chapter";
  const st = String(seriesTitle || "").trim();
  if (st && t.toLowerCase().startsWith(st.toLowerCase())) {
    const rest = t.slice(st.length).replace(/^[\s\-–—:|•]+/, "").trim();
    if (rest) return rest;
  }
  const m = t.match(/(?:chapter|chap|ch\.?)\s*\d+(?:\.\d+)?/i);
  if (m) return m[0];
  return t;
}

function buildSeriesCard(s) {
  const chaps = Object.values(s.chapters || {});
  const withPages = chaps.filter((c) => Number(c?.translatedPages || 0) > 0).length;
  const translatedChaps = withPages > 0 ? withPages : chaps.length;
  const latestChap = chaps[chaps.length - 1];
  const totalPages = chaps.reduce((sum, c) => sum + (c.translatedPages || 0), 0);
  const group = getSeriesGroup(s.comicType);
  const bible = s.bible && typeof s.bible === "object" ? s.bible : {};
  const fastModeOverride =
    bible.fastModeOverride === true
      ? true
      : bible.fastModeOverride === false
        ? false
        : null;
  const notes = Array.isArray(bible.worldNotes) ? bible.worldNotes.filter(Boolean) : [];
  const hasUsableMemory = Boolean(
    String(bible.protagonist || "").trim() ||
      String(bible.setting || "").trim() ||
      notes.length >= 3 ||
      (s.glossary || []).length >= 3
  );
  const fastModeActive =
    hasUsableMemory &&
    (fastModeOverride === true || (fastModeOverride !== false && translatedChaps >= 10));
  const progressPct = Math.min(100, Math.round((translatedChaps / 10) * 100));
  const remaining = Math.max(0, 10 - translatedChaps);
  const isExpanded = expandedSeriesSet.has(s.title);

  const card = document.createElement("div");
  card.className = "card";
  card.innerHTML = `
    <div class="card-title"></div>
    <div class="series-card-badges">
      <span class="series-badge ${group === "manhwa_manhua" ? "manhwa" : "manga"}">${group === "manhwa_manhua" ? "Manhwa / Manhua" : "Manga"}</span>
      <span class="series-badge ${fastModeActive ? "fast" : "learn"}">${fastModeActive ? "⚡ Dịch Nhanh" : `🧠 Học ngữ cảnh ${translatedChaps}/10 chap`}</span>
    </div>
    <div class="card-meta">Tổng: <b>${translatedChaps} chap</b> • ${totalPages} lượt dịch • ${(s.glossary || []).length} thuật ngữ xưng hô<br/>Cập nhật: ${s.updatedAt || ""}</div>
    ${fastModeActive ? "" : `
      <div class="series-prog-wrap">
        <div class="series-prog-top">
          <span>Ngữ cảnh nhân vật &amp; môi trường</span>
          <span>Còn ${remaining} chap → Dịch Nhanh</span>
        </div>
        <div class="series-prog-bar"><div class="series-prog-fill" style="width:${progressPct}%;"></div></div>
      </div>
    `}
    <div class="card-actions" style="flex-wrap:wrap;">
      <button type="button" class="btn btn-primary btn-small open-btn">Đọc tiếp</button>
      <button type="button" class="btn btn-small toggle-drawer-btn">${isExpanded ? "Thu gọn" : `Chap & Hồ sơ (${translatedChaps})`}</button>
      <select class="series-type-select" title="Loại truyện chi tiết" style="padding:3px 6px;font-size:11px;border-radius:6px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;">
        <option value="manga" ${String(s.comicType || "manga").toLowerCase() === "manga" ? "selected" : ""}>Manga</option>
        <option value="4koma" ${String(s.comicType || "").toLowerCase() === "4koma" ? "selected" : ""}>4-koma</option>
        <option value="manhwa" ${String(s.comicType || "").toLowerCase() === "manhwa" ? "selected" : ""}>Manhwa</option>
        <option value="manhua" ${String(s.comicType || "").toLowerCase() === "manhua" ? "selected" : ""}>Manhua</option>
        <option value="comic" ${String(s.comicType || "").toLowerCase() === "comic" ? "selected" : ""}>Comic</option>
      </select>
      <button type="button" class="btn btn-small del-btn">Xóa</button>
    </div>
    <div class="series-drawer${isExpanded ? " open" : ""}">
      <div class="series-bible-box">
        <div style="font-size:11px;font-weight:700;color:#93c5fd;margin-bottom:3px;">Hồ sơ bộ truyện (tiết kiệm token khi Dịch Nhanh)</div>
        <label style="margin-top:2px;">Nhân vật chính &amp; xưng hô</label>
        <input type="text" class="bible-protagonist" placeholder="vd: Sung Jin-Woo (anh/em với Cha Hae-In, gọi Hệ thống)" />
        <label>Môi trường / Bối cảnh</label>
        <input type="text" class="bible-setting" placeholder="vd: Thế giới thợ săn hiện đại, hầm ngục quái vật" />
        <label>Thể loại riêng của bộ (cách nhau bởi dấu phẩy, tối đa 5)</label>
        <input type="text" class="bible-genres" placeholder="vd: Học đường, Hài hước, Lãng mạn" />
        <div class="series-notes-preview"></div>
        <div class="series-learned-extra" style="font-size:10.5px;color:#cbd5e1;margin-top:5px;line-height:1.45;"></div>
        <div style="display:flex;gap:5px;margin-top:7px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-small bible-save-btn">Lưu hồ sơ</button>
          <button type="button" class="btn btn-small bible-consolidate-btn" title="Gọi AI chưng cất thế giới, xưng hô & thuật ngữ từ lịch sử dịch">✨ AI tự tổng hợp</button>
          <button type="button" class="btn btn-small bible-mode-btn" ${!fastModeActive && !hasUsableMemory ? 'disabled title="Cần dịch ít nhất 1 chap để có bộ nhớ ngữ cảnh trước"' : ""}>${fastModeActive ? "🔄 Học thêm ngữ cảnh" : "⚡ Bật Dịch Nhanh sớm"}</button>
        </div>
        <div class="hint bible-msg" style="margin:4px 0 0;font-size:10.5px;"></div>
      </div>
      <div style="font-size:11px;font-weight:700;color:#cbd5e1;margin-bottom:4px;">Danh sách chap đã dịch (${chaps.length})</div>
      <div class="series-chap-list"></div>
    </div>
  `;

  card.querySelector(".card-title").textContent = s.title;
  const protInput = card.querySelector(".bible-protagonist");
  const setInput = card.querySelector(".bible-setting");
  const genresInput = card.querySelector(".bible-genres");
  protInput.value = String(bible.protagonist || "");
  setInput.value = String(bible.setting || "");
  genresInput.value = Array.isArray(s.genres) ? s.genres.join(", ") : "";
  const notesEl = card.querySelector(".series-notes-preview");
  notesEl.textContent = notes.length
    ? `AI đã ghi nhớ (${notes.length}): ${notes.slice(-3).join(" • ")}`
    : "Chưa có ghi chú tự động — hãy dịch thêm vài chap để AI tự tổng hợp.";

  const extraEl = card.querySelector(".series-learned-extra");
  const extraParts = [];
  if (bible.worldSummary) {
    extraParts.push(`<b>Thế giới:</b> ${escapeHtml(String(bible.worldSummary))}`);
  }
  const pRules = Array.isArray(bible.pronounRules) ? bible.pronounRules.filter(Boolean) : [];
  if (pRules.length) {
    extraParts.push(`<b>Xưng hô (${pRules.length}):</b> ${pRules.slice(0, 5).map((r) => escapeHtml(String(r))).join(" • ")}`);
  }
  const glList = Array.isArray(s.glossary) ? s.glossary : [];
  if (glList.length) {
    const topGl = [...glList]
      .sort((a, b) => (b?.pinned ? 1 : 0) - (a?.pinned ? 1 : 0) || (b?.hits || 0) - (a?.hits || 0))
      .slice(0, 8)
      .map((g) => `${g?.pinned ? "📌 " : ""}${escapeHtml(String(g?.source || ""))}=${escapeHtml(String(g?.target || ""))}`);
    extraParts.push(`<b>Thuật ngữ (${glList.length}):</b> ${topGl.join(", ")}${glList.length > 8 ? "..." : ""}`);
  }
  const corrs = Array.isArray(bible.corrections) ? bible.corrections : [];
  if (corrs.length) {
    extraParts.push(`<b>Đã học sửa tay (${corrs.length}):</b> ${corrs.slice(-2).map((c) => `${escapeHtml(String(c.before || "").slice(0, 18))} → ${escapeHtml(String(c.after || "").slice(0, 18))}`).join(" • ")}`);
  }
  extraEl.innerHTML = extraParts.join("<br/>");

  const chapListEl = card.querySelector(".series-chap-list");
  if (!chaps.length) {
    chapListEl.innerHTML = `<div class="hint" style="margin:0;">Chưa có chap nào.</div>`;
  } else {
    for (const c of [...chaps].reverse()) {
      const row = document.createElement("div");
      row.className = "series-chap-item";
      row.innerHTML = `
        <div class="series-chap-info">
          <div class="series-chap-title"></div>
          <div class="series-chap-meta"></div>
        </div>
        <button type="button" class="btn btn-small chap-open-btn">Mở</button>
      `;
      const titleEl = row.querySelector(".series-chap-title");
      titleEl.textContent = formatChapterShortTitle(c.title, s.title);
      titleEl.title = c.title || "";
      row.querySelector(".series-chap-meta").textContent = `${c.translatedPages || 0} lượt dịch • ${c.updatedAt || ""}`;
      row.querySelector(".chap-open-btn").addEventListener("click", () => {
        if (c.url) chrome.tabs.create({ url: c.url });
      });
      chapListEl.appendChild(row);
    }
  }

  card.querySelector(".open-btn").addEventListener("click", () => {
    if (latestChap?.url) chrome.tabs.create({ url: latestChap.url });
  });

  const drawer = card.querySelector(".series-drawer");
  const toggleBtn = card.querySelector(".toggle-drawer-btn");
  toggleBtn.addEventListener("click", () => {
    const open = drawer.classList.toggle("open");
    if (open) expandedSeriesSet.add(s.title);
    else expandedSeriesSet.delete(s.title);
    toggleBtn.textContent = open ? "Thu gọn" : `Chap & Hồ sơ (${translatedChaps})`;
  });

  card.querySelector(".series-type-select").addEventListener("change", async (e) => {
    const nextType = e.currentTarget.value || "manga";
    const resp = await sendBg({
      type: "UPDATE_SERIES_META",
      seriesTitle: s.title,
      patch: { comicType: nextType }
    });
    renderSeries(resp.seriesLibrary);
  });

  card.querySelector(".bible-save-btn").addEventListener("click", async () => {
    const msg = card.querySelector(".bible-msg");
    try {
      const genres = genresInput.value
        .split(",")
        .map((g) => g.trim())
        .filter(Boolean)
        .slice(0, 5);
      const resp = await sendBg({
        type: "UPDATE_SERIES_META",
        seriesTitle: s.title,
        patch: {
          protagonist: protInput.value.trim(),
          setting: setInput.value.trim(),
          genres
        }
      });
      latestSeriesLibrary = resp.seriesLibrary || latestSeriesLibrary;
      if (msg) {
        msg.style.color = "#86efac";
        msg.textContent = "✓ Đã lưu hồ sơ bộ truyện!";
      }
    } catch (err) {
      if (msg) {
        msg.style.color = "#fca5a5";
        msg.textContent = `⚠ ${err.message}`;
      }
    }
  });

  card.querySelector(".bible-consolidate-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const msg = card.querySelector(".bible-msg");
    btn.disabled = true;
    const oldTxt = btn.textContent;
    btn.textContent = "Đang tổng hợp...";
    try {
      const resp = await sendBg({ type: "CONSOLIDATE_SERIES_MEMORY", seriesTitle: s.title });
      if (resp?.seriesLibrary) renderSeries(resp.seriesLibrary);
      if (msg) {
        msg.style.color = "#86efac";
        msg.textContent = "✓ AI đã chưng cất xong hồ sơ bộ truyện!";
      }
    } catch (err) {
      if (msg) {
        msg.style.color = "#fca5a5";
        msg.textContent = `⚠ ${err.message}`;
      }
    } finally {
      btn.disabled = false;
      btn.textContent = oldTxt;
    }
  });

  card.querySelector(".bible-mode-btn").addEventListener("click", async () => {
    const nextOverride = fastModeActive ? false : true;
    const resp = await sendBg({
      type: "UPDATE_SERIES_META",
      seriesTitle: s.title,
      patch: { fastModeOverride: nextOverride }
    });
    renderSeries(resp.seriesLibrary);
  });

  attachInlineConfirm(card.querySelector(".del-btn"), "Xóa", "Xác nhận xóa?", async () => {
    expandedSeriesSet.delete(s.title);
    const resp = await sendBg({ type: "DELETE_SERIES", seriesTitle: s.title });
    renderSeries(resp.seriesLibrary);
    renderHistory(resp.history);
  });

  return card;
}

function renderSeries(seriesLibrary) {
  latestSeriesLibrary = seriesLibrary || {};
  const list = document.getElementById("series-list");
  if (!list) return;
  const entries = Object.values(latestSeriesLibrary);
  const mangaEntries = entries.filter((s) => getSeriesGroup(s.comicType) === "manga");
  const manhwaEntries = entries.filter((s) => getSeriesGroup(s.comicType) === "manhwa_manhua");
  updateSeriesFilterButtons(mangaEntries.length, manhwaEntries.length);

  list.innerHTML = "";
  if (!entries.length) {
    list.innerHTML = `<div class="hint">Chưa có bộ truyện nào. Mở một trang web truyện và bấm <b>1. Dịch toàn truyện</b> để bắt đầu!</div>`;
    return;
  }

  const appendGroup = (title, items) => {
    const head = document.createElement("div");
    head.className = "series-group-head";
    head.innerHTML = `<span>${title}</span><span>${items.length} bộ</span>`;
    list.appendChild(head);
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "hint";
      empty.style.margin = "2px 0 8px";
      empty.textContent = "Chưa có bộ truyện nào trong nhóm này.";
      list.appendChild(empty);
      return;
    }
    for (const s of items) {
      list.appendChild(buildSeriesCard(s));
    }
  };

  if (activeSeriesFilter === "manga") {
    appendGroup("📖 1. Manga (Nhật)", mangaEntries);
  } else if (activeSeriesFilter === "manhwa_manhua") {
    appendGroup("🎨 2. Manhwa / Manhua", manhwaEntries);
  } else {
    appendGroup("📖 1. Manga (Nhật)", mangaEntries);
    appendGroup("🎨 2. Manhwa / Manhua", manhwaEntries);
  }
}

function renderHistory(history) {
  const list = document.getElementById("history-list");
  list.innerHTML = "";

  if (!history || !history.length) {
    list.innerHTML = `<div class="hint">Chưa có lịch sử dịch nào.</div>`;
    return;
  }

  for (const h of history) {
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="card-title"></div>
      <div class="card-meta"></div>
      <div class="card-actions" style="flex-wrap:wrap;">
        <button class="btn btn-primary btn-small open-btn">Mở lại</button>
        <button class="btn btn-small del-cache-btn" title="Xóa bản dịch đã lưu của riêng chap này để dịch lại">Xóa bản dịch chap</button>
        <button class="btn btn-small del-hist-btn" title="Xóa mục lịch sử này">Xóa lịch sử</button>
      </div>
    `;
    card.querySelector(".card-title").textContent = h.chapterTitle || h.seriesTitle;
    card.querySelector(".card-meta").textContent = `${h.seriesTitle} • ${h.updatedAt}`;
    card.querySelector(".open-btn").addEventListener("click", () => {
      if (h.url) chrome.tabs.create({ url: h.url });
    });
    attachInlineConfirm(
      card.querySelector(".del-cache-btn"),
      "Xóa bản dịch chap",
      "Xóa cache chap?",
      async () => {
        const resp = await sendBg({ type: "DELETE_CHAPTER_CACHE", pageUrl: h.url });
        renderSeries(resp.seriesLibrary);
        if (resp.memoryStats) renderMemoryStats(resp.memoryStats);
        const btn = card.querySelector(".del-cache-btn");
        if (btn) btn.textContent = `Đã xóa (${resp.removedCacheCount || 0})`;
      }
    );
    attachInlineConfirm(
      card.querySelector(".del-hist-btn"),
      "Xóa lịch sử",
      "Xóa cả bản dịch?",
      async () => {
        const resp = await sendBg({
          type: "DELETE_HISTORY_ITEM",
          pageUrl: h.url,
          deleteChapterCache: true
        });
        renderHistory(resp.history);
        renderSeries(resp.seriesLibrary);
      }
    );
    list.appendChild(card);
  }
}

const COMIC_TYPE_STAT_LABELS = {
  manga: "Manga",
  "4koma": "Manga 4-koma",
  manhwa: "Manhwa",
  manhua: "Manhua",
  comic: "Comic"
};

let _latestErrorLogs = [];
let _activeLogFilter = "all";

function classifyErrorLog(l) {
  const hay = `${l?.reason || ""} ${l?.blockReason || ""} ${l?.finishReason || ""} ${(l?.triedModels || []).join(" ")} ${l?.model || ""}`;
  if (/local\+|Local AI|127\.0\.0\.1:8765|LOCAL_AI/i.test(hay)) {
    return { cat: "local", tag: "LOCAL AI", color: "#38bdf8", border: "#0369a1" };
  }
  if (/503|UNAVAILABLE|quá tải|timeout|quá chậm|AbortError/i.test(hay)) {
    const isTo = /timeout|quá chậm|AbortError/i.test(hay);
    return { cat: "503", tag: isTo ? "TIMEOUT" : "503", color: "#fb923c", border: "#9a3412" };
  }
  if (/429|RESOURCE_EXHAUSTED|giới hạn|RPD|TPM/i.test(hay)) {
    return { cat: "429", tag: "429", color: "#facc15", border: "#854d0e" };
  }
  if (Boolean(l?.blockReason) || /SAFETY|PROHIBITED|BLOCKLIST|IMAGE_SAFETY/i.test(hay)) {
    return { cat: "other", tag: "SAFETY", color: "#f472b6", border: "#9d174d" };
  }
  if (Boolean(l?.parseFailed) || /json|rỗng|trống|bad_schema|MAX_TOKENS/i.test(hay)) {
    return { cat: "other", tag: "JSON/RỖNG", color: "#c084fc", border: "#6b21a8" };
  }
  return { cat: "other", tag: "LỖI", color: "#fca5a5", border: "#7f1d1d" };
}

function renderChapterStats(stats) {
  const bar = document.getElementById("manhwa-stats-bar");
  const txt = document.getElementById("manhwa-stats-text");
  const btn = document.getElementById("btn-retry-failed");
  if (!bar || !txt || !btn) return;
  if (!stats || !stats.totalPages) {
    bar.style.display = "none";
    return;
  }
  bar.style.display = "flex";
  const label = COMIC_TYPE_STAT_LABELS[stats.comicType] || (stats.comicType ? stats.comicType.toUpperCase() : "Manhwa");
  const modeTag = stats.usedLocalAi
    ? ` • Local AI [${stats.localAiProfile || "auto"}]`
    : " • Cloud Vision";
  const failList = Array.isArray(stats.failedPageNumbers) && stats.failedPageNumbers.length
    ? ` [${stats.failedPageNumbers.slice(0, 15).join(", ")}${stats.failedPageNumbers.length > 15 ? "..." : ""}]`
    : "";
  const extraSkip = stats.skippedColorPages ? ` • bỏ màu ${stats.skippedColorPages}` : "";
  const bubPart = typeof stats.totalBubbles === "number" ? ` • ${stats.totalBubbles} vùng chữ` : "";
  const durPart = stats.totalDurationSec ? ` • ${stats.totalDurationSec}s` : "";
  const timingPart = stats.localTimingAvgMs?.total
    ? ` • ~${stats.localTimingAvgMs.total}ms/trang (det ${stats.localTimingAvgMs.detect} + ocr ${stats.localTimingAvgMs.ocr})`
    : "";
  txt.textContent = `${label}${modeTag}: tổng ${stats.totalPages} → hàng đợi ${stats.queuedPages} → đã dịch ${stats.translatedPages}${bubPart}${durPart} • trống ${stats.emptyPages || 0} • dịch bù ${stats.retriedPages || 0} • lỗi ${stats.failedPages || 0}${failList}${extraSkip}${timingPart}`;
  if (stats.failedPages > 0) {
    btn.style.display = "inline-flex";
    btn.textContent = `Dịch bù các trang lỗi (${stats.failedPages})`;
  } else {
    btn.style.display = "none";
  }
}

function renderErrorLogs(errorLogs) {
  _latestErrorLogs = Array.isArray(errorLogs) ? errorLogs : [];
  const list = document.getElementById("error-log-list");
  const summaryEl = document.getElementById("error-log-summary");
  const filtersEl = document.getElementById("error-log-filters");
  if (!list) return;
  list.innerHTML = "";
  if (!_latestErrorLogs.length) {
    if (summaryEl) summaryEl.style.display = "none";
    if (filtersEl) filtersEl.style.display = "none";
    list.innerHTML = `<div class="hint">Chưa có lỗi nào được ghi nhận.</div>`;
    return;
  }

  const counts = { all: _latestErrorLogs.length, 503: 0, 429: 0, local: 0, other: 0 };
  const classified = _latestErrorLogs.map((l) => {
    const info = classifyErrorLog(l);
    counts[info.cat] = (counts[info.cat] || 0) + 1;
    return { l, info };
  });

  if (summaryEl) {
    summaryEl.style.display = "flex";
    summaryEl.innerHTML = "";
    const pills = [
      { label: `Tổng ${counts.all}`, color: "#cbd5e1", bg: "#1e293b" },
      counts["503"] > 0 && { label: `503/Timeout: ${counts["503"]}`, color: "#fdba74", bg: "rgba(154,52,18,0.35)" },
      counts["429"] > 0 && { label: `429: ${counts["429"]}`, color: "#fde047", bg: "rgba(133,77,14,0.35)" },
      counts.local > 0 && { label: `Local AI: ${counts.local}`, color: "#7dd3fc", bg: "rgba(3,105,161,0.35)" },
      counts.other > 0 && { label: `Khác: ${counts.other}`, color: "#e9d5ff", bg: "rgba(107,33,168,0.35)" }
    ].filter(Boolean);
    for (const p of pills) {
      const span = document.createElement("span");
      span.textContent = p.label;
      span.style.cssText = `font-size:10px;font-weight:700;padding:2px 7px;border-radius:999px;color:${p.color};background:${p.bg};`;
      summaryEl.appendChild(span);
    }
  }

  if (filtersEl) {
    filtersEl.style.display = "flex";
    filtersEl.innerHTML = "";
    const filterDefs = [
      { id: "all", label: `Tất cả (${counts.all})` },
      { id: "503", label: `503/Timeout (${counts["503"]})` },
      { id: "429", label: `429 (${counts["429"]})` },
      { id: "local", label: `Local AI (${counts.local})` },
      { id: "other", label: `Khác (${counts.other})` }
    ];
    for (const f of filterDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-small";
      btn.dataset.logFilter = f.id;
      btn.textContent = f.label;
      const active = _activeLogFilter === f.id;
      btn.style.cssText = `padding:2px 7px;font-size:10px;border-radius:999px;background:${active ? "#2563eb" : "#0f172a"};color:${active ? "#fff" : "#cbd5e1"};border:1px solid ${active ? "#60a5fa" : "#334155"};font-weight:${active ? "700" : "500"};`;
      filtersEl.appendChild(btn);
    }
  }

  const shown = (_activeLogFilter === "all"
    ? classified
    : classified.filter((x) => x.info.cat === _activeLogFilter)
  ).slice(0, 40);

  if (!shown.length) {
    list.innerHTML = `<div class="hint">Không có lỗi nào thuộc nhóm đã chọn.</div>`;
    return;
  }

  for (const { l, info } of shown) {
    const card = document.createElement("div");
    card.className = "card";
    card.style.borderColor = info.border;
    const pagePart = l.pageIndex ? ` • Trang ${l.pageIndex}` : "";
    const durPart = l.attemptDurationMs ? ` • ${(l.attemptDurationMs / 1000).toFixed(1)}s` : "";
    const triedPart = Array.isArray(l.triedModels) && l.triedModels.length ? ` • [${l.triedModels.join(", ")}]` : "";
    const diagTags = [
      l.blockReason && `block=${l.blockReason}`,
      l.finishReason && `finish=${l.finishReason}`,
      l.partsCount ? `parts=${l.partsCount}(thought=${l.thoughtParts || 0})` : "",
      typeof l.parsedCount === "number" ? `parsed=${l.parsedCount}/filt=${l.filteredCount || 0}` : ""
    ].filter(Boolean).join(" ");
    const diagPart = diagTags ? ` • {${diagTags}}` : "";

    const titleEl = document.createElement("div");
    titleEl.className = "card-title";
    titleEl.style.cssText = `color:${info.color};display:flex;align-items:center;gap:6px;flex-wrap:wrap;`;
    const badge = document.createElement("span");
    badge.textContent = info.tag;
    badge.style.cssText = `font-size:9.5px;font-weight:800;padding:1px 5px;border-radius:4px;border:1px solid ${info.border};color:${info.color};background:rgba(15,23,42,0.75);`;
    const titleText = document.createElement("span");
    titleText.textContent = `${l.seriesTitle}${pagePart}${durPart}`;
    titleEl.appendChild(badge);
    titleEl.appendChild(titleText);

    const metaEl = document.createElement("div");
    metaEl.className = "card-meta";
    metaEl.textContent = `${l.reason}${diagPart}${triedPart} (${l.time})`;

    card.appendChild(titleEl);
    card.appendChild(metaEl);
    list.appendChild(card);
  }
}

const GENRE_OPTIONS = [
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

function getActiveSelectedGenres(s = currentSettings) {
  if (Array.isArray(s?.selectedGenres) && s.selectedGenres.length > 0) {
    return s.selectedGenres.slice(0, 5);
  }
  const raw = String(s?.defaultGenre || "").toLowerCase();
  const matched = GENRE_OPTIONS.filter((opt) =>
    raw
      .split(/[,/]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .some((t) => opt.toLowerCase().includes(t) || t.includes(opt.toLowerCase()))
  );
  return matched.length ? matched.slice(0, 5) : ["Hành động", "Fantasy"];
}

function renderQuickGenreChips(selectedGenres) {
  const wrap = document.getElementById("quick-genre-chips");
  const summary = document.getElementById("quick-genre-summary");
  const selected = Array.isArray(selectedGenres) && selectedGenres.length
    ? selectedGenres.slice(0, 5)
    : ["Hành động", "Fantasy"];
  if (summary) summary.textContent = `${selected.length}/5`;
  if (!wrap) return;
  wrap.innerHTML = "";

  for (const genre of GENRE_OPTIONS) {
    const isOn = selected.includes(genre);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `genre-chip${isOn ? " active" : ""}`;
    chip.textContent = isOn ? `✓ ${genre}` : genre;
    chip.addEventListener("click", async () => {
      const cur = getActiveSelectedGenres(currentSettings);
      let next;
      if (cur.includes(genre)) {
        if (cur.length <= 1) {
          const msg = document.getElementById("action-msg");
          if (msg) msg.textContent = "Cần giữ lại ít nhất 1 thể loại.";
          return;
        }
        next = cur.filter((g) => g !== genre);
      } else {
        if (cur.length >= 5) {
          const msg = document.getElementById("action-msg");
          if (msg) msg.textContent = "Tối đa 5 thể loại cùng lúc — hãy bỏ bớt 1 thẻ trước.";
          return;
        }
        next = [...cur, genre];
      }
      currentSettings.selectedGenres = next;
      currentSettings.defaultGenre = next.join(", ");
      await onQuickComicOptionChange();
    });
    wrap.appendChild(chip);
  }
}

function populateSettings(s) {
  currentSettings = { ...s };
  document.getElementById("set-provider").value = s.provider || "gemini";
  document.getElementById("set-openai-key").value = s.openaiApiKey || "";
  document.getElementById("set-openai-base").value = s.openaiBaseUrl || "https://api.openai.com/v1";
  document.getElementById("set-openai-model").value = s.openaiModel || "gpt-4o-mini";
  const limitEl = document.getElementById("set-limit");
  if (limitEl) limitEl.value = s.dailyTokenLimit || 250000;
  document.getElementById("set-warn").value = s.warnThresholdPercent || 80;
  const qType = document.getElementById("quick-comic-type");
  if (qType) qType.value = s.comicType || "manga";
  renderQuickGenreChips(getActiveSelectedGenres(s));
  document.getElementById("set-font-scale").value = s.fontScale || 1.0;
  document.getElementById("font-scale-val").textContent = `${Math.round((s.fontScale || 1) * 100)}%`;
  const localCb = document.getElementById("quick-use-local-ai");
  if (localCb) localCb.checked = s.useLocalAi !== false;
  renderLocalAiProfileUi(s.localAiProfile || "", false);
  const localUrlInput = document.getElementById("set-local-ai-url");
  if (localUrlInput) localUrlInput.value = s.localAiUrl || "http://127.0.0.1:8765";
  document.getElementById("set-skip-color").checked = s.skipColorCreditInManga !== false;
  document.getElementById("set-fast-2up").checked = Boolean(s.fastMode2UpStitch);
  document.getElementById("set-custom-target").value = s.customFontTarget || "dialogue";
  document.getElementById("custom-font-status").textContent = s.customFontName
    ? `Đang dùng font riêng: ${s.customFontName}`
    : "Đang dùng 3 font đồng bộ mặc định (Chiêu thức, Hành động, Thoại).";

  toggleProviderFields();
}

function toggleProviderFields() {
  const isGemini = document.getElementById("set-provider").value === "gemini";
  document.getElementById("gemini-fields").style.display = isGemini ? "block" : "none";
  document.getElementById("openai-fields").style.display = isGemini ? "none" : "block";
}

function renderPipeline(pipe) {
  const sec = document.getElementById("pipeline-section");
  const wrap = document.getElementById("pipeline-steps");
  if (!sec || !wrap) return;
  if (!pipe || !Array.isArray(pipe.steps) || !pipe.steps.length) {
    sec.style.display = "none";
    return;
  }
  sec.style.display = "block";
  wrap.innerHTML = "";
  for (const s of pipe.steps) {
    const row = document.createElement("div");
    row.className = `pipe-row ${s.status || "pending"}`;
    const icon = s.status === "done" ? "✓ " : s.status === "running" ? "⟳ " : s.status === "error" ? "✕ " : "";
    const secBadge = s.sec ? `<span class="pipe-time">${s.sec}s</span>` : "";
    row.innerHTML = `
      <div class="pipe-head">
        <span class="pipe-title">${icon}${s.label}</span>
        <span class="pipe-meta">${s.detail || ""} ${secBadge}</span>
      </div>
      <div class="pipe-bar"><div class="pipe-fill" style="width:${Math.max(0, Math.min(100, s.pct || 0))}%"></div></div>
    `;
    wrap.appendChild(row);
  }
}

const AI_MODEL_CATALOG = [
  { id: "gemma-4-26b-a4b-it", label: "Gemma 4 26B A4B IT", rpm: "30 RPM • 16K TPM • 14.4K RPD", defaultLimit: 16000, defaultRpd: 14400 },
  { id: "gemma-4-31b-it", label: "Gemma 4 31B IT", rpm: "30 RPM • 16K TPM • 14.4K RPD", defaultLimit: 16000, defaultRpd: 14400 },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", rpm: "15 RPM • 250K TPM • Nhanh nhất", defaultLimit: 250000, defaultRpd: 500 },
  { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite", rpm: "15 RPM • 250K TPM • Nhanh", defaultLimit: 250000, defaultRpd: 500 },
  { id: "gemini-helium", label: "Gemini Helium", rpm: "5 RPM • 250K TPM • 20 RPD", defaultLimit: 250000, defaultRpd: 20 },
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", rpm: "5 RPM • 250K TPM • 20 RPD", defaultLimit: 250000, defaultRpd: 20 },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", rpm: "5 RPM • 250K TPM • 20 RPD", defaultLimit: 250000, defaultRpd: 20 },
  { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash", rpm: "5 RPM • 250K TPM • 20 RPD", defaultLimit: 250000, defaultRpd: 20 },
  { id: "gemini-3-flash", label: "Gemini 3 Flash", rpm: "5 RPM • 250K TPM • 20 RPD", defaultLimit: 250000, defaultRpd: 20 }
];

let discoveredModelsCache = [];
let workingModelOrder = [];

const EXCLUDED_MODEL_RE = /(embedding|imagen|veo|lyria|tts|transcribe|live|aqa|nano[- ]?banana|image|genie|decision|robotics|computer[- ]?use|audio|gemma[- ]?[123]|antigravity|deep[- ]?research|latest|gemini[- ]?2\.5|gemini[- ]?2\.0|gemini[- ]?1\.5|\bpro\b|argon|carbon|neon|omni|gemini[- ]?3\.7|gemini[- ]?3\.5[- ]?flash(?!-lite)|gemini[- ]?4[- ]?helium)/i;

function buildModelDisplayList(settings = currentSettings) {
  const map = new Map();
  for (const m of AI_MODEL_CATALOG) {
    map.set(m.id, m);
  }
  for (const d of discoveredModelsCache || []) {
    if (!d?.id || map.has(d.id)) continue;
    if (EXCLUDED_MODEL_RE.test(`${d.id} ${d.label || ""}`)) continue;
    map.set(d.id, {
      id: d.id,
      label: d.label || d.id,
      rpm: d.id.includes("flash-lite") ? "Flash Lite • Free" : "AI Studio",
      defaultLimit: d.id.startsWith("gemma-4-") ? 16000 : 250000,
      defaultRpd: d.id.startsWith("gemma-4-") ? 14400 : d.id.includes("flash-lite") ? 500 : 20
    });
  }
  const preferred = workingModelOrder.length
    ? workingModelOrder
    : Array.isArray(settings?.modelOrder) && settings.modelOrder.length
      ? settings.modelOrder
      : Array.isArray(settings?.enabledModels) && settings.enabledModels.length
        ? settings.enabledModels
        : [];
  const ordered = [];
  const seen = new Set();
  for (const id of [...preferred, ...map.keys()]) {
    if (!map.has(id) || seen.has(id)) continue;
    seen.add(id);
    ordered.push(map.get(id));
  }
  workingModelOrder = ordered.map((m) => m.id);
  return ordered;
}

function formatAiStudioShort(n) {
  const v = Number(n || 0);
  if (v >= 1000000) return `${+(v / 1000000).toFixed(2)}M`;
  if (v >= 1000) return `${+(v / 1000).toFixed(v >= 10000 ? 1 : 2)}K`;
  return String(Math.round(v));
}

function updateAiModelsLiveInPlace(quota) {
  const list = document.getElementById("ai-model-list");
  if (!list || !quota?.modelQuotas) return false;
  const cards = list.querySelectorAll(".ai-card[data-model-card]");
  if (!cards.length) return false;
  const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");

  const resetBanner = document.getElementById("ai-reset-banner");
  if (resetBanner && quota?.day) {
    resetBanner.innerHTML =
      `Chu kỳ ngày AI Studio: <b>${quota.day} (PT)</b> • reset lúc <b>${quota.resetHourLocal || "15:00"} giờ VN</b> • Tổng: <b>${fmt(quota.usedRequests)}</b> RPD.<br/>` +
      `<span style="color:#94a3b8;">Hiển thị đúng 3 cột của Google AI Studio: <b>RPM (60s)</b> • <b>TPM (60s)</b> • <b>RPD (ngày)</b>.</span>`;
  }

  cards.forEach((card) => {
    const mid = card.dataset.modelCard;
    const mq = quota.modelQuotas[mid];
    if (!mq) return;
    const rpmVal = card.querySelector(".live-rpm-val");
    const rpmBar = card.querySelector(".live-rpm-bar");
    const tpmVal = card.querySelector(".live-tpm-val");
    const tpmBar = card.querySelector(".live-tpm-bar");
    const rpdVal = card.querySelector(".live-rpd-val");
    const rpdBar = card.querySelector(".live-rpd-bar");
    const tokLine = card.querySelector(".live-tok-line");
    if (rpmVal) rpmVal.textContent = `${mq.rpmUsed || 0} / ${mq.rpmLimit || 30}`;
    if (rpmBar) rpmBar.style.width = `${mq.rpmPercent || 0}%`;
    if (tpmVal) tpmVal.textContent = `${formatAiStudioShort(mq.tpmWindowTokens)} / ${formatAiStudioShort(mq.tpmLimit)}`;
    if (tpmBar) tpmBar.style.width = `${mq.tpmPercent || 0}%`;
    if (rpdVal) rpdVal.textContent = `${mq.usedRequests || 0} / ${formatAiStudioShort(mq.rpdLimit)}`;
    if (rpdBar) rpdBar.style.width = `${mq.rpdPercent || 0}%`;
    if (tokLine) {
      const statusText = mq.isDailyLocked
        ? ` • ⛔ ${mq.exhaustedReason || "Chạm RPD Google"}`
        : mq.isReached
          ? " • ⛔ Đã hết RPD"
          : mq.isWarning
            ? " • ⚠ Sắp hết RPD"
            : "";
      tokLine.innerHTML =
        `Token hôm nay: <b>${fmt(mq.usedTokens)}</b> (In: ${fmt(mq.promptTokens)} • Out: ${fmt(mq.candidatesTokens)} • Thought: ${fmt(mq.thoughtsTokens)})${statusText}`;
    }
  });
  return true;
}

function renderAiModelsTab(settings, quota) {
  const list = document.getElementById("ai-model-list");
  if (!list) return;
  const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
  const resetBanner = document.getElementById("ai-reset-banner");
  if (resetBanner && quota?.day) {
    resetBanner.innerHTML =
      `Chu kỳ ngày AI Studio: <b>${quota.day} (PT)</b> • reset lúc <b>${quota.resetHourLocal || "15:00"} giờ VN</b> • Tổng: <b>${fmt(quota.usedRequests)}</b> RPD.<br/>` +
      `<span style="color:#94a3b8;">Hiển thị đúng 3 cột của Google AI Studio: <b>RPM (60s)</b> • <b>TPM (60s)</b> • <b>RPD (ngày)</b>.</span>`;
  }
  list.innerHTML = "";
  const enabled = new Set(
    Array.isArray(settings.enabledModels) && settings.enabledModels.length
      ? settings.enabledModels
      : AI_MODEL_CATALOG.map((m) => m.id)
  );
  const limits = settings.modelTokenLimits || {};
  const rpdLimits = settings.modelRpdLimits || {};
  const modelQuotas = quota?.modelQuotas || {};

  const displayModels = buildModelDisplayList(settings);
  let lastQuotaCache = quota;

  displayModels.forEach((m, idx) => {
    const isOn = enabled.has(m.id);
    const defaultLimit = m.defaultLimit || 250000;
    const defaultRpd = m.defaultRpd || (m.id.includes("flash-lite") ? 500 : 20);
    const defaultRpm = m.id.startsWith("gemma-4-") ? 30 : m.id.includes("flash-lite") ? 15 : 5;
    const mq = modelQuotas[m.id] || {
      usedTokens: 0,
      promptTokens: 0,
      candidatesTokens: 0,
      thoughtsTokens: 0,
      usedRequests: 0,
      rpmUsed: 0,
      rpmLimit: defaultRpm,
      rpmPercent: 0,
      tpmWindowTokens: 0,
      tpmLimit: limits[m.id] || defaultLimit,
      tpmPercent: 0,
      limit: limits[m.id] || defaultLimit,
      rpdLimit: rpdLimits[m.id] || defaultRpd,
      percent: 0,
      rpdPercent: 0,
      isWarning: false,
      isReached: false,
      isDailyLocked: false,
      exhaustedReason: ""
    };
    const card = document.createElement("div");
    card.className = `ai-card${isOn ? "" : " disabled"}`;
    card.dataset.modelCard = m.id;
    const rpdColor = mq.isReached ? "#ef4444" : mq.isWarning ? "#f59e0b" : "#22c55e";
    const tpmColor = (mq.tpmPercent || 0) >= 85 ? "#f59e0b" : "#3b82f6";
    const rpmColor = (mq.rpmPercent || 0) >= 85 ? "#f59e0b" : "#60a5fa";
    const statusText = mq.isDailyLocked
      ? ` • ⛔ ${mq.exhaustedReason || "Chạm RPD Google"}`
      : mq.isReached
        ? " • ⛔ Đã hết RPD"
        : mq.isWarning
          ? " • ⚠ Sắp hết RPD"
          : "";
    const rankLabel = idx < 3 ? `#${idx + 1} Chính` : `#${idx + 1} Phụ`;

    card.innerHTML = `
      <div class="ai-head">
        <label class="ai-toggle">
          <input type="checkbox" class="ai-enable" data-model="${m.id}" ${isOn ? "checked" : ""} />
          <span>${m.label}</span>
          <span class="ai-rank-badge${idx < 3 ? " primary" : ""}">${rankLabel}</span>
        </label>
        <div class="ai-order-btns">
          <button type="button" class="btn ai-order-btn ai-move-up" title="Đưa lên ưu tiên hơn" ${idx === 0 ? "disabled" : ""}>▲</button>
          <button type="button" class="btn ai-order-btn ai-move-down" title="Đưa xuống dự phòng" ${idx === displayModels.length - 1 ? "disabled" : ""}>▼</button>
        </div>
      </div>
      <div class="ai-studio-grid">
        <div class="ai-metric-col">
          <div class="ai-metric-top"><span class="ai-metric-lbl">RPM</span><span class="ai-metric-val live-rpm-val">${mq.rpmUsed || 0} / ${mq.rpmLimit || defaultRpm}</span></div>
          <div class="quota-bar"><div class="quota-fill live-rpm-bar" style="width:${mq.rpmPercent || 0}%;background:${rpmColor};"></div></div>
        </div>
        <div class="ai-metric-col">
          <div class="ai-metric-top"><span class="ai-metric-lbl">TPM</span><span class="ai-metric-val live-tpm-val">${formatAiStudioShort(mq.tpmWindowTokens)} / ${formatAiStudioShort(mq.tpmLimit || defaultLimit)}</span></div>
          <div class="quota-bar"><div class="quota-fill live-tpm-bar" style="width:${mq.tpmPercent || 0}%;background:${tpmColor};"></div></div>
        </div>
        <div class="ai-metric-col">
          <div class="ai-metric-top"><span class="ai-metric-lbl">RPD</span><span class="ai-metric-val live-rpd-val">${mq.usedRequests || 0} / ${formatAiStudioShort(mq.rpdLimit || defaultRpd)}</span></div>
          <div class="quota-bar"><div class="quota-fill live-rpd-bar" style="width:${mq.rpdPercent || 0}%;background:${rpdColor};"></div></div>
        </div>
      </div>
      <div class="ai-limit-row" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <div style="display:flex;align-items:center;gap:5px;">
          <span>TPM:</span>
          <input type="number" class="ai-limit-input" data-model="${m.id}" min="1000" step="1000" value="${limits[m.id] || mq.tpmLimit || defaultLimit}" style="width:84px;" />
        </div>
        <div style="display:flex;align-items:center;gap:5px;">
          <span>RPD:</span>
          <input type="number" class="ai-rpd-input" data-model="${m.id}" min="1" step="5" value="${rpdLimits[m.id] || mq.rpdLimit || defaultRpd}" style="width:68px;" />
        </div>
        <button type="button" class="btn btn-small ai-sync-toggle">Đồng bộ tay</button>
      </div>
      <div class="ai-breakdown live-tok-line">Token hôm nay: <b>${fmt(mq.usedTokens)}</b> (In: ${fmt(mq.promptTokens)} • Out: ${fmt(mq.candidatesTokens)} • Thought: ${fmt(mq.thoughtsTokens)})${statusText}</div>
      <div class="ai-sync-box">
        <div style="font-size:10.5px;color:#93c5fd;margin-bottom:5px;">Nhập số <b>RPD</b> (và tổng token nếu muốn) xem trên <b>aistudio.google.com/rate-limit</b>:</div>
        <div class="ai-sync-grid">
          <input type="number" class="sync-reqs" min="0" value="${mq.usedRequests || 0}" placeholder="RPD đã dùng (vd: 16)" />
          <input type="number" class="sync-tokens" min="0" value="${mq.usedTokens || 0}" placeholder="Tổng token (tùy chọn)" />
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-primary btn-small sync-apply" style="flex:1;">Cập nhật RPD</button>
          <button type="button" class="btn btn-small sync-reset">Về 0</button>
        </div>
      </div>
    `;
    card.querySelector(".ai-move-up")?.addEventListener("click", () => {
      if (idx <= 0) return;
      const arr = [...workingModelOrder];
      [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      workingModelOrder = arr;
      renderAiModelsTab(settings, lastQuotaCache);
    });
    card.querySelector(".ai-move-down")?.addEventListener("click", () => {
      if (idx >= workingModelOrder.length - 1) return;
      const arr = [...workingModelOrder];
      [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
      workingModelOrder = arr;
      renderAiModelsTab(settings, lastQuotaCache);
    });
    card.querySelector(".ai-enable").addEventListener("change", (e) => {
      card.classList.toggle("disabled", !e.target.checked);
    });
    const syncBox = card.querySelector(".ai-sync-box");
    card.querySelector(".ai-sync-toggle").addEventListener("click", () => {
      syncBox.classList.toggle("open");
    });
    card.querySelector(".sync-apply").addEventListener("click", async () => {
      const usedTokens = Number(card.querySelector(".sync-tokens").value) || 0;
      const usedRequests = Number(card.querySelector(".sync-reqs").value) || 0;
      const resp = await sendBg({
        type: "SET_MODEL_USAGE_OVERRIDE",
        model: m.id,
        usedTokens,
        usedRequests,
        clearLock: true
      });
      renderQuota(resp.quota);
      renderAiModelsTab(currentSettings, resp.quota);
    });
    card.querySelector(".sync-reset").addEventListener("click", async () => {
      const resp = await sendBg({
        type: "SET_MODEL_USAGE_OVERRIDE",
        model: m.id,
        usedTokens: 0,
        usedRequests: 0,
        clearLock: true
      });
      renderQuota(resp.quota);
      renderAiModelsTab(currentSettings, resp.quota);
    });
    list.appendChild(card);
  });
}

function maskApiKey(key) {
  const k = String(key || "").trim();
  if (!k) return "Chưa có key";
  if (k.length <= 10) return "••••••";
  return `${k.slice(0, 6)}•••${k.slice(-4)}`;
}

function openAccountForm(acc = null) {
  const form = document.getElementById("google-account-form");
  if (!form) return;
  document.getElementById("acc-edit-id").value = acc?.id || "";
  document.getElementById("acc-label").value = acc?.label || "";
  document.getElementById("acc-email").value = acc?.email || "";
  document.getElementById("acc-key").value = acc?.apiKey || "";
  document.getElementById("acc-form-msg").textContent = "";
  form.classList.add("open");
}

function closeAccountForm() {
  const form = document.getElementById("google-account-form");
  if (!form) return;
  form.classList.remove("open");
  document.getElementById("acc-edit-id").value = "";
  document.getElementById("acc-form-msg").textContent = "";
}

function renderGoogleAccounts(settings) {
  const badge = document.getElementById("active-account-badge");
  const list = document.getElementById("google-account-list");
  if (!list || !badge) return;
  const accounts = Array.isArray(settings.googleAccounts) ? settings.googleAccounts : [];
  const activeId = settings.activeGoogleAccountId || accounts[0]?.id || "";
  const active = accounts.find((a) => a.id === activeId);

  if (!accounts.length) {
    badge.innerHTML = "Chưa thêm tài khoản Google nào. Bấm <b>+ Thêm tài khoản</b> để lưu Email &amp; API Key AI Studio.";
    list.innerHTML = "";
    return;
  }

  badge.innerHTML = active
    ? `Đang dùng: <b>${active.label}</b>${active.email ? ` (${active.email})` : ""} • Key: <code>${maskApiKey(active.apiKey)}</code>`
    : "Hãy chọn một tài khoản Google bên dưới.";
  list.innerHTML = "";

  for (const acc of accounts) {
    const isActive = acc.id === activeId;
    const card = document.createElement("div");
    card.className = `account-card${isActive ? " active" : ""}`;
    card.innerHTML = `
      <div class="account-head">
        <span class="account-name"></span>
        <span class="ai-rpm">${isActive ? "✓ Đang dùng" : "Sẵn sàng"}</span>
      </div>
      <div class="account-email"></div>
      <div class="account-actions">
        ${isActive ? "" : `<button type="button" class="btn btn-primary btn-small acc-switch">Chuyển sang</button>`}
        <button type="button" class="btn btn-small acc-edit">Sửa</button>
        <button type="button" class="btn btn-small acc-studio">AI Studio</button>
        <button type="button" class="btn btn-small acc-del">Xóa</button>
      </div>
    `;
    card.querySelector(".account-name").textContent = acc.label || "Tài khoản Google";
    card.querySelector(".account-email").textContent =
      `${acc.email || "Chưa điền email"} • ${maskApiKey(acc.apiKey)}`;

    card.querySelector(".acc-switch")?.addEventListener("click", async () => {
      const resp = await sendBg({ type: "SWITCH_GOOGLE_ACCOUNT", accountId: acc.id });
      currentSettings = { ...resp.settings };
      populateSettings(resp.settings);
      renderGoogleAccounts(resp.settings);
      renderQuota(resp.quota);
      renderAiModelsTab(resp.settings, resp.quota);
      sendToActiveTab({ type: "CMD_SETTINGS_UPDATED", settings: resp.settings }).catch(() => {});
    });
    card.querySelector(".acc-edit").addEventListener("click", () => openAccountForm(acc));
    card.querySelector(".acc-studio").addEventListener("click", () => {
      chrome.tabs.create({ url: "https://aistudio.google.com/apikey" });
    });
    attachInlineConfirm(card.querySelector(".acc-del"), "Xóa", "Xác nhận xóa?", async () => {
      const resp = await sendBg({ type: "DELETE_GOOGLE_ACCOUNT", accountId: acc.id });
      currentSettings = { ...resp.settings };
      populateSettings(resp.settings);
      renderGoogleAccounts(resp.settings);
      renderQuota(resp.quota);
      renderAiModelsTab(resp.settings, resp.quota);
    });
    list.appendChild(card);
  }
}

function renderMemoryStats(stats) {
  const bar = document.getElementById("memory-stats-bar");
  if (!bar) return;
  const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
  const hashPages = Number(stats?.hashPages || 0);
  const maxHash = Number(stats?.maxHashPages || 3000);
  const glossaryTerms = Number(stats?.glossaryTerms || 0);
  bar.innerHTML =
    `Bộ nhớ vân tay ảnh (dHash): <b>${fmt(hashPages)} / ${fmt(maxHash)}</b> trang • Thuật ngữ: <b>${fmt(glossaryTerms)}</b> từ`;
}

async function refreshAll() {
  const data = await sendBg({ type: "GET_BOOTSTRAP" });
  discoveredModelsCache = data.discoveredModels || [];
  renderQuota(data.quota);
  renderSeries(data.seriesLibrary);
  renderHistory(data.history);
  renderMemoryStats(data.memoryStats);
  renderErrorLogs(data.errorLogs);
  chrome.storage.local
    .get(["lastChapterStats", "lastManhwaStats"])
    .then((r) => renderChapterStats(r.lastChapterStats || r.lastManhwaStats))
    .catch(() => {});
  populateSettings(data.settings);
  renderGoogleAccounts(data.settings);
  renderAiModelsTab(data.settings, data.quota);
  const p = await sendBg({ type: "GET_PIPELINE" }).catch(() => null);
  if (p?.pipelineStatus) renderPipeline(p.pipelineStatus);
}

// Tabs switching
for (const btn of document.querySelectorAll(".tab")) {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    if (btn.dataset.tab !== "settings") refreshAll();
syncFabButtonState();
refreshLocalAiHealthUi();
chrome.tabs?.onActivated?.addListener(() => {
  syncFabButtonState();
});
  });
}

document.getElementById("set-provider").addEventListener("change", toggleProviderFields);
document.getElementById("set-font-scale").addEventListener("input", (e) => {
  document.getElementById("font-scale-val").textContent = `${Math.round(parseFloat(e.target.value) * 100)}%`;
});

document.getElementById("set-custom-font").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    currentSettings.customFontName = file.name;
    currentSettings.customFontDataUrl = String(reader.result || "");
    document.getElementById("custom-font-status").textContent = `Đã chọn: ${file.name} (bấm Lưu cài đặt để áp dụng)`;
  };
  reader.readAsDataURL(file);
});

document.getElementById("btn-reset-font").addEventListener("click", () => {
  currentSettings.customFontName = "";
  currentSettings.customFontDataUrl = "";
  document.getElementById("set-custom-font").value = "";
  document.getElementById("custom-font-status").textContent = "Đã đặt lại về 3 font mặc định (bấm Lưu cài đặt).";
});

document.getElementById("btn-toggle-account-form")?.addEventListener("click", () => {
  const form = document.getElementById("google-account-form");
  if (form?.classList.contains("open")) closeAccountForm();
  else openAccountForm(null);
});

document.getElementById("btn-cancel-account")?.addEventListener("click", closeAccountForm);

document.getElementById("btn-save-account")?.addEventListener("click", async () => {
  const id = document.getElementById("acc-edit-id").value.trim();
  const label = document.getElementById("acc-label").value.trim();
  const email = document.getElementById("acc-email").value.trim();
  const apiKey = document.getElementById("acc-key").value.trim();
  const msg = document.getElementById("acc-form-msg");
  try {
    const resp = await sendBg({ type: "UPSERT_GOOGLE_ACCOUNT", id, label, email, apiKey, setActive: true });
    currentSettings = { ...resp.settings };
    populateSettings(resp.settings);
    renderGoogleAccounts(resp.settings);
    renderQuota(resp.quota);
    renderAiModelsTab(resp.settings, resp.quota);
    sendToActiveTab({ type: "CMD_SETTINGS_UPDATED", settings: resp.settings }).catch(() => {});
    closeAccountForm();
  } catch (err) {
    msg.textContent = `⚠ ${err.message}`;
  }
});

document.getElementById("btn-open-aistudio-quota")?.addEventListener("click", () => {
  chrome.tabs.create({ url: "https://aistudio.google.com/rate-limit" });
});

document.getElementById("btn-sync-aistudio-tab")?.addEventListener("click", async () => {
  const btn = document.getElementById("btn-sync-aistudio-tab");
  const msg = document.getElementById("ai-sync-msg") || document.getElementById("ai-save-msg");
  const origLabel = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Đang đọc bảng RPD từ tab AI Studio...";
  }
  if (msg) {
    msg.style.color = "#93c5fd";
    msg.textContent = "Đang kết nối tới tab aistudio.google.com/rate-limit...";
  }
  try {
    const resp = await sendBg({ type: "SYNC_FROM_AISTUDIO_TAB" });
    renderQuota(resp.quota);
    renderAiModelsTab(currentSettings, resp.quota);
    const detail = Array.isArray(resp.syncedModels) && resp.syncedModels.length
      ? " (" + resp.syncedModels.map((x) => `${x.model}: ${x.rpdUsed}`).join(", ") + ")"
      : "";
    if (msg) {
      msg.style.color = "#86efac";
      msg.textContent = `✓ Đã đồng bộ RPD cho ${resp.syncedCount} model từ tab AI Studio${detail}`;
    }
  } catch (err) {
    if (msg) {
      msg.style.color = "#fca5a5";
      msg.textContent = `⚠ ${err.message}`;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origLabel || "🔄 Đồng bộ 1 chạm RPD từ tab AI Studio";
    }
  }
});

document.getElementById("btn-save-ai").addEventListener("click", async () => {
  const enabledModels = Array.from(document.querySelectorAll(".ai-enable:checked")).map((el) => el.dataset.model);
  const msg = document.getElementById("ai-save-msg");
  if (!enabledModels.length) {
    msg.textContent = "⚠ Hãy bật ít nhất 1 model AI để dịch!";
    return;
  }
  const modelTokenLimits = { ...(currentSettings.modelTokenLimits || {}) };
  document.querySelectorAll(".ai-limit-input").forEach((el) => {
    modelTokenLimits[el.dataset.model] = Math.max(1000, Number(el.value) || 250000);
  });
  const modelRpdLimits = { ...(currentSettings.modelRpdLimits || {}) };
  document.querySelectorAll(".ai-rpd-input").forEach((el) => {
    modelRpdLimits[el.dataset.model] = Math.max(1, Number(el.value) || 20);
  });
  const combinedLimit = enabledModels.reduce((s, m) => s + (modelTokenLimits[m] || 250000), 0);
  const resp = await sendBg({
    type: "SAVE_SETTINGS",
    settings: {
      enabledModels,
      modelOrder: [...workingModelOrder],
      modelTokenLimits,
      modelRpdLimits,
      geminiModel: enabledModels[0],
      geminiFallbackModel: enabledModels.slice(1).join(", "),
      dailyTokenLimit: combinedLimit
    }
  });
  currentSettings = { ...resp.settings };
  renderQuota(resp.quota);
  renderAiModelsTab(resp.settings, resp.quota);
  sendToActiveTab({ type: "CMD_SETTINGS_UPDATED", settings: resp.settings }).catch(() => {});
  msg.textContent = `✓ Đã lưu ${enabledModels.length} AI đang bật (tổng hạn mức: ${combinedLimit.toLocaleString("vi-VN")} token/ngày)!`;
  setTimeout(() => (msg.textContent = ""), 3500);
});

async function onQuickComicOptionChange() {
  const comicType = document.getElementById("quick-comic-type")?.value || "manga";
  const selectedGenres = getActiveSelectedGenres(currentSettings);
  const defaultGenre = selectedGenres.join(", ");
  const readingOrder = comicType === "manga" || comicType === "4koma" ? "RTL" : "LTR";
  const isManhwaKind = comicType === "manhwa" || comicType === "manhua";
  let layoutMode = currentSettings.layoutMode || "auto";
  if (isManhwaKind) {
    if (layoutMode === "auto") layoutMode = "long_strip";
  } else if (layoutMode === "long_strip") {
    layoutMode = "auto";
  }
  const resp = await sendBg({
    type: "SAVE_SETTINGS",
    settings: { comicType, selectedGenres, defaultGenre, readingOrder, layoutMode, layoutModeManual: false }
  });
  currentSettings = { ...resp.settings };
  populateSettings(resp.settings);
  sendToActiveTab({ type: "CMD_SETTINGS_UPDATED", settings: resp.settings }).catch(() => {});
  const msg = document.getElementById("action-msg");
  if (msg) msg.textContent = `Đã chọn: ${comicType.toUpperCase()} • ${defaultGenre} (${readingOrder})`;
}

document.getElementById("quick-comic-type")?.addEventListener("change", onQuickComicOptionChange);

document.getElementById("series-filter-all")?.addEventListener("click", () => {
  activeSeriesFilter = "all";
  renderSeries(latestSeriesLibrary);
});
document.getElementById("series-filter-manga")?.addEventListener("click", () => {
  activeSeriesFilter = "manga";
  renderSeries(latestSeriesLibrary);
});
document.getElementById("series-filter-manhwa")?.addEventListener("click", () => {
  activeSeriesFilter = "manhwa_manhua";
  renderSeries(latestSeriesLibrary);
});

document.getElementById("btn-save-settings").addEventListener("click", async () => {
  const next = {
    provider: document.getElementById("set-provider").value,
    geminiApiKey: currentSettings.geminiApiKey || "",
    geminiModel: currentSettings.geminiModel || "gemma-4-26b-a4b-it",
    geminiFallbackModel:
      currentSettings.geminiFallbackModel || "gemma-4-31b-it, gemini-3.5-flash-lite, gemini-3.1-flash-lite",
    openaiApiKey: document.getElementById("set-openai-key").value.trim(),
    openaiBaseUrl: document.getElementById("set-openai-base").value.trim() || "https://api.openai.com/v1",
    openaiModel: document.getElementById("set-openai-model").value.trim() || "gpt-4o-mini",
    dailyTokenLimit: Math.max(
      1000,
      Number(document.getElementById("set-limit")?.value) || currentSettings.dailyTokenLimit || 250000
    ),
    warnThresholdPercent: Number(document.getElementById("set-warn").value) || 80,
    comicType: currentSettings.comicType || "manga",
    readingOrder: currentSettings.readingOrder || "RTL",
    layoutMode: currentSettings.layoutMode || "auto",
    selectedGenres: getActiveSelectedGenres(currentSettings),
    defaultGenre: getActiveSelectedGenres(currentSettings).join(", "),
    fontScale: parseFloat(document.getElementById("set-font-scale").value) || 1.0,
    showFab: false,
    useLocalAi: document.getElementById("quick-use-local-ai")?.checked !== false,
    localAiProfile: currentSettings.localAiProfile || "",
    localAiUrl: (document.getElementById("set-local-ai-url")?.value || "").trim() || "http://127.0.0.1:8765",
    skipColorCreditInManga: document.getElementById("set-skip-color").checked,
    fastMode2UpStitch: document.getElementById("set-fast-2up").checked,
    customFontName: currentSettings.customFontName || "",
    customFontDataUrl: currentSettings.customFontDataUrl || "",
    customFontTarget: document.getElementById("set-custom-target").value
  };
  const resp = await sendBg({ type: "SAVE_SETTINGS", settings: next });
  renderQuota(resp.quota);
  sendToActiveTab({ type: "CMD_SETTINGS_UPDATED", settings: resp.settings }).catch(() => {});
  const msg = document.getElementById("save-msg");
  msg.textContent = "✓ Đã lưu cài đặt thành công!";
  setTimeout(() => (msg.textContent = ""), 2500);
});

document.getElementById("btn-estimate")?.addEventListener("click", async () => {
  const box = document.getElementById("estimate-box");
  const msg = document.getElementById("action-msg");
  try {
    const r = await sendToActiveTab({ type: "CMD_ESTIMATE_TOKENS" });
    if (!r || !r.ok) {
      msg.textContent = "Không quét được trang hiện tại để dự đoán token & RPD.";
      return;
    }
    const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
    const enoughRpd = r.enoughRpd !== undefined ? r.enoughRpd : r.enough;
    const estRpd = Number(r.estRpd ?? r.slicesTotal ?? r.uncachedPages ?? 0);
    const remainingRpd = Number(r.remainingRpd ?? 0);
    const readyModels = Number(r.readyModelsCount ?? 0);
    box.style.display = "block";
    box.className = `quota-box${enoughRpd ? "" : " warn"}`;
    const statusLine = enoughRpd
      ? `<span style="color:#86efac;font-weight:700;">✓ Đủ RPD (${readyModels} model sẵn sàng • tự giãn nhịp chống 429/503/400)</span>`
      : readyModels === 0
        ? `<span style="color:#fca5a5;font-weight:700;">⛔ Các model đã hết RPD hôm nay</span>`
        : `<span style="color:#fde68a;font-weight:700;">⚠ Thiếu RPD (dịch được ~${r.maxPagesFit}/${r.uncachedPages} trang)</span>`;
    const bundleNote =
      Number(r.bundleCount || 0) > 0 && Number(r.bundleCount) < Number(r.uncachedPages || 0)
        ? ` → <b>${fmt(r.bundleCount)} lô ghép</b>`
        : "";
    box.innerHTML = `
      <div style="font-size:11.5px;line-height:1.5;">
        <div><b>1 trang:</b> ~${r.avgRpdPerPage || 1} RPD • ~${fmt(r.avgPerPage)} token</div>
        <div><b>Toàn chap (${r.totalPages} trang, ${r.cachedCount} cache = 0${bundleNote}):</b> ~<b>${fmt(estRpd)} RPD</b> • ~<b>${fmt(r.totalEstTokens)}</b> token</div>
        <div><b>Còn lại hôm nay (PT):</b> <b>${fmt(remainingRpd)} RPD</b> (${fmt(r.remainingQuota)} tok)</div>
        <div>${statusLine}</div>
      </div>
    `;
    msg.textContent = "";
  } catch (err) {
    msg.textContent = err.message;
  }
});

document.getElementById("btn-scan-all").addEventListener("click", async () => {
  const msg = document.getElementById("action-msg");
  try {
    await sendToActiveTab({ type: "CMD_SCAN_ALL" });
    msg.textContent = "Đang dịch toàn truyện trên tab hiện tại...";
  } catch (err) {
    msg.textContent = err.message;
  }
});

const scrollModeBtn = document.getElementById("btn-scroll-mode");
scrollModeBtn.addEventListener("click", async () => {
  const msg = document.getElementById("action-msg");
  try {
    const r = await sendToActiveTab({ type: "CMD_TOGGLE_SCROLL_MODE" });
    const on = Boolean(r?.scrollMode);
    scrollModeBtn.textContent = on ? "⌖ 2. Từng khung: BẬT" : "⌖ 2. Dịch từng khung";
    scrollModeBtn.classList.toggle("btn-primary", on);
    msg.textContent = on
      ? "Kéo chuột khoanh 1 khung thoại bất kỳ để dịch riêng (~400 token/khung). Bấm Esc để tắt."
      : "Đã TẮT chế độ Dịch từng khung.";
  } catch (err) {
    msg.textContent = err.message;
  }
});

document.getElementById("btn-toggle").addEventListener("click", async () => {
  const msg = document.getElementById("action-msg");
  try {
    const r = await sendToActiveTab({ type: "CMD_TOGGLE_OVERLAY" });
    msg.textContent = r?.visible ? "Đang hiện bản dịch tiếng Việt." : "Đang hiện ảnh gốc.";
  } catch (err) {
    msg.textContent = err.message;
  }
});

const toggleFabBtn = document.getElementById("btn-toggle-fab");
function updateToggleFabBtnUi(visible) {
  if (!toggleFabBtn) return;
  toggleFabBtn.textContent = visible
    ? "🧩 Ẩn thanh nổi (Overlay) trên trang"
    : "🧩 Hiện thanh nổi (Overlay) trên trang";
  toggleFabBtn.classList.toggle("btn-primary", Boolean(visible));
}
async function syncFabButtonState() {
  try {
    const r = await sendToActiveTab({ type: "CMD_GET_FAB_STATE" });
    updateToggleFabBtnUi(Boolean(r?.visible));
  } catch {
    updateToggleFabBtnUi(false);
  }
}
toggleFabBtn?.addEventListener("click", async () => {
  const msg = document.getElementById("action-msg");
  try {
    const r = await sendToActiveTab({ type: "CMD_TOGGLE_FAB" });
    const visible = Boolean(r?.visible);
    updateToggleFabBtnUi(visible);
    msg.textContent = visible
      ? "Đã bật thanh nổi (Overlay) trên tab hiện tại."
      : "Đã ẩn thanh nổi (Overlay) trên tab hiện tại.";
  } catch (err) {
    msg.textContent = err.message;
  }
});

const LOCAL_AI_PROFILE_META = {
  weak: {
    label: "Yếu (Gaming / CPU)",
    vram_text: "0 MB VRAM (100% CPU)",
    ram_text: "~450–700 MB RAM",
    idle_text: "~70 MB RAM • 0 VRAM (xả sau 45s)",
    description: "Tốt nhất khi vừa chơi game (Wuthering Waves) hoặc máy không card rời."
  },
  medium: {
    label: "Trung (Cân bằng)",
    vram_text: "~0.5–0.9 GB VRAM",
    ram_text: "~0.8–1.1 GB RAM",
    idle_text: "~70 MB RAM • 0 VRAM (xả sau 90s)",
    description: "Cân bằng tốc độ & độ nét, tự dùng GPU nhẹ (fallback CPU)."
  },
  strong: {
    label: "Mạnh (Chi tiết cao)",
    vram_text: "~1.0–1.8 GB VRAM",
    ram_text: "~1.2–1.8 GB RAM",
    idle_text: "~70 MB RAM • 0 VRAM (xả sau 180s)",
    description: "Bắt chữ nhỏ tốt nhất cho Manga dày chữ & Raw Nhật/Hàn."
  }
};
let _serverLocalAiProfiles = null;
let _localAiChecking = false;

function renderLocalAiProfileUi(profile, isOnline = false) {
  const hint = document.getElementById("local-ai-profile-hint");
  if (!hint) return;
  const key = LOCAL_AI_PROFILE_META[profile] ? profile : "";
  if (!key) {
    hint.textContent = "Chưa kết nối bản Local AI nào. Mở start_local_ai.bat rồi bấm ↻ để tự nhận diện.";
    hint.style.color = "#94a3b8";
    return;
  }
  const meta = (_serverLocalAiProfiles && _serverLocalAiProfiles[key]) || LOCAL_AI_PROFILE_META[key];
  hint.textContent = `Bản đã tải: ${meta.label} • ${meta.vram_text} • ${meta.ram_text} • Rảnh: ${meta.idle_text}`;
  hint.style.color = isOnline ? "#86efac" : "#cbd5e1";
}

async function refreshLocalAiHealthUi({ silent = false } = {}) {
  const statusEl = document.getElementById("local-ai-status-text");
  const unloadBtn = document.getElementById("btn-unload-local-ai");
  const cb = document.getElementById("quick-use-local-ai");
  if (!statusEl || _localAiChecking) return;
  const enabled = cb ? cb.checked : currentSettings.useLocalAi !== false;
  if (!enabled) {
    statusEl.textContent = "Đang tắt (dùng Cloud)";
    statusEl.style.color = "#94a3b8";
    if (unloadBtn) unloadBtn.style.display = "none";
    renderLocalAiProfileUi(currentSettings.localAiProfile || "", false);
    return;
  }
  _localAiChecking = true;
  if (!silent) {
    statusEl.textContent = "Đang kiểm tra...";
    statusEl.style.color = "#93c5fd";
  }
  try {
    const r = await sendBg({ type: "CHECK_LOCAL_AI_HEALTH" });
    if (r?.online) {
      if (r.profiles && typeof r.profiles === "object") {
        _serverLocalAiProfiles = r.profiles;
      }
      const activeProf = LOCAL_AI_PROFILE_META[r.activeProfile]
        ? r.activeProfile
        : (currentSettings.localAiProfile || "");
      currentSettings.localAiProfile = activeProf;
      renderLocalAiProfileUi(activeProf, true);
      if (unloadBtn) unloadBtn.style.display = "inline-block";
      const loadTag = r.modelsLoaded ? "đang nạp model" : "0 VRAM rảnh";
      statusEl.textContent = `🟢 Đã kết nối (${r.device || "GPU"} • ${loadTag})`;
      statusEl.style.color = "#86efac";
    } else {
      const remembered = currentSettings.localAiProfile || r?.savedProfile || "";
      if (remembered) currentSettings.localAiProfile = remembered;
      if (unloadBtn) unloadBtn.style.display = "none";
      renderLocalAiProfileUi(remembered, false);
      if (remembered) {
        statusEl.textContent = "🔴 Mất kết nối (mở start_local_ai.bat)";
        statusEl.style.color = "#fca5a5";
      } else {
        statusEl.textContent = "⚪ Chưa kết nối (mở start_local_ai.bat)";
        statusEl.style.color = "#fde68a";
      }
    }
  } catch {
    if (unloadBtn) unloadBtn.style.display = "none";
    const remembered = currentSettings.localAiProfile || "";
    renderLocalAiProfileUi(remembered, false);
    statusEl.textContent = remembered
      ? "🔴 Mất kết nối (mở start_local_ai.bat)"
      : "⚪ Chưa kết nối (mở start_local_ai.bat)";
    statusEl.style.color = remembered ? "#fca5a5" : "#fde68a";
  } finally {
    _localAiChecking = false;
  }
}

document.getElementById("btn-unload-local-ai")?.addEventListener("click", async () => {
  try {
    await sendBg({ type: "UNLOAD_LOCAL_AI" });
  } catch {}
  refreshLocalAiHealthUi();
});

// Lightweight heartbeat every 10s (only while Hub side panel is visible; 0 VRAM/model load on server)
setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (currentSettings.useLocalAi === false) return;
  refreshLocalAiHealthUi({ silent: true });
}, 10000);

document.getElementById("quick-use-local-ai")?.addEventListener("change", async (e) => {
  const useLocalAi = Boolean(e.target.checked);
  currentSettings.useLocalAi = useLocalAi;
  try {
    const resp = await sendBg({ type: "SAVE_SETTINGS", settings: { useLocalAi } });
    sendToActiveTab({ type: "CMD_SETTINGS_UPDATED", settings: resp.settings }).catch(() => {});
  } catch {}
  refreshLocalAiHealthUi();
});

document.getElementById("btn-check-local-ai")?.addEventListener("click", () => {
  refreshLocalAiHealthUi();
});

attachInlineConfirm(
  document.getElementById("btn-clear-series"),
  "Xóa tất cả",
  "Xác nhận xóa hết?",
  async () => {
    const resp = await sendBg({ type: "CLEAR_ALL_SERIES" });
    renderSeries(resp.seriesLibrary);
    renderHistory(resp.history);
  }
);

attachInlineConfirm(
  document.getElementById("btn-clear-history"),
  "Xóa lịch sử",
  "Xác nhận xóa hết?",
  async () => {
    const resp = await sendBg({ type: "CLEAR_ALL_HISTORY", deleteAllCache: true });
    renderHistory(resp.history);
    renderSeries(resp.seriesLibrary);
    if (resp.memoryStats) renderMemoryStats(resp.memoryStats);
  }
);

attachInlineConfirm(
  document.getElementById("btn-clear-cache"),
  "Xóa tất cả cache",
  "Xác nhận xóa cache?",
  async () => {
    const resp = await sendBg({ type: "CLEAR_CACHE" });
    if (resp.memoryStats) renderMemoryStats(resp.memoryStats);
  }
);

document.getElementById("btn-export-memory")?.addEventListener("click", async () => {
  const msg = document.getElementById("memory-io-msg");
  try {
    const resp = await sendBg({ type: "EXPORT_MEMORY" });
    const json = JSON.stringify(resp.data || {}, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const day = new Date().toISOString().slice(0, 10);
    const a = document.createElement("a");
    a.href = url;
    a.download = `comic-translator-memory-${day}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const hashCount = Object.keys(resp.data?.pageHashCache || {}).length;
    const seriesCount = Object.keys(resp.data?.seriesLibrary || {}).length;
    if (msg) {
      msg.style.color = "#86efac";
      msg.textContent = `✓ Đã xuất ${hashCount.toLocaleString("vi-VN")} trang dHash & ${seriesCount} bộ truyện (không kèm API Key).`;
    }
  } catch (err) {
    if (msg) {
      msg.style.color = "#fca5a5";
      msg.textContent = `⚠ Lỗi xuất bộ nhớ: ${err.message}`;
    }
  }
});

document.getElementById("btn-import-memory")?.addEventListener("click", () => {
  document.getElementById("input-import-memory")?.click();
});

document.getElementById("input-import-memory")?.addEventListener("change", (e) => {
  const input = e.target;
  const file = input?.files?.[0];
  if (!file) return;
  const msg = document.getElementById("memory-io-msg");
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(String(reader.result || "{}"));
      const resp = await sendBg({ type: "IMPORT_MEMORY", data: parsed });
      if (resp.seriesLibrary) renderSeries(resp.seriesLibrary);
      if (resp.stats) renderMemoryStats(resp.stats);
      if (msg) {
        msg.style.color = "#86efac";
        msg.textContent =
          `✓ Đã nhập ${Number(resp.importedHashPages || 0).toLocaleString("vi-VN")} trang dHash, ` +
          `${Number(resp.importedSeries || 0)} bộ truyện (+${Number(resp.importedGlossaryTerms || 0)} thuật ngữ mới).`;
      }
    } catch (err) {
      if (msg) {
        msg.style.color = "#fca5a5";
        msg.textContent = `⚠ Lỗi nhập JSON: ${err.message}`;
      }
    } finally {
      input.value = "";
    }
  };
  reader.onerror = () => {
    if (msg) {
      msg.style.color = "#fca5a5";
      msg.textContent = "⚠ Không đọc được file JSON đã chọn.";
    }
    input.value = "";
  };
  reader.readAsText(file, "utf-8");
});

document.getElementById("btn-retry-failed")?.addEventListener("click", async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: "CMD_SCAN_ALL" });
  } catch {}
});

document.getElementById("error-log-filters")?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-log-filter]");
  if (!btn) return;
  _activeLogFilter = btn.dataset.logFilter || "all";
  renderErrorLogs(_latestErrorLogs);
});

function downloadDiagnosticJsonFile(text) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `cth-diagnostic-${stamp}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

document.getElementById("btn-export-diag").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const old = btn.textContent;
  try {
    const resp = await sendBg({ type: "EXPORT_DIAGNOSTIC_REPORT" });
    const text = JSON.stringify(resp.report, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = "Đã sao chép!";
    } catch (_) {
      downloadDiagnosticJsonFile(text);
      btn.textContent = "Đã tải file";
    }
  } catch (err) {
    btn.textContent = "Lỗi xuất";
  }
  setTimeout(() => (btn.textContent = old), 2000);
});

document.getElementById("btn-download-diag")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const old = btn.textContent;
  try {
    const resp = await sendBg({ type: "EXPORT_DIAGNOSTIC_REPORT" });
    const text = JSON.stringify(resp.report, null, 2);
    downloadDiagnosticJsonFile(text);
    btn.textContent = "Đã tải!";
  } catch (err) {
    btn.textContent = "Lỗi tải";
  }
  setTimeout(() => (btn.textContent = old), 2000);
});

attachInlineConfirm(
  document.getElementById("btn-clear-logs"),
  "Xóa log",
  "Xác nhận xóa?",
  async () => {
    const resp = await sendBg({ type: "CLEAR_ERROR_LOGS" });
    renderErrorLogs(resp.errorLogs);
  }
);

// Auto-refresh quota/history/pipeline when storage changes
chrome.storage.onChanged.addListener((changes) => {
  if (changes.lastChapterStats) {
    renderChapterStats(changes.lastChapterStats.newValue);
  } else if (changes.lastManhwaStats) {
    renderChapterStats(changes.lastManhwaStats.newValue);
  }
  if (changes.pipelineStatus) {
    renderPipeline(changes.pipelineStatus.newValue);
    if (Object.keys(changes).length === 1) return;
  }
  const hasOpenEditor =
    Boolean(document.querySelector("#ai-model-list .ai-sync-box.open")) ||
    Boolean(document.activeElement && document.activeElement.closest("#tab-ai") && document.activeElement.tagName === "INPUT") ||
    Boolean(document.activeElement && document.activeElement.closest("#series-list") && document.activeElement.tagName === "INPUT");
  if (hasOpenEditor) {
    sendBg({ type: "GET_BOOTSTRAP" })
      .then((data) => {
        renderQuota(data.quota);
        updateAiModelsLiveInPlace(data.quota);
      })
      .catch(() => {});
    return;
  }
  refreshAll().catch(() => {});
});

// Live 4s tick so 60-second RPM & TPM windows decay back to 0 just like Google AI Studio
setInterval(() => {
  if (!document.getElementById("tab-ai")?.classList.contains("active")) return;
  sendBg({ type: "GET_BOOTSTRAP" })
    .then((data) => {
      renderQuota(data.quota);
      updateAiModelsLiveInPlace(data.quota);
    })
    .catch(() => {});
}, 4000);

refreshAll();
syncFabButtonState();
refreshLocalAiHealthUi();
chrome.tabs?.onActivated?.addListener(() => {
  syncFabButtonState();
});
