(() => {
  if (window.CTHOverlayUI) return;

  const MODE_LABELS = {
    auto: "Tự động",
    single: "Single Page",
    double: "Double Page",
    wide_strip: "Wide Strip",
    long_strip: "Long Strip"
  };

  const state = {
    settings: {},
    quota: null,
    overlaysVisible: true,
    editMode: false,
    scrollMode: false,
    scrollObserver: null,
    scrollQueue: [],
    scrollQueuedUrls: new Set(),
    scrollProcessing: false,
    scrollContext: "",
    scanning: false,
    cancelRequested: false,
    pageRecords: new Map(), // img -> { img, url, canvas, badge, sourceDataUrl, bubbles, context_summary }
    activeEditor: null
  };

  let overlayRoot = null;
  let fabEl = null;
  let statusEl = null;
  let scanAllBtn = null;
  let scrollBtn = null;
  let toggleBtn = null;
  let editBtn = null;
  let modeSelect = null;

  function sendBg(payload, attempt = 0) {
    return new Promise((resolve, reject) => {
      if (typeof chrome === "undefined" || !chrome.runtime?.id) {
        reject(new Error("Extension vừa được cập nhật/tải lại — hãy bấm F5 tải lại trang truyện này nhé!"));
        return;
      }
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            const msg = chrome.runtime.lastError.message || "";
            // MV3 Service Worker can briefly close the channel during long requests; retry once automatically
            if (attempt < 1 && /message channel closed|receiving end does not exist/i.test(msg)) {
              setTimeout(() => {
                sendBg(payload, attempt + 1).then(resolve, reject);
              }, 450);
              return;
            }
            reject(new Error(msg));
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
      } catch (err) {
        reject(new Error(
          /context invalidated/i.test(err?.message || "")
            ? "Extension vừa được cập nhật/tải lại — hãy bấm F5 tải lại trang truyện này nhé!"
            : (err?.message || String(err))
        ));
      }
    });
  }

  function showStopNoticeModal({ title, message, level = "warn", confirmStop = false }) {
    return new Promise((resolve) => {
      document.querySelectorAll(".cth-modal-backdrop").forEach((el) => el.remove());
      const backdrop = document.createElement("div");
      backdrop.className = "cth-modal-backdrop";
      backdrop.style.cssText =
        "position:fixed;inset:0;background:rgba(2,6,23,.68);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;font-family:'Segoe UI',system-ui,sans-serif;pointer-events:auto;";
      const accent = level === "error" ? "#ef4444" : "#f59e0b";
      const box = document.createElement("div");
      box.style.cssText =
        `background:#0f172a;border:1px solid ${accent};border-radius:14px;max-width:420px;width:100%;padding:18px 20px;color:#f8fafc;box-shadow:0 20px 50px rgba(0,0,0,.55);pointer-events:auto;`;
      box.innerHTML = `
        <div style="font-size:15px;font-weight:700;color:${accent};margin-bottom:8px;">${title}</div>
        <div style="font-size:13px;line-height:1.5;color:#cbd5e1;margin-bottom:14px;white-space:pre-line;">${message}</div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          ${confirmStop ? `<button type="button" data-act="continue" style="background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:8px;padding:7px 14px;font-weight:600;cursor:pointer;">Tiếp tục dịch</button>` : ""}
          <button type="button" data-act="stop" style="background:${accent};color:#0b1120;border:none;border-radius:8px;padding:7px 16px;font-weight:700;cursor:pointer;">${confirmStop ? "Dừng lại" : "Đã hiểu"}</button>
        </div>
      `;
      backdrop.appendChild(box);
      document.body.appendChild(backdrop);

      let closed = false;
      const onKey = (e) => {
        if (e.key === "Escape") close(true);
      };
      const close = (shouldStop) => {
        if (closed) return;
        closed = true;
        window.removeEventListener("keydown", onKey);
        backdrop.remove();
        resolve(shouldStop);
      };
      window.addEventListener("keydown", onKey);
      box.querySelector('[data-act="stop"]')?.addEventListener("click", (e) => {
        e.stopPropagation();
        close(true);
      });
      box.querySelector('[data-act="continue"]')?.addEventListener("click", (e) => {
        e.stopPropagation();
        close(false);
      });
      if (!confirmStop) {
        backdrop.addEventListener("click", (e) => {
          if (e.target === backdrop) close(true);
        });
      }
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

  function removePageRecord(img) {
    const rec = state.pageRecords.get(img);
    if (!rec) return;
    if (rec.canvas) rec.canvas.remove();
    if (rec.badge) rec.badge.remove();
    state.pageRecords.delete(img);
  }

  /**
   * Compute the EXACT rendered pixel rectangle of an <img> inside its CSS box,
   * accounting for border, padding, object-fit (contain / scale-down / none), and object-position.
   * Fixes horizontal/vertical bubble drift on readers (like MangaDex) using object-fit: contain.
   */
  function getRenderedImageRect(img) {
    const rect = img.getBoundingClientRect();
    const cs = window.getComputedStyle(img);
    const bl = parseFloat(cs.borderLeftWidth) || 0;
    const br = parseFloat(cs.borderRightWidth) || 0;
    const bt = parseFloat(cs.borderTopWidth) || 0;
    const bb = parseFloat(cs.borderBottomWidth) || 0;
    const pl = parseFloat(cs.paddingLeft) || 0;
    const pr = parseFloat(cs.paddingRight) || 0;
    const pt = parseFloat(cs.paddingTop) || 0;
    const pb = parseFloat(cs.paddingBottom) || 0;

    const contentLeft = rect.left + bl + pl;
    const contentTop = rect.top + bt + pt;
    const contentW = Math.max(0, rect.width - bl - br - pl - pr);
    const contentH = Math.max(0, rect.height - bt - bb - pt - pb);

    const natW = img.naturalWidth || 0;
    const natH = img.naturalHeight || 0;
    const fit = cs.objectFit || "fill";

    if (!natW || !natH || !contentW || !contentH || fit === "fill" || fit === "cover") {
      return {
        left: contentLeft,
        top: contentTop,
        width: contentW,
        height: contentH,
        right: contentLeft + contentW,
        bottom: contentTop + contentH
      };
    }

    let drawnW = contentW;
    let drawnH = contentH;
    if (fit === "contain" || fit === "scale-down") {
      const scale = Math.min(contentW / natW, contentH / natH, fit === "scale-down" ? 1 : Infinity);
      drawnW = natW * scale;
      drawnH = natH * scale;
    } else if (fit === "none") {
      drawnW = natW;
      drawnH = natH;
    }

    const posTokens = String(cs.objectPosition || "50% 50%").trim().split(/\s+/);
    const parsePos = (tok, freeSpace, isX) => {
      if (!tok || tok === "center") return freeSpace * 0.5;
      if ((isX && tok === "left") || (!isX && tok === "top")) return 0;
      if ((isX && tok === "right") || (!isX && tok === "bottom")) return freeSpace;
      if (tok.endsWith("%")) return (parseFloat(tok) / 100) * freeSpace;
      if (tok.endsWith("px")) return parseFloat(tok) || 0;
      return freeSpace * 0.5;
    };

    const offsetX = parsePos(posTokens[0], contentW - drawnW, true);
    const offsetY = parsePos(posTokens[1] || posTokens[0], contentH - drawnH, false);
    const left = contentLeft + offsetX;
    const top = contentTop + offsetY;

    return {
      left,
      top,
      width: drawnW,
      height: drawnH,
      right: left + drawnW,
      bottom: top + drawnH
    };
  }

  function syncCanvasPosition(rec) {
    if (!rec.img || !document.body.contains(rec.img)) {
      removePageRecord(rec.img);
      return;
    }
    // In Single/Double Page readers, the same <img> element may have its src swapped on Next Page
    const liveUrl = window.CTHScanner.resolveImageUrl(rec.img);
    if (liveUrl && rec.url && liveUrl !== rec.url) {
      removePageRecord(rec.img);
      return;
    }

    const rect = getRenderedImageRect(rec.img);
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
    for (const rec of Array.from(state.pageRecords.values())) {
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
    if (rec && rec.url !== url) {
      removePageRecord(img);
      rec = null;
    }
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
        pageUrl: window.location.href,
        bubbles: rec.bubbles,
        context_summary: rec.context_summary
      }).catch(() => {});
      closeInlineEditor();
    });
  }

  function loadImageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = dataUrl;
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  /**
   * Read blob: URLs (like MangaDex) or same-origin loaded images directly inside Content Script
   * so Service Worker never fails trying to fetch page-scoped blob: URLs.
   */
  async function getPageDataUrl(img, url) {
    if (url && url.startsWith("data:")) {
      return url;
    }
    if (url && url.startsWith("blob:")) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const blob = await res.blob();
          return await blobToDataUrl(blob);
        }
      } catch {
        // fallback to canvas draw below
      }
      if (img && img.complete && img.naturalWidth > 0) {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext("2d").drawImage(img, 0, 0);
        return c.toDataURL("image/jpeg", 0.92);
      }
    }
    const resp = await sendBg({
      type: "FETCH_IMAGE_BASE64",
      imageUrl: url,
      pageUrl: window.location.href
    });
    return resp.dataUrl;
  }

  /**
   * Detect whether a comic page is mostly grayscale (B&W manga) or strongly colored (e.g. Ko-fi credit banner).
   */
  function isColorPage(im) {
    const sw = 48;
    const sh = Math.max(12, Math.min(96, Math.round((im.naturalHeight / Math.max(1, im.naturalWidth)) * sw)));
    const c = document.createElement("canvas");
    c.width = sw;
    c.height = sh;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(im, 0, 0, sw, sh);
    const data = ctx.getImageData(0, 0, sw, sh).data;
    let colorful = 0;
    let total = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      total++;
      if (spread > 28) colorful++;
    }
    return total > 0 && colorful / total > 0.22;
  }

  function logPageError(pageIndex, reason, model = "") {
    sendBg({
      type: "ADD_ERROR_LOG",
      pageTitle: document.title,
      pageUrl: window.location.href,
      pageIndex,
      reason,
      model
    }).catch(() => {});
  }

  /**
   * Detect blank / solid-color Webtoon spacer slices (no edges/text) to skip at 0 tokens!
   */
  function isBlankSlice(ctx, w, h) {
    const data = ctx.getImageData(0, 0, w, h).data;
    let minL = 255;
    let maxL = 0;
    const step = Math.max(4, Math.floor((w * h) / 400)) * 4;
    for (let i = 0; i < data.length; i += step) {
      const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
      if (maxL - minL > 35) return false;
    }
    return true;
  }

  /**
   * Compress & resize image aligned to Google Vision 768x768 tiles (~258 tok/tile)
   * while keeping speech-bubble text crisp and full-resolution display untouched.
   */
  function compressForAI(im, maxWidth = 584, quality = 0.58, maxHeight = 824) {
    const srcW = im.naturalWidth || im.width;
    const srcH = im.naturalHeight || im.height;
    const isDoubleSpread = srcW > srcH * 1.15;
    const capW = isDoubleSpread ? Math.max(maxWidth, 840) : maxWidth;
    const capH = isDoubleSpread ? 768 : maxHeight;
    const scale = Math.min(1, capW / Math.max(1, srcW), capH / Math.max(1, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));
    const c = document.createElement("canvas");
    c.width = dstW;
    c.height = dstH;
    const ctx = c.getContext("2d");
    ctx.drawImage(im, 0, 0, dstW, dstH);
    return c.toDataURL("image/jpeg", quality);
  }

  /**
   * Build a 4-worker capacity-weighted pool across the top-3 primary models:
   * Gemma 4 models (30 RPM, 14.4K RPD) share ~3 threads evenly, while Flash Lite (15 RPM, 500 RPD) takes 1 thread.
   */
  function buildWeightedWorkerSlots(primaryModels) {
    const base = Array.isArray(primaryModels) && primaryModels.length
      ? primaryModels.slice(0, 3)
      : ["gemma-4-31b-it", "gemma-4-26b-a4b-it", "gemini-3.5-flash-lite"];
    if (base.length === 1) return [base[0], base[0]];
    const gemmas = base.filter((m) => /^gemma-4-/i.test(m));
    if (base.length >= 3 && gemmas.length >= 2) {
      // 4 slots: [gemmaA, gemmaB, thirdModel, "__ALT_GEMMA__"] -> 37.5% gemmaA, 37.5% gemmaB, 25% thirdModel
      const others = base.filter((m) => !/^gemma-4-/i.test(m));
      return [gemmas[0], gemmas[1], others[0] || base[2], "__ALT_GEMMA__"];
    }
    if (gemmas.length === 1) {
      return [...base, gemmas[0]].slice(0, 4);
    }
    return [...base, base[0]].slice(0, 4);
  }

  function resolveWorkerModel(slots, workerIdx, stepCounter, primaryModels) {
    const raw = slots[workerIdx % slots.length];
    if (raw === "__ALT_GEMMA__") {
      const gemmas = (primaryModels || []).filter((m) => /^gemma-4-/i.test(m));
      if (gemmas.length >= 2) return gemmas[stepCounter % gemmas.length];
      return gemmas[0] || primaryModels[0];
    }
    return raw;
  }

  /**
   * For Long Strip webtoons with ultra-tall single images (>3000px & aspect >3.0),
   * slice into larger 2400px segments (fewer API calls!) and skip blank spacer slices.
   */
  async function translateTallLongStripImage({ p, rec, pageIndex, totalPages, prevContext, bypassCache, preferredModel = "", preloadedDataUrl = "", workerModels = [] }) {
    // Check cache first via background (skip blob: URLs which change per session)
    if (!bypassCache && p.url && !p.url.startsWith("blob:")) {
      const cacheCheck = await sendBg({ type: "GET_CACHED_PAGES", imageUrls: [p.url] });
      const cached = cacheCheck?.hits?.[p.url];
      if (cached && Array.isArray(cached.bubbles)) {
        const dataUrl = preloadedDataUrl || (await getPageDataUrl(p.img, p.url));
        return {
          fromCache: true,
          bubbles: cached.bubbles,
          context_summary: cached.context_summary || prevContext,
          imageDataUrl: dataUrl,
          quota: state.quota
        };
      }
    }

    const dataUrl = preloadedDataUrl || (await getPageDataUrl(p.img, p.url));
    const im = await loadImageFromDataUrl(dataUrl);
    const w = im.naturalWidth || im.width;
    const h = im.naturalHeight || im.height;

    // Skip colored promo/credit pages when reading B&W manga chapters
    if (state.settings.skipColorCreditInManga !== false && state.chapterIsGrayscale && isColorPage(im)) {
      return {
        fromCache: true,
        skippedColor: true,
        bubbles: [],
        context_summary: prevContext,
        imageDataUrl: dataUrl,
        quota: state.quota
      };
    }

    if (h <= 2800 || h / Math.max(1, w) <= 3.0) {
      const aiDataUrl = compressForAI(im, 584, 0.58, 1536);
      const resp = await sendBg({
        type: "TRANSLATE_PAGE",
        imageUrl: p.url.startsWith("blob:") ? "" : p.url,
        inlineDataUrl: aiDataUrl,
        pageTitle: document.title,
        pageUrl: window.location.href,
        pageIndex,
        totalPages,
        prevContext,
        bypassCache,
        preferredModel
      });
      return { ...resp, imageDataUrl: dataUrl };
    }

    // Slice into 2400px segments aligned to 768px tiles (max 576x1536 = 2 tiles instead of 4!) across 4 weighted threads
    const sliceH = 2400;
    const numSlices = Math.ceil(h / sliceH);
    const mergedBubbles = [];
    let runningCtx = prevContext;
    const sliceCtxByIdx = new Map();
    let latestQuota = state.quota;
    let limitHitLocal = false;

    const tmpCanvas = document.createElement("canvas");
    const tmpCtx = tmpCanvas.getContext("2d", { willReadFrequently: true });

    // Pre-build non-blank slices (skipping pure white/black spacers at 0 tokens)
    const sliceQueue = [];
    for (let s = 0; s < numSlices; s++) {
      if (state.cancelRequested) break;
      const sy = s * sliceH;
      const sh = Math.min(sliceH, h - sy);
      const dstScale = Math.min(1, 576 / Math.max(1, w), 1536 / Math.max(1, sh));
      tmpCanvas.width = Math.max(1, Math.round(w * dstScale));
      tmpCanvas.height = Math.max(1, Math.round(sh * dstScale));
      tmpCtx.clearRect(0, 0, tmpCanvas.width, tmpCanvas.height);
      tmpCtx.drawImage(im, 0, sy, w, sh, 0, 0, tmpCanvas.width, tmpCanvas.height);

      if (isBlankSlice(tmpCtx, tmpCanvas.width, tmpCanvas.height)) {
        continue;
      }
      sliceQueue.push({
        s,
        sy,
        sh,
        dataUrl: tmpCanvas.toDataURL("image/jpeg", 0.56)
      });
    }

    const totalActive = sliceQueue.length;
    if (totalActive === 0) {
      return {
        fromCache: false,
        bubbles: [],
        context_summary: runningCtx,
        imageDataUrl: dataUrl,
        quota: latestQuota
      };
    }

    const slicePoolRaw =
      Array.isArray(workerModels) && workerModels.length > 0
        ? workerModels.slice(0, 3)
        : [preferredModel || state.settings.geminiModel || "gemma-4-26b-a4b-it"];
    // Order fastest primary (flash-lite) first so Slice 1 appears in ~3-4s, then Gemma 4 models
    const sliceSlots = [
      ...slicePoolRaw.filter((m) => m.includes("flash-lite")),
      ...slicePoolRaw.filter((m) => !m.includes("flash-lite"))
    ].slice(0, 3);
    const sliceConcurrency = Math.min(3, Math.max(1, sliceSlots.length), totalActive);
    let doneSlices = 0;
    let renderChain = Promise.resolve();

    const getForwardSliceCtx = (sIdx) => {
      let bestK = -1;
      let bestV = prevContext || "";
      for (const [k, v] of sliceCtxByIdx.entries()) {
        if (k < sIdx && k > bestK && v) {
          bestK = k;
          bestV = v;
        }
      }
      return bestV;
    };

    const sliceWorkers = Array.from({ length: sliceConcurrency }, async (_, wi) => {
      if (wi > 0) {
        await new Promise((r) => setTimeout(r, wi * 350));
      }
      const pinnedModel = sliceSlots[wi];
      while (sliceQueue.length > 0 && !state.cancelRequested && !limitHitLocal) {
        const sl = sliceQueue.shift();
        let sliceDone = false;
        for (let attempt = 0; attempt < 2 && !sliceDone && !state.cancelRequested && !limitHitLocal; attempt++) {
          const modelForSlice =
            attempt === 0 ? pinnedModel : sliceSlots[(wi + 1) % sliceSlots.length];
          const forwardCtx = getForwardSliceCtx(sl.s);
          setPageBadge(
            rec,
            `Long Strip: lát ${doneSlices + 1}/${totalActive} (${modelForSlice.replace("gemini-", "")})...`
          );
          setStatus(`Long Strip song song ${sliceConcurrency} luồng: ${doneSlices}/${totalActive} lát (Trang ${pageIndex}/${totalPages})...`);

          try {
            const resp = await sendBg({
              type: "TRANSLATE_PAGE",
              imageUrl: "", // don't overwrite full-page cache per slice
              inlineDataUrl: sl.dataUrl,
              pageTitle: document.title,
              pageUrl: window.location.href,
              pageIndex,
              totalPages,
              prevContext: forwardCtx,
              bypassCache: true,
              preferredModel: modelForSlice
            });

            if (resp.limitReached) {
              limitHitLocal = true;
              latestQuota = resp.quota;
              break;
            }

            latestQuota = resp.quota;
            if (resp.context_summary) {
              sliceCtxByIdx.set(sl.s, resp.context_summary);
              runningCtx = resp.context_summary;
            }

            for (const b of resp.bubbles || []) {
              const [ymin, xmin, ymax, xmax] = b.box_2d;
              const fullYmin = Math.round(((sl.sy + (ymin / 1000) * sl.sh) / h) * 1000);
              const fullYmax = Math.round(((sl.sy + (ymax / 1000) * sl.sh) / h) * 1000);
              mergedBubbles.push({
                ...b,
                id: `s${sl.s}_${b.id}`,
                order: mergedBubbles.length + 1,
                box_2d: [fullYmin, xmin, fullYmax, xmax]
              });
            }
            doneSlices++;
            sliceDone = true;

            // Serialized progressive live render so parallel slices never race on the same canvas
            if (mergedBubbles.length > 0) {
              const snapshot = [...mergedBubbles];
              const sliceNo = sl.s + 1;
              renderChain = renderChain
                .then(async () => {
                  const renderRes = await window.CTHRenderer.renderOverlayForPage({
                    canvas: rec.canvas,
                    sourceDataUrl: dataUrl,
                    bubbles: snapshot,
                    settings: state.settings
                  });
                  if (renderRes?.overflowBubbles?.length) {
                    console.info("[CTH][OverflowBubbles]", {
                      pageIndex,
                      slice: sliceNo,
                      count: renderRes.overflowBubbles.length,
                      bubbles: renderRes.overflowBubbles
                    });
                  }
                  syncCanvasPosition(rec);
                })
                .catch(() => {});
            }
          } catch (sliceErr) {
            const errMsg = sliceErr?.message || String(sliceErr);
            const isTransient =
              /503|quá tải|phản hồi quá chậm|chạm giới hạn phút|429/i.test(errMsg) &&
              !/NGÀY|API Key không hợp lệ/i.test(errMsg);
            if (attempt === 0 && isTransient && !state.cancelRequested) {
              setStatus(`⏳ Server bận ở lát ${sl.s + 1}, tự nghỉ 10s rồi thử lại sang model kế tiếp...`, "warn");
              await new Promise((r) => setTimeout(r, 10000));
              continue;
            }
            doneSlices++;
            logPageError(pageIndex, `Lát ${sl.s + 1}: ${errMsg}`, modelForSlice);
            break;
          }
        }
      }
    });

    await Promise.all(sliceWorkers);
    await renderChain;

    if (limitHitLocal) {
      return { limitReached: true, quota: latestQuota };
    }

    // Save merged full-strip result to cache
    if (p.url && !p.url.startsWith("blob:")) {
      await sendBg({
        type: "SAVE_MANUAL_EDIT",
        imageUrl: p.url,
        pageUrl: window.location.href,
        bubbles: mergedBubbles,
        context_summary: runningCtx
      }).catch(() => {});
    }

    return {
      fromCache: false,
      bubbles: mergedBubbles,
      context_summary: runningCtx,
      imageDataUrl: dataUrl,
      quota: latestQuota
    };
  }

  function createPipelineState(totalPages) {
    const t0 = Date.now();
    return {
      active: true,
      startedAt: t0,
      totalPages,
      steps: [
        { id: "list", label: "Lấy danh sách trang", status: "done", detail: `Đã có ${totalPages} trang`, pct: 100, sec: 1 },
        { id: "fetch", label: "Tải & nén ảnh song song", status: "running", detail: `0/${totalPages} trang`, pct: 0, sec: 0, startAt: t0 },
        { id: "filter", label: "Đọc & lọc cache / trang màu", status: "pending", detail: "Đang chờ...", pct: 0, sec: 0, startAt: 0 },
        { id: "translate", label: "Dịch nội dung (3 luồng free)", status: "pending", detail: "0 vùng chữ", pct: 0, sec: 0, startAt: 0 },
        { id: "render", label: "Vẽ bản dịch vào ảnh", status: "pending", detail: `0/${totalPages} trang`, pct: 0, sec: 0, startAt: 0 },
        { id: "done", label: "Hoàn tất", status: "pending", detail: "Đang xử lý...", pct: 0, sec: 0, startAt: 0 }
      ]
    };
  }

  let _lastPipeEmit = 0;
  function emitPipeline(pipe, force = false) {
    const now = Date.now();
    if (!force && now - _lastPipeEmit < 180) return;
    _lastPipeEmit = now;
    sendBg({ type: "REPORT_PIPELINE", status: pipe }).catch(() => {});
  }

  async function translatePagesList(pages, { mode = "long_strip", bypassCache = false } = {}) {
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

    const pipe = createPipelineState(pages.length);
    const stepFetch = pipe.steps[1];
    const stepFilter = pipe.steps[2];
    const stepTrans = pipe.steps[3];
    const stepRender = pipe.steps[4];
    const stepDone = pipe.steps[5];
    emitPipeline(pipe, true);

    let prevContext = "";
    let warned80 = false;
    let totalBubbles = 0;
    let fetchedCount = 0;
    let renderedCount = 0;
    let skippedCount = 0;
    let cachedCount = 0;
    let limitHit = false;
    let stopNoticeShown = false;

    const enabledRaw =
      Array.isArray(state.settings.enabledModels) && state.settings.enabledModels.length > 0
        ? state.settings.enabledModels
        : [state.settings.geminiModel || "gemma-4-26b-a4b-it", "gemma-4-31b-it", "gemini-3.5-flash-lite"];
    const orderRaw =
      Array.isArray(state.settings.modelOrder) && state.settings.modelOrder.length > 0
        ? state.settings.modelOrder
        : enabledRaw;
    const enabledSet = new Set(enabledRaw);
    const orderedEnabled = [];
    for (const m of orderRaw) {
      if (m && enabledSet.has(m) && !orderedEnabled.includes(m)) orderedEnabled.push(m);
    }
    for (const m of enabledRaw) {
      if (m && !orderedEnabled.includes(m)) orderedEnabled.push(m);
    }
    // Filter out already-exhausted models so workers only target healthy models with remaining RPD
    const mqMap = state.quota?.modelQuotas || {};
    const healthyOrdered = orderedEnabled.filter((m) => {
      const mq = mqMap[m];
      return !mq || (!mq.isReached && !mq.isDailyLocked);
    });
    // Use up to 3 healthy top models as the primary parallel pool; #4+ are automatic fallback only
    const workerModels = (healthyOrdered.length ? healthyOrdered : orderedEnabled).slice(0, 3);

    try {
      // STEP 2: Fetch images in parallel batches of 5
      setStatus(`⚡ Đang tải song song ${pages.length} ảnh...`);
      const loadedItems = new Array(pages.length);
      const fetchQueue = pages.map((p, idx) => ({ p, idx }));

      const fetchWorkers = Array.from({ length: Math.min(5, pages.length) }, async () => {
        while (fetchQueue.length > 0 && !state.cancelRequested) {
          const { p, idx } = fetchQueue.shift();
          try {
            const dataUrl = await getPageDataUrl(p.img, p.url);
            const im = await loadImageFromDataUrl(dataUrl);
            const isColor = isColorPage(im);
            const aiDataUrl =
              mode === "long_strip" && im.naturalHeight > 2800 && im.naturalHeight / Math.max(1, im.naturalWidth) > 3.0
                ? ""
                : compressForAI(im, 584, 0.58, 824);
            loadedItems[idx] = { p, idx, dataUrl, im, isColor, aiDataUrl };
          } catch (err) {
            logPageError(idx + 1, `Lỗi tải ảnh: ${err?.message || err}`);
          }
          fetchedCount++;
          stepFetch.detail = `Xong ${fetchedCount}/${pages.length} trang`;
          stepFetch.pct = Math.round((fetchedCount / pages.length) * 100);
          stepFetch.sec = Math.max(1, Math.round((Date.now() - stepFetch.startAt) / 1000));
          emitPipeline(pipe);
        }
      });
      await Promise.all(fetchWorkers);
      stepFetch.status = "done";
      stepFetch.pct = 100;
      stepFetch.sec = Math.max(1, Math.round((Date.now() - stepFetch.startAt) / 1000));

      // STEP 3: Check CHAPTER-level & PAGE-level cache (supports partial resume so reruns ONLY translate missing pages!)
      stepFilter.status = "running";
      stepFilter.startAt = Date.now();
      emitPipeline(pipe, true);

      const validLoaded = loadedItems.filter(Boolean);
      const bwSamples = validLoaded.slice(0, 4).filter((it) => !it.isColor).length;
      state.chapterIsGrayscale =
        state.settings.skipColorCreditInManga !== false &&
        validLoaded.length >= 3 &&
        bwSamples / Math.min(4, validLoaded.length) >= 0.75;

      const chapCacheResp = !bypassCache
        ? await sendBg({ type: "GET_CHAPTER_CACHE", pageUrl: window.location.href }).catch(() => null)
        : null;
      const chapEntry = chapCacheResp?.entry || null;
      const savedPagesByIndex =
        chapEntry && chapEntry.pagesByIndex && typeof chapEntry.pagesByIndex === "object"
          ? { ...chapEntry.pagesByIndex }
          : {};

      const urlsToCheck = validLoaded.map((it) => it.p.url).filter((u) => u && !u.startsWith("blob:"));
      const cacheResp =
        !bypassCache && urlsToCheck.length
          ? await sendBg({ type: "GET_CACHED_PAGES", imageUrls: urlsToCheck }).catch(() => ({ hits: {} }))
          : { hits: {} };
      const cacheHits = cacheResp?.hits || {};

      const contextByPageIdx = new Map();
      const completedPageIndices = new Set();
      const getForwardPageContext = (targetIdx) => {
        let bestK = -1;
        let bestV = "";
        for (const [k, v] of contextByPageIdx.entries()) {
          if (k < targetIdx && k > bestK && v) {
            bestK = k;
            bestV = v;
          }
        }
        return bestV;
      };

      const toTranslate = [];
      for (const it of validLoaded) {
        if (state.chapterIsGrayscale && it.isColor) {
          skippedCount++;
          continue;
        }
        const savedChapPage = !bypassCache ? savedPagesByIndex[String(it.idx)] : null;
        const savedUrlPage = !bypassCache && cacheHits[it.p.url] ? cacheHits[it.p.url] : null;
        const cachedData =
          savedChapPage && Array.isArray(savedChapPage.bubbles)
            ? savedChapPage
            : savedUrlPage && Array.isArray(savedUrlPage.bubbles)
              ? savedUrlPage
              : null;

        if (cachedData) {
          cachedCount++;
          completedPageIndices.add(it.idx);
          const rec = ensureCanvasForPage(it.p.img, it.p.url);
          rec.bubbles = cachedData.bubbles;
          rec.context_summary = cachedData.context_summary || "";
          if (rec.context_summary) {
            prevContext = rec.context_summary;
            contextByPageIdx.set(it.idx, rec.context_summary);
          }
          rec.sourceDataUrl = it.dataUrl;
          totalBubbles += rec.bubbles.length;
          if (rec.bubbles.length > 0) {
            const renderRes = await window.CTHRenderer.renderOverlayForPage({
              canvas: rec.canvas,
              sourceDataUrl: rec.sourceDataUrl,
              bubbles: rec.bubbles,
              settings: state.settings
            });
            if (renderRes?.overflowBubbles?.length) {
              console.info("[CTH][OverflowBubbles]", {
                pageIndex: it.idx + 1,
                fromCache: true,
                count: renderRes.overflowBubbles.length,
                bubbles: renderRes.overflowBubbles
              });
            }
            syncCanvasPosition(rec);
          }
          renderedCount++;
          continue;
        }
        toTranslate.push(it);
      }

      if (toTranslate.length === 0 && cachedCount > 0) {
        stepFilter.status = "done";
        stepFilter.pct = 100;
        stepFilter.detail = `Đã có đủ cache chap (${cachedCount} trang = 0 token)`;
        stepTrans.status = "done";
        stepTrans.pct = 100;
        stepTrans.detail = `Dùng lại ${totalBubbles} vùng chữ (0 token)`;
        stepRender.status = "done";
        stepRender.pct = 100;
        stepRender.detail = `Xong ${renderedCount}/${pages.length} trang`;
        stepDone.status = "done";
        stepDone.pct = 100;
        stepDone.sec = Math.max(1, Math.round((Date.now() - pipe.startedAt) / 1000));
        stepDone.detail = `Đã nạp từ cache (không dịch lại)`;
        pipe.active = false;
        emitPipeline(pipe, true);

        setStatus(
          `✓ Truyện/chap này đã được dịch đủ ${cachedCount} trang — đã nạp từ cache (0 token). Muốn dịch mới: Hub → Lịch sử → Xóa bản dịch chap.`
        );
        return;
      }

      stepFilter.status = "done";
      stepFilter.pct = 100;
      stepFilter.sec = Math.max(1, Math.round((Date.now() - stepFilter.startAt) / 1000));
      stepFilter.detail = `Cần dịch ${toTranslate.length} • Cache ${cachedCount} • Bỏ trang màu ${skippedCount}`;

      // STEP 4 & 5: 3 parallel workers pinned 1-to-1 to the 3 primary models (work-stealing + viewport-first!)
      stepTrans.status = toTranslate.length ? "running" : "done";
      stepTrans.startAt = Date.now();
      stepTrans.detail = `Đã dịch ${totalBubbles} vùng chữ`;
      stepRender.status = "running";
      stepRender.startAt = Date.now();
      stepRender.detail = `Xong ${renderedCount}/${pages.length} trang`;
      emitPipeline(pipe, true);

      let translatedCount = 0;
      // Rotate queue so the currently visible page is translated first
      let transQueue = [...toTranslate];
      const visPage = window.CTHScanner.findVisiblePage(pages);
      if (visPage) {
        const visPos = toTranslate.findIndex(
          (it) => it.p.img === visPage.img || (visPage.url && it.p.url === visPage.url)
        );
        if (visPos > 0) {
          transQueue = [...toTranslate.slice(visPos), ...toTranslate.slice(0, visPos)];
        }
      }

      // Put fastest primary (flash-lite) at Worker 0 so the visible page finishes in ~3-4s, followed by Gemma 4 models
      const rawSlots = workerModels.length
        ? workerModels.slice(0, 3)
        : ["gemma-4-26b-a4b-it", "gemma-4-31b-it", "gemini-3.5-flash-lite"];
      const workerSlots = [
        ...rawSlots.filter((m) => m.includes("flash-lite")),
        ...rawSlots.filter((m) => !m.includes("flash-lite"))
      ].slice(0, 3);
      const concurrency = Math.min(3, Math.max(1, workerSlots.length), transQueue.length);

      const transWorkers = Array.from({ length: concurrency }, async (_, workerIdx) => {
        if (workerIdx > 0) {
          await new Promise((r) => setTimeout(r, workerIdx * 350));
        }
        const pinnedModel = workerSlots[workerIdx];

        while (transQueue.length > 0 && !state.cancelRequested && !limitHit) {
          const it = transQueue.shift();
          if (!it) break;
          const forwardContext = getForwardPageContext(it.idx) || prevContext;
          const p = it.p;
          const rec = ensureCanvasForPage(p.img, p.url);
          let pageCompleted = false;

          for (let pageAttempt = 0; pageAttempt < 2 && !pageCompleted && !state.cancelRequested && !limitHit; pageAttempt++) {
            const preferredModel =
              pageAttempt === 0 ? pinnedModel : workerSlots[(workerIdx + 1) % workerSlots.length];
            setPageBadge(rec, `Đang dịch (${preferredModel.replace("gemini-", "")})...`);

            try {
              let resp;
              if (mode === "long_strip") {
                resp = await translateTallLongStripImage({
                  p,
                  rec,
                  pageIndex: it.idx + 1,
                  totalPages: pages.length,
                  prevContext: forwardContext,
                  bypassCache,
                  preferredModel,
                  preloadedDataUrl: it.dataUrl,
                  workerModels: workerSlots
                });
              } else {
                const aiDataUrl = it.aiDataUrl || compressForAI(it.im, 584, 0.58, 824);
                const r = await sendBg({
                  type: "TRANSLATE_PAGE",
                  imageUrl: p.url.startsWith("blob:") ? "" : p.url,
                  inlineDataUrl: aiDataUrl,
                  pageTitle: document.title,
                  pageUrl: window.location.href,
                  pageIndex: it.idx + 1,
                  totalPages: pages.length,
                  prevContext: forwardContext,
                  bypassCache,
                  preferredModel
                });
                resp = { ...r, imageDataUrl: it.dataUrl };
              }

              if (resp.limitReached) {
                setPageBadge(rec, "");
                limitHit = true;
                const q = resp.quota;
                const usedRpd = Number(q.usedRequests || 0).toLocaleString("vi-VN");
                const limRpd = Number(q.dailyRpdLimit || 0).toLocaleString("vi-VN");
                const usedTok = Number(q.usedTokens || 0).toLocaleString("vi-VN");
                setStatus(`⛔ Đã hết hạn mức RPD hôm nay (${usedRpd}/${limRpd} lượt • ${usedTok} tok) — đã dừng.`, "error");
                if (!stopNoticeShown) {
                  stopNoticeShown = true;
                  await showStopNoticeModal({
                    title: "⛔ Đã hết hạn mức hôm nay (đã dừng dịch)",
                    message:
                      `Bạn đã dùng ${usedRpd}/${limRpd} lượt RPD (${usedTok} token) trong chu kỳ PT hôm nay.\n` +
                      `Đã dịch xong ${renderedCount}/${pages.length} trang. Bạn có thể chuyển sang tài khoản Google khác trong tab AI & Hạn mức hoặc chờ reset lúc ${q.resetHourLocal || "15:00"} giờ VN.`,
                    level: "error",
                    confirmStop: false
                  });
                }
                break;
              }

              state.quota = resp.quota;
              if (resp.context_summary) {
                prevContext = resp.context_summary;
                contextByPageIdx.set(it.idx, resp.context_summary);
              }
              rec.bubbles = resp.bubbles || [];
              rec.context_summary = resp.context_summary || forwardContext || prevContext;
              rec.sourceDataUrl = resp.imageDataUrl || it.dataUrl;
              completedPageIndices.add(it.idx);
              totalBubbles += rec.bubbles.length;
              translatedCount++;
              pageCompleted = true;

              stepTrans.detail = `Đã dịch ${totalBubbles} vùng chữ (${translatedCount}/${toTranslate.length} trang mới)`;
              stepTrans.pct = toTranslate.length ? Math.round((translatedCount / toTranslate.length) * 100) : 100;
              stepTrans.sec = Math.max(1, Math.round((Date.now() - stepTrans.startAt) / 1000));

              if (rec.sourceDataUrl && rec.bubbles.length > 0) {
                const renderRes = await window.CTHRenderer.renderOverlayForPage({
                  canvas: rec.canvas,
                  sourceDataUrl: rec.sourceDataUrl,
                  bubbles: rec.bubbles,
                  settings: state.settings
                });
                if (renderRes?.overflowBubbles?.length) {
                  console.info("[CTH][OverflowBubbles]", {
                    pageIndex: it.idx + 1,
                    usedModel: resp.usedModel || preferredModel,
                    count: renderRes.overflowBubbles.length,
                    bubbles: renderRes.overflowBubbles
                  });
                }
                syncCanvasPosition(rec);
              } else {
                const ctx = rec.canvas.getContext("2d");
                ctx.clearRect(0, 0, rec.canvas.width, rec.canvas.height);
              }
              renderedCount++;
              stepRender.detail = `Xong ${renderedCount}/${pages.length} trang`;
              stepRender.pct = Math.round((renderedCount / pages.length) * 100);
              stepRender.sec = Math.max(1, Math.round((Date.now() - stepRender.startAt) / 1000));
              setPageBadge(rec, "");
              setStatus(`⚡ ${concurrency} luồng riêng (3 AI chính): ${renderedCount}/${pages.length} trang • ${totalBubbles} vùng chữ...`);
              emitPipeline(pipe);

              if (!resp.fromCache && state.quota?.isWarning && !warned80) {
                warned80 = true;
                const usedRpd = Number(state.quota.usedRequests || 0).toLocaleString("vi-VN");
                const limRpd = Number(state.quota.dailyRpdLimit || 0).toLocaleString("vi-VN");
                const pct = state.quota.percent || 80;
                setStatus(`⚠ Sắp hết hạn mức RPD (${usedRpd}/${limRpd} lượt — ${pct}%).`, "warn");
                const shouldStop = await showStopNoticeModal({
                  title: `⚠ Sắp hết hạn mức (${pct}%)`,
                  message:
                    `Bạn đã dùng ${usedRpd}/${limRpd} lượt RPD hôm nay (${Number(state.quota.usedTokens || 0).toLocaleString("vi-VN")} token).\n` +
                    `Đã dịch xong ${renderedCount}/${pages.length} trang. Bạn muốn dừng lại ngay hay tiếp tục dịch các trang còn lại?`,
                  level: "warn",
                  confirmStop: true
                });
                if (shouldStop) {
                  limitHit = true;
                  setStatus(`⏸ Đã dừng theo lựa chọn của bạn (${renderedCount}/${pages.length} trang).`, "warn");
                  break;
                }
              }
            } catch (pageErr) {
              const errMsg = pageErr?.message || String(pageErr);
              const isFatalConfig = /API Key không hợp lệ|Khu vực mạng không được/i.test(errMsg);
              const isOverloadOrLimit =
                Boolean(pageErr?.quotaExceeded) || /quá tải|503|429|chạm giới hạn|hết lượt/i.test(errMsg);
              const isTransientRetryable =
                !isFatalConfig &&
                isOverloadOrLimit &&
                !/hết hạn mức token\/RPD hôm nay|NGÀY/i.test(errMsg);

              if (pageAttempt === 0 && isTransientRetryable && !state.cancelRequested) {
                setPageBadge(rec, "⏳ Đợi 10s thử lại...");
                setStatus(`⏳ Server AI đang bận ở trang ${it.idx + 1}, tự nghỉ 10s rồi thử lại bằng model kế tiếp...`, "warn");
                await new Promise((r) => setTimeout(r, 10000));
                continue;
              }

              logPageError(it.idx + 1, errMsg, preferredModel);
              setPageBadge(rec, "Bỏ qua trang lỗi");
              console.warn("[CTH] Bỏ qua trang lỗi:", it.idx + 1, pageErr);
              if (isOverloadOrLimit || isFatalConfig) {
                limitHit = true;
                setStatus(`⏳ Đã tạm dừng: ${errMsg}`, "warn");
                if (!stopNoticeShown) {
                  stopNoticeShown = true;
                  const is503 = /quá tải|503/i.test(errMsg);
                  await showStopNoticeModal({
                    title: isFatalConfig
                      ? "⛔ Lỗi cấu hình API Key / Khu vực — Đã dừng lại"
                      : is503
                        ? "⏳ Server AI đang quá tải (503) — Đã dừng lại"
                        : "⏳ Đã chạm giới hạn / hết lượt tạm thời — Đã dừng lại",
                    message:
                      `${errMsg}\n\n` +
                      `Đã lưu cache ${renderedCount}/${pages.length} trang đã dịch — khi bấm dịch lại sẽ tự bỏ qua các trang này và chỉ dịch phần còn thiếu.`,
                    level: isFatalConfig ? "error" : "warn",
                    confirmStop: false
                  });
                }
                break;
              }
              break;
            }
          }
        }
      });

      await Promise.all(transWorkers);

      // Always persist partial or full chapter cache by page index (so reruns resume cleanly even on MangaDex blob: URLs!)
      const pagesByIndex = { ...savedPagesByIndex };
      for (const it of validLoaded) {
        if (!completedPageIndices.has(it.idx)) continue;
        const rec = state.pageRecords.get(it.p.img);
        if (rec && Array.isArray(rec.bubbles)) {
          pagesByIndex[String(it.idx)] = {
            bubbles: rec.bubbles,
            context_summary: rec.context_summary || ""
          };
        }
      }
      if (Object.keys(pagesByIndex).length > 0) {
        await sendBg({
          type: "SAVE_CHAPTER_CACHE",
          pageUrl: window.location.href,
          title: document.title,
          pagesByIndex,
          totalPages: pages.length,
          totalBubbles
        }).catch(() => {});
      }

      stepTrans.status = limitHit ? "error" : "done";
      stepTrans.pct = 100;
      stepTrans.sec = Math.max(1, Math.round((Date.now() - stepTrans.startAt) / 1000));
      stepRender.status = "done";
      stepRender.pct = 100;
      stepRender.sec = Math.max(1, Math.round((Date.now() - stepRender.startAt) / 1000));

      stepDone.status = "done";
      stepDone.pct = 100;
      stepDone.sec = Math.max(1, Math.round((Date.now() - pipe.startedAt) / 1000));
      stepDone.detail = `Đã xong trong ${stepDone.sec} giây`;
      pipe.active = false;
      emitPipeline(pipe, true);

      if (!state.cancelRequested && !limitHit) {
        const q = state.quota;
        const qText = q ? ` • Token: ${q.usedTokens.toLocaleString("vi-VN")}/${q.dailyTokenLimit.toLocaleString("vi-VN")}` : "";
        setStatus(
          `✓ Xong ${renderedCount}/${pages.length} trang (${totalBubbles} vùng chữ) trong ${stepDone.sec}s!${qText}`,
          q?.isWarning ? "warn" : "info"
        );
      }
    } catch (err) {
      pipe.active = false;
      stepDone.status = "error";
      stepDone.detail = err.message;
      emitPipeline(pipe, true);
      setStatus(`Lỗi: ${err.message}`, err.quotaExceeded ? "warn" : "error");
      logPageError(0, err?.message || String(err));
    } finally {
      state.scanning = false;
      state.cancelRequested = false;
      updateFabButtons();
    }
  }

  function getSelectedLayoutMode() {
    if (modeSelect) return modeSelect.value;
    return state.settings.layoutMode || "auto";
  }

  function computeEstimate(pages, mode, quota, cacheHits = {}, settings = {}) {
    let cachedCount = 0;
    let totalEstTokens = 0;
    let slicesTotal = 0;
    for (const p of pages) {
      if (cacheHits[p.url] && Array.isArray(cacheHits[p.url].bubbles)) {
        cachedCount++;
        continue;
      }
      const img = p.img;
      const w = img.naturalWidth || img.getBoundingClientRect().width || 800;
      const h = img.naturalHeight || img.getBoundingClientRect().height || 1200;
      const estSlices = mode === "long_strip" && h > 2800 && h / Math.max(1, w) > 3.0 ? Math.ceil(h / 2400) : 1;
      slicesTotal += estSlices;
      // With thinkingLevel: MINIMAL (0 thought tokens) + 768px-tile-aligned JPEG + compact prompt: ~430 tokens/slice
      totalEstTokens += estSlices * 430;
    }
    const uncachedPages = Math.max(0, pages.length - cachedCount);
    const estRpd = slicesTotal; // 1 API request (RPD) per uncached page or Long Strip slice
    const avgPerPage = uncachedPages > 0 ? Math.round(totalEstTokens / uncachedPages) : 430;
    const avgRpdPerPage = uncachedPages > 0 ? +(estRpd / uncachedPages).toFixed(1) : 1;

    // Calculate real remaining RPD across enabled, non-exhausted models
    const enabledSet = new Set(
      Array.isArray(settings?.enabledModels) && settings.enabledModels.length
        ? settings.enabledModels
        : Object.keys(quota?.modelQuotas || {})
    );
    const modelList = Object.values(quota?.modelQuotas || {}).filter((mq) =>
      enabledSet.size ? enabledSet.has(mq.model) : true
    );
    let remainingRpd = 0;
    let readyModelsCount = 0;
    for (const mq of modelList) {
      if (!mq.isReached && !mq.isDailyLocked) {
        const rem = Math.max(0, Number(mq.rpdLimit || 0) - Number(mq.usedRequests || 0));
        remainingRpd += rem;
        if (rem > 0) readyModelsCount++;
      }
    }
    if (!modelList.length) {
      remainingRpd = Math.max(0, Number(quota?.dailyRpdLimit || 0) - Number(quota?.usedRequests || 0));
      readyModelsCount = remainingRpd > 0 ? 1 : 0;
    }

    const remainingQuota = Math.max(0, (quota?.dailyTokenLimit || 0) - (quota?.usedTokens || 0));
    const enoughRpd = readyModelsCount > 0 && remainingRpd >= estRpd;
    const enough = enoughRpd;
    const maxPagesFit =
      avgRpdPerPage > 0 ? Math.min(uncachedPages, Math.floor(remainingRpd / avgRpdPerPage)) : uncachedPages;
    return {
      totalPages: pages.length,
      cachedCount,
      uncachedPages,
      slicesTotal,
      estRpd,
      avgRpdPerPage,
      remainingRpd,
      readyModelsCount,
      enoughRpd,
      avgPerPage,
      totalEstTokens,
      remainingQuota,
      enough,
      maxPagesFit
    };
  }

  function showPreTranslateModal(est) {
    return new Promise((resolve) => {
      const old = document.getElementById("cth-confirm-backdrop");
      if (old) old.remove();

      const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
      const backdrop = document.createElement("div");
      backdrop.id = "cth-confirm-backdrop";
      const statusHtml = est.enoughRpd
        ? `<span style="color:#86efac;font-weight:700;">✓ Đủ RPD hôm nay (${est.readyModelsCount} model sẵn sàng • tự giãn nhịp chống 429/503/400)</span>`
        : est.readyModelsCount === 0
          ? `<span style="color:#fca5a5;font-weight:700;">⛔ Các model đã hết RPD hôm nay — hãy đổi tài khoản hoặc chờ reset PT</span>`
          : `<span style="color:#fde68a;font-weight:700;">⚠ Thiếu RPD (cần ${fmt(est.estRpd)}, chỉ còn ${fmt(est.remainingRpd)} — dịch được ~${est.maxPagesFit}/${est.uncachedPages} trang)</span>`;

      backdrop.innerHTML = `
        <div id="cth-confirm-modal">
          <h3>📊 Dự đoán Token &amp; RPD trước khi dịch</h3>
          <div class="cth-est-card">
            <div style="display:flex;gap:6px;margin-bottom:8px;">
              <select id="cth-cfm-type" class="cth-select" style="flex:1;">
                <option value="manga">Manga (Nhật)</option>
                <option value="manhwa">Manhwa (Hàn)</option>
                <option value="manhua">Manhua (Trung)</option>
                <option value="comic">Comic (Âu Mỹ)</option>
              </select>
              <select id="cth-cfm-genre" class="cth-select" style="flex:1.2;">
                <option>Hành động / Fantasy</option>
                <option>Học đường / Đời thường</option>
                <option>Tiên hiệp / Tu tiên</option>
                <option>Đô thị / Hệ thống / Thợ săn</option>
                <option>Hài hước</option>
                <option>Lãng mạn / Ngôn tình</option>
                <option>Kinh dị / Trinh thám</option>
                <option>Isekai / Chuyển sinh</option>
              </select>
            </div>
            <div>• <b>Toàn truyện (${est.totalPages} trang, ${est.cachedCount} cache = 0):</b> ~<b>${fmt(est.estRpd)} RPD</b> • ~<b>${fmt(est.totalEstTokens)}</b> token</div>
            <div>• <b>Trung bình 1 trang:</b> ~${est.avgRpdPerPage} RPD • ~${fmt(est.avgPerPage)} token</div>
            <div>• <b>Dịch từng khung riêng:</b> 1 RPD • ~350 token / khung</div>
            <div style="margin-top:4px;">• <b>Còn lại hôm nay (PT):</b> <b>${fmt(est.remainingRpd)} RPD</b> (${fmt(est.remainingQuota)} tok)</div>
            <div style="margin-top:3px;">${statusHtml}</div>
          </div>
          <div class="cth-est-actions">
            <button class="cth-btn cth-btn-primary" id="cth-cfm-all">⚡ Dịch toàn truyện (~${fmt(est.estRpd)} RPD • ~${fmt(est.totalEstTokens)} tok)</button>
            <button class="cth-btn" id="cth-cfm-single">⌖ Chuyển sang Dịch từng khung (1 RPD/khung)</button>
            <button class="cth-btn" id="cth-cfm-cancel" style="background:#334155;">Hủy</button>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);

      const typeEl = backdrop.querySelector("#cth-cfm-type");
      const genreEl = backdrop.querySelector("#cth-cfm-genre");
      typeEl.value = state.settings.comicType || "manga";
      genreEl.value = state.settings.defaultGenre || "Hành động / Fantasy";

      const saveSelection = async () => {
        const comicType = typeEl.value;
        const defaultGenre = genreEl.value;
        const readingOrder = comicType === "manga" ? "RTL" : "LTR";
        state.settings.comicType = comicType;
        state.settings.defaultGenre = defaultGenre;
        state.settings.readingOrder = readingOrder;
        await sendBg({
          type: "SAVE_SETTINGS",
          settings: { comicType, defaultGenre, readingOrder }
        }).catch(() => {});
      };

      const close = (choice) => {
        backdrop.remove();
        resolve(choice);
      };
      backdrop.querySelector("#cth-cfm-all").addEventListener("click", async () => {
        await saveSelection();
        close("all");
      });
      backdrop.querySelector("#cth-cfm-single").addEventListener("click", async () => {
        await saveSelection();
        close("bubble");
      });
      backdrop.querySelector("#cth-cfm-cancel").addEventListener("click", () => close("cancel"));
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) close("cancel");
      });
    });
  }

  async function scanFullChapter() {
    mountFab();
    try {
      const boot = await sendBg({ type: "GET_BOOTSTRAP" });
      state.settings = boot.settings;
      state.quota = boot.quota;
      const layoutMode = getSelectedLayoutMode();
      const readingOrder = state.settings.readingOrder || "RTL";

      setStatus(`Đang quét trang (${MODE_LABELS[layoutMode] || layoutMode})...`);
      const { mode, pages } = await window.CTHScanner.triggerLazyLoadAll(layoutMode, readingOrder, (pct) => {
        setStatus(`Đang quét danh sách ảnh (${MODE_LABELS[layoutMode] || layoutMode})... ${pct}%`);
      });

      // If chapter already cached, restore immediately without asking
      const chapCacheResp = await sendBg({ type: "GET_CHAPTER_CACHE", pageUrl: window.location.href }).catch(() => null);
      const hasChapCache = Boolean(
        chapCacheResp?.entry?.pagesByIndex && Object.keys(chapCacheResp.entry.pagesByIndex).length > 0
      );

      if (!hasChapCache && pages.length > 0) {
        const urls = pages.map((p) => p.url).filter((u) => u && !u.startsWith("blob:"));
        const cacheResp = urls.length
          ? await sendBg({ type: "GET_CACHED_PAGES", imageUrls: urls }).catch(() => ({ hits: {} }))
          : { hits: {} };
        const est = computeEstimate(pages, mode, state.quota, cacheResp?.hits || {}, state.settings);
        const choice = await showPreTranslateModal(est);
        if (choice === "cancel") {
          setStatus("Đã hủy dịch.");
          return;
        }
        if (choice === "bubble") {
          toggleScrollMode();
          return;
        }
      }

      setStatus(`[${MODE_LABELS[mode] || mode}] Tìm thấy ${pages.length} trang. Bắt đầu dịch...`);
      await translatePagesList(pages, { mode });
    } catch (err) {
      state.scanning = false;
      updateFabButtons();
      setStatus(`Lỗi khi quét chap: ${err?.message || err}`, "error");
    }
  }

  async function scanVisiblePageOnly() {
    mountFab();
    try {
      const boot = await sendBg({ type: "GET_BOOTSTRAP" });
      state.settings = boot.settings;
      const readingOrder = state.settings.readingOrder || "RTL";
      const { mode, pages } = window.CTHScanner.scanComicPages(getSelectedLayoutMode(), readingOrder);
      const visible = window.CTHScanner.findVisiblePage(pages);
      if (!visible) {
        setStatus("Không thấy trang truyện nào trong màn hình hiện tại.", "warn");
        return;
      }
      await translatePagesList([visible], { mode });
    } catch (err) {
      state.scanning = false;
      updateFabButtons();
      setStatus(`Lỗi khi dịch trang: ${err?.message || err}`, "error");
    }
  }

  async function restoreCachedPagesIfAny() {
    const boot = await sendBg({ type: "GET_BOOTSTRAP" }).catch(() => null);
    if (!boot) return;
    state.settings = boot.settings;
    state.quota = boot.quota;
    if (modeSelect) modeSelect.value = state.settings.layoutMode || "auto";

    const { pages } = window.CTHScanner.scanComicPages(
      state.settings.layoutMode || "auto",
      state.settings.readingOrder || "RTL"
    );
    if (!pages.length) return;

    const cacheResp = await sendBg({
      type: "GET_CACHED_PAGES",
      imageUrls: pages.map((p) => p.url)
    }).catch(() => null);

    if (!cacheResp || !cacheResp.hits) return;
    let restored = 0;
    for (const p of pages) {
      const hit = cacheResp.hits[p.url];
      if (!hit || !Array.isArray(hit.bubbles) || !hit.bubbles.length) continue;
      const imgResp = await sendBg({
        type: "FETCH_IMAGE_BASE64",
        imageUrl: p.url,
        pageUrl: window.location.href
      }).catch(() => null);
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
      setStatus(`Đã nạp lại bản dịch đã lưu của ${restored} trang (0 token).`);
    }
  }

  let _selectLayer = null;
  let _selectBox = null;

  function stopScrollMode() {
    state.scrollMode = false;
    if (_selectLayer) {
      _selectLayer.remove();
      _selectLayer = null;
    }
    if (_selectBox) {
      _selectBox.remove();
      _selectBox = null;
    }
    updateFabButtons();
  }

  function findComicImageAtRect(clientRect) {
    const cx = clientRect.left + clientRect.width / 2;
    const cy = clientRect.top + clientRect.height / 2;
    const { pages } = window.CTHScanner.scanComicPages(
      getSelectedLayoutMode(),
      state.settings.readingOrder || "RTL"
    );
    for (const p of pages) {
      const r = getRenderedImageRect(p.img);
      if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) {
        return p;
      }
    }
    return null;
  }

  async function translateSingleBubbleRegion(clientRect) {
    const page = findComicImageAtRect(clientRect);
    if (!page) {
      setStatus("Hãy khoanh chuột bên trong 1 ảnh trang truyện.", "warn");
      return;
    }

    const r = getRenderedImageRect(page.img);
    const rx1 = Math.max(r.left, clientRect.left);
    const ry1 = Math.max(r.top, clientRect.top);
    const rx2 = Math.min(r.right, clientRect.right);
    const ry2 = Math.min(r.bottom, clientRect.bottom);
    if (rx2 - rx1 < 18 || ry2 - ry1 < 16) return;

    const rec = ensureCanvasForPage(page.img, page.url);
    setPageBadge(rec, "Đang dịch khung đã chọn...");
    setStatus("⌖ Đang dịch riêng khung thoại bạn khoanh...");

    try {
      const fullDataUrl = rec.sourceDataUrl || (await getPageDataUrl(page.img, page.url));
      const im = await loadImageFromDataUrl(fullDataUrl);
      const iw = im.naturalWidth || im.width;
      const ih = im.naturalHeight || im.height;

      // Map screen rect -> normalized 0..1000 & pixel coordinates on full image
      const xmin = Math.max(0, Math.min(1000, Math.round(((rx1 - r.left) / Math.max(1, r.width)) * 1000)));
      const ymin = Math.max(0, Math.min(1000, Math.round(((ry1 - r.top) / Math.max(1, r.height)) * 1000)));
      const xmax = Math.max(0, Math.min(1000, Math.round(((rx2 - r.left) / Math.max(1, r.width)) * 1000)));
      const ymax = Math.max(0, Math.min(1000, Math.round(((ry2 - r.top) / Math.max(1, r.height)) * 1000)));

      const sx = Math.max(0, Math.min(iw - 1, Math.floor((xmin / 1000) * iw)));
      const sy = Math.max(0, Math.min(ih - 1, Math.floor((ymin / 1000) * ih)));
      const sw = Math.max(8, Math.min(iw - sx, Math.ceil(((xmax - xmin) / 1000) * iw)));
      const sh = Math.max(8, Math.min(ih - sy, Math.ceil(((ymax - ymin) / 1000) * ih)));

      // Fit single-bubble crop strictly inside 1 Vision tile (<= 384x384) to minimize image tokens!
      const maxDim = 384;
      const scale =
        Math.max(sw, sh) > maxDim
          ? maxDim / Math.max(sw, sh)
          : sw < 180
            ? Math.min(2, 180 / sw)
            : 1;
      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = Math.max(32, Math.round(sw * scale));
      cropCanvas.height = Math.max(32, Math.round(sh * scale));
      const cropCtx = cropCanvas.getContext("2d");
      cropCtx.fillStyle = "#FFFFFF";
      cropCtx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);
      cropCtx.drawImage(im, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);
      const cropDataUrl = cropCanvas.toDataURL("image/jpeg", 0.72);

      const resp = await sendBg({
        type: "TRANSLATE_PAGE",
        imageUrl: "",
        inlineDataUrl: cropDataUrl,
        pageTitle: document.title,
        pageUrl: window.location.href,
        pageIndex: page.index || 1,
        totalPages: 1,
        prevContext: rec.context_summary || "",
        bypassCache: true,
        singleBubble: true
      });

      if (resp.limitReached) {
        setPageBadge(rec, "");
        window.alert("⛔ Đã hết hạn mức token của các AI đang bật hôm nay.");
        stopScrollMode();
        return;
      }

      state.quota = resp.quota;
      const detected = resp.bubbles || [];
      const mergedText = detected.map((b) => b.text_vi).filter(Boolean).join(" ").trim();
      const firstStyle = detected[0]?.style || "dialogue";
      const firstBg = detected[0]?.bg_type || "solid_bubble";

      if (!mergedText) {
        setPageBadge(rec, "");
        setStatus("Không thấy lời thoại cần dịch trong vùng đã khoanh.", "warn");
        return;
      }

      const newBubble = {
        id: `sel_${Date.now()}`,
        order: (rec.bubbles?.length || 0) + 1,
        box_2d: [ymin, xmin, ymax, xmax],
        style: firstStyle,
        bg_type: firstBg,
        text_vi: mergedText,
        uppercase: firstStyle === "action" || firstStyle === "dialogue",
        font_scale: 1.0
      };

      rec.sourceDataUrl = fullDataUrl;
      rec.bubbles = [...(rec.bubbles || []), newBubble];
      rec.context_summary = resp.context_summary || rec.context_summary;

      await window.CTHRenderer.renderOverlayForPage({
        canvas: rec.canvas,
        sourceDataUrl: rec.sourceDataUrl,
        bubbles: rec.bubbles,
        settings: state.settings
      });
      syncCanvasPosition(rec);
      setPageBadge(rec, "");

      if (page.url && !page.url.startsWith("blob:")) {
        await sendBg({
          type: "SAVE_MANUAL_EDIT",
          imageUrl: page.url,
          pageUrl: window.location.href,
          bubbles: rec.bubbles,
          context_summary: rec.context_summary
        }).catch(() => {});
      }

      const q = state.quota;
      setStatus(
        `✓ Đã dịch khung (${resp.tokensUsed || 0} token) • Còn kéo khung khác hoặc bấm Esc để tắt` +
          (q ? ` • Hôm nay: ${q.usedTokens.toLocaleString("vi-VN")}/${q.dailyTokenLimit.toLocaleString("vi-VN")}` : "")
      );
    } catch (err) {
      setPageBadge(rec, "");
      logPageError(page.index || 1, err?.message || String(err));
      setStatus(`Lỗi dịch khung: ${err.message}`, "error");
    }
  }

  async function toggleScrollMode() {
    mountFab();
    if (state.scrollMode) {
      stopScrollMode();
      setStatus("Đã tắt chế độ Dịch từng khung.");
      return false;
    }

    const boot = await sendBg({ type: "GET_BOOTSTRAP" }).catch(() => null);
    if (boot) {
      state.settings = boot.settings;
      state.quota = boot.quota;
    }

    state.scrollMode = true;
    updateFabButtons();

    _selectLayer = document.createElement("div");
    _selectLayer.id = "cth-select-layer";
    document.body.appendChild(_selectLayer);

    let startX = 0;
    let startY = 0;
    let dragging = false;

    _selectLayer.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      _selectBox = document.createElement("div");
      _selectBox.id = "cth-select-rect";
      _selectBox.style.left = `${startX}px`;
      _selectBox.style.top = `${startY}px`;
      _selectBox.style.width = "0px";
      _selectBox.style.height = "0px";
      document.body.appendChild(_selectBox);
      e.preventDefault();
    });

    _selectLayer.addEventListener("mousemove", (e) => {
      if (!dragging || !_selectBox) return;
      const x = Math.min(startX, e.clientX);
      const y = Math.min(startY, e.clientY);
      const w = Math.abs(e.clientX - startX);
      const h = Math.abs(e.clientY - startY);
      _selectBox.style.left = `${x}px`;
      _selectBox.style.top = `${y}px`;
      _selectBox.style.width = `${w}px`;
      _selectBox.style.height = `${h}px`;
    });

    _selectLayer.addEventListener("mouseup", (e) => {
      if (!dragging) return;
      dragging = false;
      const rect = _selectBox ? _selectBox.getBoundingClientRect() : null;
      if (_selectBox) {
        _selectBox.remove();
        _selectBox = null;
      }
      if (rect && rect.width >= 20 && rect.height >= 16) {
        translateSingleBubbleRegion(rect);
      }
    });

    setStatus("⌖ Đã bật Dịch từng khung: kéo chuột khoanh 1 khung thoại bất kỳ để dịch (Esc để tắt).");
    return true;
  }

  function updateFabButtons() {
    if (!scanAllBtn) return;
    if (state.scanning) {
      scanAllBtn.textContent = "⏹ Dừng";
      scanAllBtn.className = "cth-btn cth-btn-danger";
    } else {
      scanAllBtn.textContent = "⚡ Toàn truyện";
      scanAllBtn.className = "cth-btn cth-btn-primary";
    }
    if (scrollBtn) {
      scrollBtn.classList.toggle("cth-btn-active", state.scrollMode);
      scrollBtn.textContent = state.scrollMode ? "⌖ Từng khung: ON" : "⌖ Từng khung";
    }
    toggleBtn.classList.toggle("cth-btn-active", state.overlaysVisible);
    toggleBtn.textContent = state.overlaysVisible ? "Dịch" : "Gốc";
    editBtn.classList.toggle("cth-btn-active", state.editMode);
  }

  function mountFab() {
    if (fabEl) {
      fabEl.style.display = "block";
      return;
    }
    if (!document.body) return;
    fabEl = document.createElement("div");
    fabEl.id = "cth-fab";
    fabEl.innerHTML = `
      <div class="cth-fab-pill">
        <select id="cth-mode" class="cth-select" title="Kiểu hiển thị trang truyện">
          <option value="auto">Tự động</option>
          <option value="single">Single Page</option>
          <option value="double">Double Page</option>
          <option value="wide_strip">Wide Strip</option>
          <option value="long_strip">Long Strip</option>
        </select>
        <button class="cth-btn cth-btn-primary" id="cth-scan-all" title="Chế độ 1: Dịch toàn bộ chap">⚡ Toàn truyện</button>
        <button class="cth-btn" id="cth-scroll-mode" title="Chế độ 2: Khoanh chuột dịch từng khung thoại bất kỳ">⌖ Từng khung</button>
        <button class="cth-btn cth-btn-active" id="cth-toggle" title="Phím tắt: Alt+T">Dịch</button>
        <button class="cth-btn" id="cth-edit" title="Bật rồi click lên chữ đã dịch để sửa">Sửa</button>
        <button class="cth-btn" id="cth-open-hub" title="Mở Hub Bộ truyện & Cài đặt">Hub</button>
        <button class="cth-btn" id="cth-close-fab" title="Ẩn thanh nổi này (mở lại từ Hub hoặc F5)" style="padding:6px 8px;color:#fca5a5;">✕</button>
      </div>
      <div class="cth-status-bar" id="cth-status" style="display:none;"></div>
    `;
    document.body.appendChild(fabEl);

    modeSelect = fabEl.querySelector("#cth-mode");
    scanAllBtn = fabEl.querySelector("#cth-scan-all");
    scrollBtn = fabEl.querySelector("#cth-scroll-mode");
    toggleBtn = fabEl.querySelector("#cth-toggle");
    editBtn = fabEl.querySelector("#cth-edit");
    statusEl = fabEl.querySelector("#cth-status");

    modeSelect.value = state.settings.layoutMode || "auto";
    modeSelect.addEventListener("change", () => {
      state.settings.layoutMode = modeSelect.value;
      sendBg({ type: "SAVE_SETTINGS", settings: { layoutMode: modeSelect.value } }).catch(() => {});
      setStatus(`Đã chọn chế độ: ${MODE_LABELS[modeSelect.value] || modeSelect.value}`);
    });

    scanAllBtn.addEventListener("click", () => {
      if (state.scanning) {
        state.cancelRequested = true;
      } else {
        stopScrollMode();
        scanFullChapter();
      }
    });
    scrollBtn.addEventListener("click", () => {
      toggleScrollMode();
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
        setStatus("Chế độ sửa khung BẬT: click trực tiếp lên chữ đã dịch để chỉnh font/câu.");
      } else {
        setStatus("");
      }
    });
    fabEl.querySelector("#cth-open-hub").addEventListener("click", () => {
      sendBg({ type: "OPEN_SIDEPANEL" }).catch(() => {});
    });
    fabEl.querySelector("#cth-close-fab").addEventListener("click", () => {
      stopScrollMode();
      closeInlineEditor();
      if (fabEl) fabEl.style.display = "none";
    });

    updateFabButtons();
  }

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.scrollMode) {
      stopScrollMode();
      setStatus("Đã tắt chế độ Dịch từng khung.");
      return;
    }
    if (e.altKey && e.key.toLowerCase() === "t") {
      state.overlaysVisible = !state.overlaysVisible;
      updateFabButtons();
      syncAllPositions();
    }
  });

  window.addEventListener("resize", syncAllPositions, { passive: true });
  setInterval(syncAllPositions, 700);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "CMD_ESTIMATE_TOKENS") {
      (async () => {
        const boot = await sendBg({ type: "GET_BOOTSTRAP" }).catch(() => null);
        const settings = boot?.settings || state.settings;
        const quota = boot?.quota || state.quota || { usedTokens: 0, dailyTokenLimit: 750000 };
        const { mode, pages } = window.CTHScanner.scanComicPages(
          getSelectedLayoutMode(),
          settings.readingOrder || "RTL"
        );
        const urls = pages.map((p) => p.url).filter((u) => u && !u.startsWith("blob:"));
        const cacheResp = urls.length
          ? await sendBg({ type: "GET_CACHED_PAGES", imageUrls: urls }).catch(() => ({ hits: {} }))
          : { hits: {} };
        const cacheHits = cacheResp?.hits || {};

        const est = computeEstimate(pages, mode, quota, cacheHits, settings);
        sendResponse({ ok: true, mode, ...est });
      })();
      return true;
    }
    if (msg.type === "CMD_SCAN_ALL") {
      stopScrollMode();
      scanFullChapter();
      sendResponse({ ok: true });
    } else if (msg.type === "CMD_TOGGLE_SCROLL_MODE") {
      toggleScrollMode().then((scrollMode) => sendResponse({ ok: true, scrollMode }));
      return true;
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
      if (modeSelect && state.settings.layoutMode) {
        modeSelect.value = state.settings.layoutMode;
      }
      if (fabEl) {
        fabEl.style.display = state.settings.showFab === false ? "none" : "block";
      }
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
    } else if (msg.type === "CMD_SCRAPE_AISTUDIO_RATELIMIT") {
      if (location.hostname !== "aistudio.google.com") {
        sendResponse({ ok: false, rows: [], url: location.href });
        return false;
      }
      const parseCompactNum = (raw) => {
        const s = String(raw || "").trim().replace(/,/g, "").replace(/\s+/g, "");
        const m = s.match(/^(\d+(?:\.\d+)?)([KMB])?$/i);
        if (!m) return NaN;
        const val = parseFloat(m[1]);
        const unit = (m[2] || "").toUpperCase();
        if (unit === "K") return Math.round(val * 1000);
        if (unit === "M") return Math.round(val * 1000000);
        if (unit === "B") return Math.round(val * 1000000000);
        return Math.round(val);
      };
      const queryAllDeep = (selector, root = document) => {
        const out = [];
        try {
          out.push(...root.querySelectorAll(selector));
        } catch {}
        const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
        for (const el of all) {
          if (el.shadowRoot) {
            out.push(...queryAllDeep(selector, el.shadowRoot));
          }
        }
        return out;
      };
      const getCleanText = (el) => {
        if (!el) return "";
        const clone = el.cloneNode(true);
        clone
          .querySelectorAll("mat-icon, .material-icons, .material-symbols-outlined, .material-symbols-rounded, [aria-hidden='true'], svg")
          .forEach((n) => n.remove());
        return String(clone.innerText || clone.textContent || "").replace(/\s+/g, " ").trim();
      };
      const ratioRe = /(\d[\d,]*(?:\.\d+)?\s*[KMB]?)\s*\/\s*(\d[\d,]*(?:\.\d+)?\s*[KMB]?|Unlimited|∞)/gi;
      const rows = [];

      // Pass 1: Standard & Angular Material table rows (including inside Shadow DOM)
      const rowEls = queryAllDeep("tr, [role='row'], mat-row");
      for (const tr of rowEls) {
        const cells = tr.querySelectorAll("td, [role='cell'], [role='gridcell'], mat-cell");
        const cellTexts = Array.from(cells).map((c) => getCleanText(c)).filter(Boolean);
        const txt = cellTexts.length ? cellTexts.join("  ") : getCleanText(tr);
        if (!txt || !/\//.test(txt)) continue;
        const ratios = [...txt.matchAll(ratioRe)];
        if (ratios.length < 1) continue;
        let name = "";
        for (const cTxt of cellTexts) {
          if (!cTxt || /\//.test(cTxt) || /^(model|name|category|rpm|tpm|rpd|text-out models|other models|live api|multi-modal generative models)$/i.test(cTxt)) {
            continue;
          }
          name = cTxt;
          break;
        }
        if (!name) {
          name = txt.split(/\s{2,}|\t/)[0].trim();
        }
        if (!name || /^(model|name|category|rpm|tpm|rpd)$/i.test(name)) continue;
        // Prefer the RPD column (last ratio on the row)
        const rpdMatch = ratios[ratios.length - 1];
        const rpdUsed = parseCompactNum(rpdMatch[1]);
        const rpdLimit = parseCompactNum(rpdMatch[2]);
        if (Number.isFinite(rpdUsed)) {
          rows.push({ name, rawText: txt.slice(0, 180), rpdUsed, rpdLimit: Number.isFinite(rpdLimit) ? rpdLimit : 0 });
        }
      }

      // Pass 2: Fallback text-line scanner (handles custom div/flex/grid layouts)
      if (!rows.length) {
        const bodyText = String(document.body?.innerText || "");
        const lines = bodyText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const modelLineRe = /\b(gemma\s*4|gemini\s*(?:3\.5|3\.1|3\.8|3\.6|3(?:\.0)?|4|helium))\b/i;
        for (let i = 0; i < lines.length; i++) {
          if (!modelLineRe.test(lines[i])) continue;
          const name = lines[i];
          const windowText = lines.slice(i, Math.min(lines.length, i + 8)).join(" ");
          const ratios = [...windowText.matchAll(ratioRe)];
          if (!ratios.length) continue;
          const capped = ratios.slice(0, 3);
          const rpdMatch = capped[capped.length - 1];
          const rpdUsed = parseCompactNum(rpdMatch[1]);
          const rpdLimit = parseCompactNum(rpdMatch[2]);
          if (Number.isFinite(rpdUsed)) {
            rows.push({ name, rawText: windowText.slice(0, 180), rpdUsed, rpdLimit: Number.isFinite(rpdLimit) ? rpdLimit : 0 });
          }
        }
      }

      sendResponse({ ok: true, rows, url: location.href, rowElCount: rowEls.length });
    }
    return false;
  });

  async function init() {
    const boot = await sendBg({ type: "GET_BOOTSTRAP" }).catch(() => null);
    if (boot) {
      state.settings = boot.settings;
      state.quota = boot.quota;
    }
    const { pages } = window.CTHScanner.scanComicPages(
      state.settings.layoutMode || "auto",
      state.settings.readingOrder || "RTL"
    );
    if (pages.length > 0 && state.settings.showFab !== false) {
      mountFab();
      restoreCachedPagesIfAny();
    } else {
      setTimeout(() => {
        const later = window.CTHScanner.scanComicPages(
          state.settings.layoutMode || "auto",
          state.settings.readingOrder || "RTL"
        );
        if (later.pages.length > 0 && state.settings.showFab !== false) {
          mountFab();
          restoreCachedPagesIfAny();
        }
      }, 2000);
    }
  }

  init();
  window.CTHOverlayUI = { scanFullChapter, scanVisiblePageOnly, mountFab };
})();
