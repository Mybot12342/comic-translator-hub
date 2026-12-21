(() => {
  if (window.CTHOverlayUI) return;

  const state = {
    settings: {},
    quota: null,
    overlaysVisible: true,
    editMode: false,
    scanning: false,
    cancelRequested: false,
    pageRecords: new Map(), // img -> { img, url, canvas, badge, sourceDataUrl, bubbles, context_summary }
    activeEditor: null
  };

  let overlayRoot = null;
  let fabEl = null;
  let statusEl = null;
  let scanAllBtn = null;
  let toggleBtn = null;
  let editBtn = null;

  function sendBg(payload) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!resp) {
          reject(new Error("Không nhận được phản hồi từ Extension."));
          return;
        }
        if (!resp.ok) {
          const err = new Error(resp.error || "Lỗi không xác định");
          err.quotaExceeded = Boolean(resp.quotaExceeded);
          reject(err);
          return;
        }
        resolve(resp);
      });
    });
  }

  function ensureOverlayRoot() {
    if (!overlayRoot || !document.body.contains(overlayRoot)) {
      overlayRoot = document.createElement("div");
      overlayRoot.id = "cth-overlay-root";
      document.body.appendChild(overlayRoot);
    }
    return overlayRoot;
  }

  function syncCanvasPosition(rec) {
    if (!rec.img || !document.body.contains(rec.img)) return;
    const rect = rec.img.getBoundingClientRect();
    const top = rect.top + window.scrollY;
    const left = rect.left + window.scrollX;

    if (rec.canvas) {
      rec.canvas.style.top = `${top}px`;
      rec.canvas.style.left = `${left}px`;
      rec.canvas.style.width = `${rect.width}px`;
      rec.canvas.style.height = `${rect.height}px`;
      rec.canvas.style.display = state.overlaysVisible && rect.width > 0 ? "block" : "none";
      rec.canvas.classList.toggle("cth-edit-active", state.editMode && state.overlaysVisible);
    }
    if (rec.badge) {
      rec.badge.style.top = `${top + 8}px`;
      rec.badge.style.left = `${left + 8}px`;
      rec.badge.style.display = rect.width > 0 ? "block" : "none";
    }
  }

  function syncAllPositions() {
    for (const rec of state.pageRecords.values()) {
      syncCanvasPosition(rec);
    }
  }

  function setStatus(text, level = "info") {
    if (!statusEl) return;
    if (!text) {
      statusEl.style.display = "none";
      return;
    }
    statusEl.style.display = "block";
    statusEl.textContent = text;
    statusEl.className = "cth-status-bar";
    if (level === "warn") statusEl.classList.add("cth-warn");
    if (level === "error") statusEl.classList.add("cth-error");
  }

  function setPageBadge(rec, text) {
    const root = ensureOverlayRoot();
    if (!text) {
      if (rec.badge) {
        rec.badge.remove();
        rec.badge = null;
      }
      return;
    }
    if (!rec.badge) {
      rec.badge = document.createElement("div");
      rec.badge.className = "cth-page-badge";
      root.appendChild(rec.badge);
    }
    rec.badge.textContent = text;
    syncCanvasPosition(rec);
  }

  function ensureCanvasForPage(img, url) {
    let rec = state.pageRecords.get(img);
    if (!rec) {
      const root = ensureOverlayRoot();
      const canvas = document.createElement("canvas");
      canvas.className = "cth-page-canvas";
      canvas.addEventListener("click", (e) => onCanvasClick(e, img));
      root.appendChild(canvas);

      rec = {
        img,
        url,
        canvas,
        badge: null,
        sourceDataUrl: null,
        bubbles: [],
        context_summary: ""
      };
      state.pageRecords.set(img, rec);
    }
    syncCanvasPosition(rec);
    return rec;
  }

  function closeInlineEditor() {
    if (state.activeEditor) {
      state.activeEditor.remove();
      state.activeEditor = null;
    }
  }

  function onCanvasClick(event, img) {
    if (!state.editMode) return;
    const rec = state.pageRecords.get(img);
    if (!rec || !rec.bubbles.length) return;

    const rect = rec.canvas.getBoundingClientRect();
    const nx = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 1000;
    const ny = ((event.clientY - rect.top) / Math.max(1, rect.height)) * 1000;

    const hit = rec.bubbles.find((b) => {
      const [ymin, xmin, ymax, xmax] = b.box_2d;
      return nx >= xmin && nx <= xmax && ny >= ymin && ny <= ymax;
    });
    if (!hit) {
      closeInlineEditor();
      return;
    }
    openInlineEditor(rec, hit, event.clientX, event.clientY);
  }

  function openInlineEditor(rec, bubble, clickX, clickY) {
    closeInlineEditor();
    const box = document.createElement("div");
    box.id = "cth-bubble-editor";
    box.style.left = `${Math.min(window.innerWidth - 315, Math.max(12, clickX + 10))}px`;
    box.style.top = `${Math.min(window.innerHeight - 310, Math.max(12, clickY + 10))}px`;

    box.innerHTML = `
      <div style="font-weight:700;color:#60a5fa;margin-bottom:4px;">Sửa khung #${bubble.order || ""}</div>
      <label>Bản dịch tiếng Việt:</label>
      <textarea id="cth-ed-text" rows="3"></textarea>
      <label>Phong cách font:</label>
      <select id="cth-ed-style">
        <option value="dialogue">Thoại thường (Comic Hand)</option>
        <option value="action">Hành động / Hét (Đậm nghiêng viền trắng)</option>
        <option value="skill">Chiêu thức / Kỹ năng (Serif fantasy nghiêng)</option>
        <option value="narration">Thuyết minh (Khung vuông)</option>
      </select>
      <label>Kiểu xóa nền:</label>
      <select id="cth-ed-bg">
        <option value="solid_bubble">Bong bóng thoại (Mềm theo màu nền)</option>
        <option value="action_overlay">Chữ nổi trên tranh / đường tốc độ</option>
        <option value="narration_box">Khung chữ nhật</option>
      </select>
      <label>Cỡ chữ (<span id="cth-ed-scale-val">${Math.round((bubble.font_scale || 1) * 100)}%</span>):</label>
      <input id="cth-ed-scale" type="range" min="0.6" max="1.6" step="0.05" value="${bubble.font_scale || 1}" />
      <div class="cth-row">
        <button class="cth-btn" id="cth-ed-cancel">Đóng</button>
        <button class="cth-btn cth-btn-primary" id="cth-ed-save">Áp dụng</button>
      </div>
    `;
    document.body.appendChild(box);
    state.activeEditor = box;

    const textEl = box.querySelector("#cth-ed-text");
    const styleEl = box.querySelector("#cth-ed-style");
    const bgEl = box.querySelector("#cth-ed-bg");
    const scaleEl = box.querySelector("#cth-ed-scale");
    const scaleVal = box.querySelector("#cth-ed-scale-val");

    textEl.value = bubble.text_vi || "";
    styleEl.value = bubble.style || "dialogue";
    bgEl.value = bubble.bg_type || "solid_bubble";
    scaleEl.addEventListener("input", () => {
      scaleVal.textContent = `${Math.round(parseFloat(scaleEl.value) * 100)}%`;
    });

    box.querySelector("#cth-ed-cancel").addEventListener("click", closeInlineEditor);
    box.querySelector("#cth-ed-save").addEventListener("click", async () => {
      bubble.text_vi = textEl.value.trim();
      bubble.style = styleEl.value;
      bubble.bg_type = bgEl.value;
      bubble.uppercase = bubble.style === "action";
      bubble.font_scale = parseFloat(scaleEl.value);

      if (rec.sourceDataUrl) {
        await window.CTHRenderer.renderOverlayForPage({
          canvas: rec.canvas,
          sourceDataUrl: rec.sourceDataUrl,
          bubbles: rec.bubbles,
          settings: state.settings
        });
      }
      await sendBg({
        type: "SAVE_MANUAL_EDIT",
        imageUrl: rec.url,
        bubbles: rec.bubbles,
        context_summary: rec.context_summary
      }).catch(() => {});
      closeInlineEditor();
    });
  }

  async function translatePagesList(pages, { bypassCache = false } = {}) {
    if (state.scanning) {
      state.cancelRequested = true;
      setStatus("Đang dừng quét sau trang hiện tại...", "warn");
      return;
    }

    if (!pages.length) {
      setStatus("Không tìm thấy ảnh trang truyện nào trên web này.", "warn");
      return;
    }

    const boot = await sendBg({ type: "GET_BOOTSTRAP" });
    state.settings = boot.settings;
    state.quota = boot.quota;

    state.scanning = true;
    state.cancelRequested = false;
    updateFabButtons();

    let prevContext = "";
    let warned80 = false;
    let doneCount = 0;

    try {
      for (let i = 0; i < pages.length; i++) {
        if (state.cancelRequested) {
          setStatus(`Đã dừng ở trang ${i}/${pages.length}.`, "warn");
          break;
        }

        const p = pages[i];
        const rec = ensureCanvasForPage(p.img, p.url);
        setPageBadge(rec, `Đang quét trang ${i + 1}/${pages.length}...`);
        setStatus(`Đang quét & dịch trang ${i + 1}/${pages.length}...`);

        let resp = await sendBg({
          type: "TRANSLATE_PAGE",
          imageUrl: p.url,
          pageTitle: document.title,
          pageUrl: window.location.href,
          pageIndex: i + 1,
          totalPages: pages.length,
          prevContext,
          bypassCache
        });

        if (resp.limitReached) {
          setPageBadge(rec, "");
          const q = resp.quota;
          window.alert(
            `⛔ ĐÃ HẾT HẠN MỨC TOKEN TRONG NGÀY (${q.usedTokens.toLocaleString("vi-VN")}/${q.dailyTokenLimit.toLocaleString("vi-VN")} token).\n\n` +
              `Extension đã khóa dịch để tránh vượt sang trả phí.\n` +
              `Bạn có thể đợi sang ngày mai để tự reset hoặc tự tăng hạn mức token trong tab Cài đặt & Font.`
          );
          setStatus(
            `⛔ Đã hết hạn mức token (${q.usedTokens.toLocaleString("vi-VN")}/${q.dailyTokenLimit.toLocaleString("vi-VN")}) — đã khóa dịch.`,
            "error"
          );
          break;
        }

        state.quota = resp.quota;
        prevContext = resp.context_summary || prevContext;
        rec.bubbles = resp.bubbles || [];
        rec.context_summary = prevContext;
        rec.sourceDataUrl = resp.imageDataUrl;

        if (rec.sourceDataUrl && rec.bubbles.length > 0) {
          await window.CTHRenderer.renderOverlayForPage({
            canvas: rec.canvas,
            sourceDataUrl: rec.sourceDataUrl,
            bubbles: rec.bubbles,
            settings: state.settings
          });
          syncCanvasPosition(rec);
        } else {
          const ctx = rec.canvas.getContext("2d");
          ctx.clearRect(0, 0, rec.canvas.width, rec.canvas.height);
        }

        setPageBadge(rec, "");
        doneCount++;

        if (!resp.fromCache && state.quota?.isWarning && !warned80) {
          warned80 = true;
          setStatus(
            `⚠ Sắp hết hạn mức token: ${state.quota.usedTokens.toLocaleString("vi-VN")}/${state.quota.dailyTokenLimit.toLocaleString("vi-VN")} token (${state.quota.percent}%). Đang dịch tiếp (${doneCount}/${pages.length})...`,
            "warn"
          );
        }
      }

      if (!state.cancelRequested && doneCount > 0) {
        const q = state.quota;
        const qText = q ? ` • Hôm nay: ${q.usedTokens.toLocaleString("vi-VN")}/${q.dailyTokenLimit.toLocaleString("vi-VN")} token` : "";
        setStatus(`✓ Đã dịch xong ${doneCount}/${pages.length} trang! (Alt+T bật/tắt)${qText}`, q?.isWarning ? "warn" : "info");
      }
    } catch (err) {
      setStatus(`Lỗi: ${err.message}`, err.quotaExceeded ? "warn" : "error");
    } finally {
      state.scanning = false;
      state.cancelRequested = false;
      updateFabButtons();
    }
  }

  async function scanFullChapter() {
    mountFab();
    try {
      setStatus("Đang cuộn nhanh để phát hiện toàn bộ trang truyện trong chap...");
      const pages = await window.CTHScanner.triggerLazyLoadAll((pct) => {
        setStatus(`Đang quét danh sách ảnh... ${pct}%`);
      });
      setStatus(`Đã tìm thấy ${pages.length} trang truyện. Bắt đầu dịch...`);
      await translatePagesList(pages);
    } catch (err) {
      state.scanning = false;
      updateFabButtons();
      setStatus(`Lỗi khi quét chap: ${err?.message || err}`, "error");
    }
  }

  async function scanVisiblePageOnly() {
    mountFab();
    try {
      const pages = window.CTHScanner.scanComicPages();
      const visible = window.CTHScanner.findVisiblePage(pages);
      if (!visible) {
        setStatus("Không thấy trang truyện nào trong màn hình hiện tại.", "warn");
        return;
      }
      await translatePagesList([visible]);
    } catch (err) {
      state.scanning = false;
      updateFabButtons();
      setStatus(`Lỗi khi dịch trang: ${err?.message || err}`, "error");
    }
  }

  async function restoreCachedPagesIfAny() {
    const pages = window.CTHScanner.scanComicPages();
    if (!pages.length) return;
    const boot = await sendBg({ type: "GET_BOOTSTRAP" }).catch(() => null);
    if (!boot) return;
    state.settings = boot.settings;
    state.quota = boot.quota;

    const cacheResp = await sendBg({
      type: "GET_CACHED_PAGES",
      imageUrls: pages.map((p) => p.url)
    }).catch(() => null);

    if (!cacheResp || !cacheResp.hits) return;
    let restored = 0;
    for (const p of pages) {
      const hit = cacheResp.hits[p.url];
      if (!hit || !Array.isArray(hit.bubbles) || !hit.bubbles.length) continue;
      const imgResp = await sendBg({ type: "FETCH_IMAGE_BASE64", imageUrl: p.url }).catch(() => null);
      if (!imgResp) continue;
      const rec = ensureCanvasForPage(p.img, p.url);
      rec.bubbles = hit.bubbles;
      rec.context_summary = hit.context_summary || "";
      rec.sourceDataUrl = imgResp.dataUrl;
      await window.CTHRenderer.renderOverlayForPage({
        canvas: rec.canvas,
        sourceDataUrl: rec.sourceDataUrl,
        bubbles: rec.bubbles,
        settings: state.settings
      });
      syncCanvasPosition(rec);
      restored++;
    }
    if (restored > 0) {
      setStatus(`Đã nạp lại bản dịch đã lưu của ${restored} trang (0 lượt API).`);
    }
  }

  function updateFabButtons() {
    if (!scanAllBtn) return;
    if (state.scanning) {
      scanAllBtn.textContent = "⏹ Dừng quét";
      scanAllBtn.className = "cth-btn cth-btn-danger";
    } else {
      scanAllBtn.textContent = "⚡ Quét toàn chap";
      scanAllBtn.className = "cth-btn cth-btn-primary";
    }
    toggleBtn.classList.toggle("cth-btn-active", state.overlaysVisible);
    toggleBtn.textContent = state.overlaysVisible ? "Đang hiện Dịch" : "Đang xem Gốc";
    editBtn.classList.toggle("cth-btn-active", state.editMode);
  }

  function mountFab() {
    if (fabEl || !document.body) return;
    fabEl = document.createElement("div");
    fabEl.id = "cth-fab";
    fabEl.innerHTML = `
      <div class="cth-fab-pill">
        <button class="cth-btn cth-btn-primary" id="cth-scan-all">⚡ Quét toàn chap</button>
        <button class="cth-btn" id="cth-scan-one" title="Chỉ dịch trang đang xem">1 trang</button>
        <button class="cth-btn cth-btn-active" id="cth-toggle" title="Phím tắt: Alt+T">Đang hiện Dịch</button>
        <button class="cth-btn" id="cth-edit" title="Bật rồi click lên chữ đã dịch để sửa">Sửa khung</button>
        <button class="cth-btn" id="cth-open-hub" title="Mở Hub Bộ truyện & Cài đặt">Hub</button>
      </div>
      <div class="cth-status-bar" id="cth-status" style="display:none;"></div>
    `;
    document.body.appendChild(fabEl);

    scanAllBtn = fabEl.querySelector("#cth-scan-all");
    toggleBtn = fabEl.querySelector("#cth-toggle");
    editBtn = fabEl.querySelector("#cth-edit");
    statusEl = fabEl.querySelector("#cth-status");

    scanAllBtn.addEventListener("click", () => {
      if (state.scanning) {
        state.cancelRequested = true;
      } else {
        scanFullChapter();
      }
    });
    fabEl.querySelector("#cth-scan-one").addEventListener("click", () => {
      if (!state.scanning) scanVisiblePageOnly();
    });
    toggleBtn.addEventListener("click", () => {
      state.overlaysVisible = !state.overlaysVisible;
      updateFabButtons();
      syncAllPositions();
    });
    editBtn.addEventListener("click", () => {
      state.editMode = !state.editMode;
      closeInlineEditor();
      updateFabButtons();
      syncAllPositions();
      if (state.editMode) {
        setStatus("Chế độ sửa khung BẬT: click trực tiếp lên khung chữ đã dịch để chỉnh font/câu.");
      } else {
        setStatus("");
      }
    });
    fabEl.querySelector("#cth-open-hub").addEventListener("click", () => {
      sendBg({ type: "OPEN_SIDEPANEL" }).catch(() => {});
    });

    updateFabButtons();
  }

  // Keyboard shortcut: Alt+T toggles original vs translated
  window.addEventListener("keydown", (e) => {
    if (e.altKey && e.key.toLowerCase() === "t") {
      state.overlaysVisible = !state.overlaysVisible;
      updateFabButtons();
      syncAllPositions();
    }
  });

  // Keep canvas overlays glued to images on resize/scroll/layout changes
  window.addEventListener("resize", syncAllPositions, { passive: true });
  setInterval(syncAllPositions, 900);

  // Listen for commands from Side Panel Hub
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "CMD_SCAN_ALL") {
      scanFullChapter();
      sendResponse({ ok: true });
    } else if (msg.type === "CMD_SCAN_ONE") {
      scanVisiblePageOnly();
      sendResponse({ ok: true });
    } else if (msg.type === "CMD_TOGGLE_OVERLAY") {
      state.overlaysVisible = !state.overlaysVisible;
      updateFabButtons();
      syncAllPositions();
      sendResponse({ ok: true, visible: state.overlaysVisible });
    } else if (msg.type === "CMD_SETTINGS_UPDATED") {
      state.settings = msg.settings || state.settings;
      if (fabEl) {
        fabEl.style.display = state.settings.showFab === false ? "none" : "block";
      }
      // Re-render already translated pages with updated font/scale immediately!
      for (const rec of state.pageRecords.values()) {
        if (rec.sourceDataUrl && rec.bubbles.length) {
          window.CTHRenderer.renderOverlayForPage({
            canvas: rec.canvas,
            sourceDataUrl: rec.sourceDataUrl,
            bubbles: rec.bubbles,
            settings: state.settings
          });
        }
      }
      sendResponse({ ok: true });
    }
    return false;
  });

  // Only show FAB on pages that actually look like they contain comic/large images (or if user clicks Side Panel)
  async function init() {
    const boot = await sendBg({ type: "GET_BOOTSTRAP" }).catch(() => null);
    if (boot) {
      state.settings = boot.settings;
      state.quota = boot.quota;
    }
    const pages = window.CTHScanner.scanComicPages();
    if (pages.length > 0 && state.settings.showFab !== false) {
      mountFab();
      restoreCachedPagesIfAny();
    } else {
      // Re-check once after 2s for SPA/React manga readers (MangaDex, Webtoon, etc.)
      setTimeout(() => {
        const laterPages = window.CTHScanner.scanComicPages();
        if (laterPages.length > 0 && state.settings.showFab !== false) {
          mountFab();
          restoreCachedPagesIfAny();
        }
      }, 2000);
    }
  }

  init();
  window.CTHOverlayUI = { scanFullChapter, scanVisiblePageOnly, mountFab };
})();
