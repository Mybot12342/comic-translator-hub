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
    runFastMode: null, // null = auto from series memory, true = Dịch nhanh, false = Học ngữ cảnh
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
            err.isSafetyBlocked = Boolean(resp.isSafetyBlocked);
            err.attemptDurationMs = Number(resp.attemptDurationMs || 0);
            err.triedModels = Array.isArray(resp.triedModels) ? resp.triedModels : [];
            err.failureNotes = Array.isArray(resp.failureNotes) ? resp.failureNotes : [];
            err.finishReason = String(resp.finishReason || "");
            err.blockReason = String(resp.blockReason || "");
            err.rawPreview = String(resp.rawPreview || "");
            err.partsCount = Number(resp.partsCount || 0);
            err.thoughtParts = Number(resp.thoughtParts || 0);
            err.parseFailed = Boolean(resp.parseFailed);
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

  function revokeBakedUrl(rec) {
    if (rec?.bakedUrl && rec.bakedUrl.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(rec.bakedUrl);
      } catch {}
    }
    if (rec) rec.bakedUrl = "";
  }

  const virtualBakedByUrl = new Map();
  let virtualStripObserver = null;
  function ensureVirtualStripObserver() {
    if (virtualStripObserver) return;
    const strip = document.querySelector(".reader-strip");
    if (!strip) return;
    virtualStripObserver = new MutationObserver((mutations) => {
      for (const mut of mutations) {
        for (const node of mut.addedNodes) {
          if (!node || node.nodeType !== 1) continue;
          const imgs = node.tagName === "IMG" ? [node] : node.querySelectorAll ? Array.from(node.querySelectorAll("img")) : [];
          for (const im of imgs) {
            const rawUrl = im.getAttribute("src") || im.currentSrc || im.src || "";
            const rec = virtualBakedByUrl.get(rawUrl);
            if (rec && rec.bakedUrl) {
              rec.img = im;
              if (state.overlaysVisible) {
                if (im.hasAttribute("srcset")) im.removeAttribute("srcset");
                if (im.src !== rec.bakedUrl) im.src = rec.bakedUrl;
                rec.appliedBaked = true;
              } else {
                rec.appliedBaked = false;
              }
            }
          }
        }
      }
    });
    virtualStripObserver.observe(strip, { childList: true, subtree: true });
  }

  function applyBakedImage(rec) {
    if (!rec) return;
    if (rec.url && rec.bakedUrl) {
      virtualBakedByUrl.set(rec.url, rec);
      ensureVirtualStripObserver();
    }
    if ((!rec.img || !document.body.contains(rec.img)) && rec.slotEl) {
      const liveImg = rec.slotEl.querySelector("img");
      if (liveImg) rec.img = liveImg;
    }
    if (!rec.img || !document.body.contains(rec.img)) return;
    const safeOrigSrc =
      rec.origSrc && rec.origSrc !== rec.bakedUrl && !(rec.bakedUrl && rec.origSrc.startsWith("blob:") && rec.url && !rec.url.startsWith("blob:"))
        ? rec.origSrc
        : rec.url || rec.origSrc || "";
    if (state.overlaysVisible && rec.bakedUrl) {
      if (rec.origSrcset && rec.img.hasAttribute("srcset")) {
        rec.img.removeAttribute("srcset");
      }
      if (rec.img.src !== rec.bakedUrl) {
        rec.img.src = rec.bakedUrl;
      }
      rec.appliedBaked = true;
    } else if (rec.appliedBaked || (rec.bakedUrl && rec.img.src === rec.bakedUrl)) {
      if (rec.origSrcset) {
        rec.img.setAttribute("srcset", rec.origSrcset);
      }
      if (safeOrigSrc && rec.img.src !== safeOrigSrc) {
        rec.img.src = safeOrigSrc;
      }
      rec.appliedBaked = false;
    }
    rec.img.classList.toggle("cth-edit-active", state.editMode && state.overlaysVisible && Boolean(rec.bakedUrl));
  }

  function removePageRecord(img) {
    const rec = state.pageRecords.get(img);
    if (!rec) return;
    if (rec.appliedBaked && rec.img && document.body.contains(rec.img)) {
      if (rec.origSrcset) rec.img.setAttribute("srcset", rec.origSrcset);
      if (rec.origSrc) rec.img.src = rec.origSrc;
      rec.img.classList.remove("cth-edit-active");
    }
    revokeBakedUrl(rec);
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
    // getBoundingClientRect() already includes CSS transforms/zoom on the img or its ancestors,
    // while computed border/padding remain in untransformed CSS px -> rescale them into rendered px.
    const ow = img.offsetWidth || 0;
    const oh = img.offsetHeight || 0;
    const sx = ow > 0 && rect.width > 0 ? rect.width / ow : 1;
    const sy = oh > 0 && rect.height > 0 ? rect.height / oh : 1;
    const bl = (parseFloat(cs.borderLeftWidth) || 0) * sx;
    const br = (parseFloat(cs.borderRightWidth) || 0) * sx;
    const bt = (parseFloat(cs.borderTopWidth) || 0) * sy;
    const bb = (parseFloat(cs.borderBottomWidth) || 0) * sy;
    const pl = (parseFloat(cs.paddingLeft) || 0) * sx;
    const pr = (parseFloat(cs.paddingRight) || 0) * sx;
    const pt = (parseFloat(cs.paddingTop) || 0) * sy;
    const pb = (parseFloat(cs.paddingBottom) || 0) * sy;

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
        bottom: contentTop + contentH,
        scaleX: sx,
        scaleY: sy
      };
    }

    let drawnW = contentW;
    let drawnH = contentH;
    if (fit === "contain" || fit === "scale-down") {
      const scale = Math.min(contentW / natW, contentH / natH, fit === "scale-down" ? 1 : Infinity);
      drawnW = natW * scale;
      drawnH = natH * scale;
    } else if (fit === "none") {
      drawnW = natW * sx;
      drawnH = natH * sy;
    }

    const posTokens = String(cs.objectPosition || "50% 50%").trim().split(/\s+/);
    const parsePos = (tok, freeSpace, isX) => {
      if (!tok || tok === "center") return freeSpace * 0.5;
      if ((isX && tok === "left") || (!isX && tok === "top")) return 0;
      if ((isX && tok === "right") || (!isX && tok === "bottom")) return freeSpace;
      if (tok.endsWith("%")) return (parseFloat(tok) / 100) * freeSpace;
      if (tok.endsWith("px")) return (parseFloat(tok) || 0) * (isX ? sx : sy);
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
      bottom: top + drawnH,
      scaleX: sx,
      scaleY: sy
    };
  }

  // ResizeObserver keeps badge/overlay anchored when reader resizes containers without firing window resize
  const _resizeObservedEls = new WeakSet();
  let _layoutResizeObserver = null;
  function observeLayoutResize(el) {
    if (!el || typeof ResizeObserver === "undefined") return;
    if (_resizeObservedEls.has(el)) return;
    if (!_layoutResizeObserver) {
      _layoutResizeObserver = new ResizeObserver(() => scheduleSyncPositions());
    }
    try {
      _layoutResizeObserver.observe(el);
      _resizeObservedEls.add(el);
    } catch {
      /* ignore non-element */
    }
  }

  function syncCanvasPosition(rec) {
    if (!rec.img || !document.body.contains(rec.img)) {
      if (rec.slotEl) {
        const liveImg = rec.slotEl.querySelector("img");
        if (liveImg) {
          rec.img = liveImg;
        } else {
          if (rec.badge) rec.badge.style.display = "none";
          return;
        }
      } else {
        removePageRecord(rec.img);
        return;
      }
    }
    // In Single/Double Page readers, the same <img> element may have its src swapped on Next Page
    const liveUrl = window.CTHScanner.resolveImageUrl(rec.img);
    const isSameImage =
      !liveUrl ||
      !rec.url ||
      liveUrl === rec.url ||
      (rec.bakedUrl && liveUrl === rec.bakedUrl) ||
      (rec.origSrc && liveUrl === rec.origSrc);
    if (!isSameImage) {
      removePageRecord(rec.img);
      return;
    }

    // Re-apply baked image if a SPA re-render reset img.src
    if (rec.bakedUrl) {
      applyBakedImage(rec);
    }
    observeLayoutResize(rec.img);
    if (rec.slotEl) observeLayoutResize(rec.slotEl);

    if (rec.badge) {
      const rect = getRenderedImageRect(rec.img);
      const top = rect.top + window.scrollY;
      const left = rect.left + window.scrollX;
      rec.badge.style.top = `${top + 8}px`;
      rec.badge.style.left = `${left + 8}px`;
      rec.badge.style.display = rect.width > 0 ? "block" : "none";
    }
  }

  function syncAllPositions() {
    const seen = new Set();
    for (const rec of Array.from(state.pageRecords.values())) {
      if (!rec || seen.has(rec)) continue;
      seen.add(rec);
      syncCanvasPosition(rec);
    }
    for (const rec of Array.from(virtualBakedByUrl.values())) {
      if (!rec || seen.has(rec)) continue;
      seen.add(rec);
      syncCanvasPosition(rec);
    }
  }

  let _syncRaf = 0;
  function scheduleSyncPositions() {
    if (_syncRaf) return;
    _syncRaf = requestAnimationFrame(() => {
      _syncRaf = 0;
      syncAllPositions();
    });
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
    if (rec && rec.url !== url && (!rec.bakedUrl || url !== rec.bakedUrl) && (!rec.origSrc || url !== rec.origSrc)) {
      removePageRecord(img);
      rec = null;
    }
    if (!rec) {
      if (!img.dataset.cthClickBound) {
        img.dataset.cthClickBound = "1";
        img.addEventListener("click", (e) => onImageClick(e, img));
      }

      rec = {
        img,
        url,
        origSrc: img.getAttribute("src") || img.src || url || "",
        origSrcset: img.getAttribute("srcset") || "",
        bakedUrl: "",
        appliedBaked: false,
        canvas: null,
        badge: null,
        sourceDataUrl: null,
        imageHash: "",
        imageAspect: 0,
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

  function onImageClick(event, img) {
    if (!state.editMode) return;
    const rec = state.pageRecords.get(img);
    if (!rec || !rec.bubbles.length) return;

    const rect = getRenderedImageRect(img);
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
        const baked = await window.CTHRenderer.bakeTranslatedImage({
          sourceDataUrl: rec.sourceDataUrl,
          bubbles: rec.bubbles,
          settings: state.settings
        });
        revokeBakedUrl(rec);
        rec.bakedUrl = baked.bakedUrl;
        applyBakedImage(rec);
      }
      await sendBg({
        type: "SAVE_MANUAL_EDIT",
        imageUrl: rec.url,
        pageUrl: window.location.href,
        imageHash: rec.imageHash || "",
        imageAspect: rec.imageAspect || 0,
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
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0);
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

  function getSelectedGenresList(settings = state.settings) {
    if (Array.isArray(settings?.selectedGenres) && settings.selectedGenres.length > 0) {
      return settings.selectedGenres.slice(0, 5);
    }
    const raw = String(settings?.defaultGenre || "").toLowerCase();
    const matched = GENRE_OPTIONS.filter((opt) =>
      raw
        .split(/[,/]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .some((t) => opt.toLowerCase().includes(t) || t.includes(opt.toLowerCase()))
    );
    return matched.length ? matched.slice(0, 5) : ["Hành động", "Fantasy"];
  }

  /**
   * Detect blank / solid-color full transition images (no text/edges) to skip at 0 tokens & 0 RPD.
   */
  function isBlankImage(im) {
    try {
      const sw = 48;
      const sh = Math.max(12, Math.min(96, Math.round(((im.naturalHeight || im.height || 1) / Math.max(1, im.naturalWidth || im.width || 1)) * sw)));
      const c = document.createElement("canvas");
      c.width = sw;
      c.height = sh;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(im, 0, 0, sw, sh);
      const data = ctx.getImageData(0, 0, sw, sh).data;
      let minL = 255;
      let maxL = 0;
      for (let i = 0; i < data.length; i += 4) {
        const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
        if (maxL - minL >= 22) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Compact a Manhwa/Manhua slice at dstW by collapsing dead empty white/black horizontal gutter bands
   * (> 14 consecutive uniform rows -> 8px padding). Keeps 100% of speech bubbles & exact chunk map!
   */
  function extractCompactedSlice(im, targetWidth = 480) {
    const srcW = Math.max(1, im?.naturalWidth || im?.width || 800);
    const srcH = Math.max(1, im?.naturalHeight || im?.height || 1000);
    const dstW = Math.min(targetWidth, srcW);
    const scaledH = Math.max(1, Math.round((srcH / srcW) * dstW));

    const c = document.createElement("canvas");
    c.width = dstW;
    c.height = scaledH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(im, 0, 0, dstW, scaledH);

    let data;
    try {
      data = ctx.getImageData(0, 0, dstW, scaledH).data;
    } catch {
      return {
        canvas: c,
        dstW,
        scaledH,
        compactH: scaledH,
        chunks: [{ srcY: 0, dstY: 0, h: scaledH }]
      };
    }

    const isEmptyRow = new Uint8Array(scaledH);
    const xStep = 4;
    for (let y = 0; y < scaledH; y++) {
      let minL = 255;
      let maxL = 0;
      let sumL = 0;
      let count = 0;
      const rowOff = y * dstW * 4;
      for (let x = 0; x < dstW; x += xStep) {
        const i = rowOff + x * 4;
        const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
        sumL += l;
        count++;
      }
      const avgL = count ? sumL / count : 255;
      if (maxL - minL < 18 && (avgL >= 235 || avgL <= 24)) {
        isEmptyRow[y] = 1;
      }
    }

    const chunks = [];
    let y = 0;
    let dstY = 0;
    while (y < scaledH) {
      if (isEmptyRow[y]) {
        let runEnd = y;
        while (runEnd < scaledH && isEmptyRow[runEnd]) runEnd++;
        const runLen = runEnd - y;
        if (runLen > 28) {
          // Collapse dead gutter band to 8px top + 8px bottom padding (keeps clean bubble separation)
          chunks.push({ srcY: y, dstY, h: 8 });
          dstY += 8;
          chunks.push({ srcY: runEnd - 8, dstY, h: 8 });
          dstY += 8;
        } else {
          chunks.push({ srcY: y, dstY, h: runLen });
          dstY += runLen;
        }
        y = runEnd;
      } else {
        let runEnd = y;
        while (runEnd < scaledH && !isEmptyRow[runEnd]) runEnd++;
        const runLen = runEnd - y;
        chunks.push({ srcY: y, dstY, h: runLen });
        dstY += runLen;
        y = runEnd;
      }
    }

    // Merge touching source chunks so drawImage calls stay minimal
    const mergedChunks = [];
    for (const ch of chunks) {
      const prev = mergedChunks[mergedChunks.length - 1];
      if (prev && prev.srcY + prev.h === ch.srcY && prev.dstY + prev.h === ch.dstY) {
        prev.h += ch.h;
      } else if (ch.h > 0) {
        mergedChunks.push({ ...ch });
      }
    }

    const compactH = Math.max(1, dstY);
    return {
      canvas: c,
      dstW,
      scaledH,
      compactH: mergedChunks.length ? compactH : scaledH,
      chunks: mergedChunks.length ? mergedChunks : [{ srcY: 0, dstY: 0, h: scaledH }]
    };
  }

  /**
   * Compact & group consecutive Manhwa/Manhua slices (up to 6 slices, <= 1480px tall -> strictly <= 2 Vision tiles!)
   * Cuts token cost by >50% (from ~100k down to ~35k–48k on 161-slice chapters) with exact coordinate remapping.
   */
  function buildCompactedManhwaBundles(items, { targetWidth = 400, maxCompactH = 768, maxSlices = 4 } = {}) {
    const bundles = [];
    let cur = [];
    let curCompactH = 0;

    const flush = () => {
      if (!cur.length) return;
      bundles.push({
        items: cur.map((e) => e.item),
        compactedList: cur.map((e) => e.compacted),
        isBundled: cur.length > 1,
        isTallSingle: false
      });
      cur = [];
      curCompactH = 0;
    };

    for (const it of items) {
      const w = Math.max(1, it.im?.naturalWidth || it.im?.width || 800);
      const h = Math.max(1, it.im?.naturalHeight || it.im?.height || 1000);
      const isTallSingle = h > 2200 || h / w > 3.0;
      if (isTallSingle) {
        flush();
        bundles.push({ items: [it], compactedList: [], isBundled: false, isTallSingle: true });
        continue;
      }
      const compacted = extractCompactedSlice(it.im, targetWidth);
      if (cur.length > 0 && (cur.length >= maxSlices || curCompactH + compacted.compactH > maxCompactH)) {
        flush();
      }
      cur.push({ item: it, compacted });
      curCompactH += compacted.compactH;
    }
    flush();
    return bundles;
  }

  function stitchCompactedBundleForAI(bundle, quality = 0.78) {
    const list = bundle.compactedList || [];
    let dstW = 1;
    let totalH = 0;
    for (const c of list) {
      if (c.dstW > dstW) dstW = c.dstW;
      totalH += c.compactH;
    }
    totalH = Math.max(1, totalH);

    const outCanvas = document.createElement("canvas");
    outCanvas.width = dstW;
    outCanvas.height = totalH;
    const ctx = outCanvas.getContext("2d");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, dstW, totalH);

    const segments = [];
    let offsetY = 0;
    for (let i = 0; i < bundle.items.length; i++) {
      const item = bundle.items[i];
      const comp = list[i];
      for (const ch of comp.chunks) {
        const globalDstY = offsetY + ch.dstY;
        ctx.drawImage(comp.canvas, 0, ch.srcY, comp.dstW, ch.h, 0, globalDstY, comp.dstW, ch.h);
        segments.push({
          itemIdx: item.idx,
          sliceScaledH: comp.scaledH,
          srcY: ch.srcY,
          dstY: globalDstY,
          h: ch.h
        });
      }
      offsetY += comp.compactH;
    }

    return {
      dataUrl: outCanvas.toDataURL("image/jpeg", quality),
      segments,
      totalH,
      dstW
    };
  }

  function cloneBubbles(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((b) => b && typeof b === "object")
      .map((b) => ({
        ...b,
        box_2d: Array.isArray(b.box_2d) ? [...b.box_2d] : b.box_2d,
        _rawBox: Array.isArray(b._rawBox) ? [...b._rawBox] : b._rawBox
      }));
  }

  function split2UpBubblesToPages(bubbles, meta) {
    const out = new Map();
    if (!meta?.halves?.length) return out;
    for (const h of meta.halves) out.set(h.itemIdx, []);
    if (!Array.isArray(bubbles)) return out;
    for (const bub of bubbles) {
      if (!bub || !Array.isArray(bub.box_2d) || bub.box_2d.length !== 4) continue;
      const [ymin, xmin, ymax, xmax] = bub.box_2d;
      const cxPx = ((xmin + xmax) / 2000) * meta.canvasW;
      const y1Px = (ymin / 1000) * meta.canvasH;
      const y2Px = (ymax / 1000) * meta.canvasH;
      const x1Px = (xmin / 1000) * meta.canvasW;
      const x2Px = (xmax / 1000) * meta.canvasW;
      const boxW = Math.max(1, x2Px - x1Px);
      // Pick the half with the largest horizontal overlap (prevents edge bubbles from spilling across center divider!)
      let chosen = meta.halves[0];
      let bestOverlap = -1;
      for (const h of meta.halves) {
        const ov = Math.max(0, Math.min(x2Px, h.xEnd) - Math.max(x1Px, h.xStart));
        if (ov > bestOverlap) {
          bestOverlap = ov;
          chosen = h;
        }
      }
      // Reject severely straddling cross-page boxes (> 35% spilling into the sibling page)
      if (bestOverlap / boxW < 0.65) continue;
      const hw = Math.max(1, chosen.xEnd - chosen.xStart);
      const hh = Math.max(1, chosen.yEnd - chosen.yStart);
      const lx1 = Math.max(0, Math.min(1000, Math.round(((x1Px - chosen.xStart) / hw) * 1000)));
      const lx2 = Math.max(0, Math.min(1000, Math.round(((x2Px - chosen.xStart) / hw) * 1000)));
      const ly1 = Math.max(0, Math.min(1000, Math.round(((y1Px - chosen.yStart) / hh) * 1000)));
      const ly2 = Math.max(0, Math.min(1000, Math.round(((y2Px - chosen.yStart) / hh) * 1000)));
      if (lx2 - lx1 < 8 || ly2 - ly1 < 8) continue;
      const list = out.get(chosen.itemIdx);
      list.push({
        ...bub,
        id: `p${chosen.itemIdx + 1}_${bub.id}`,
        order: list.length + 1,
        box_2d: [ly1, lx1, ly2, lx2],
        _rawBox: Array.isArray(bub._rawBox) ? [...bub._rawBox] : [...bub.box_2d]
      });
    }
    return out;
  }

  function build2UpMangaQueue(toTranslate, readingOrder = "RTL") {
    const queue = [];
    let i = 0;
    while (i < toTranslate.length) {
      const a = toTranslate[i];
      const b = toTranslate[i + 1];
      const isPortrait = (it) => {
        const w = it?.im?.naturalWidth || it?.im?.width || 0;
        const h = it?.im?.naturalHeight || it?.im?.height || 0;
        return w > 0 && h > 0 && w <= h * 1.15;
      };
      if (b && isPortrait(a) && isPortrait(b)) {
        queue.push({ items: [a, b], compactedList: [], isBundled: false, is2Up: true, readingOrder, isTallSingle: false });
        i += 2;
      } else {
        queue.push({ items: [a], compactedList: [], isBundled: false, is2Up: false, isTallSingle: false });
        i += 1;
      }
    }
    return queue;
  }

  function stitch2UpPairForAI(pair, quality = 0.68) {
    const [a, b] = pair.items;
    const isRTL = String(pair.readingOrder || "RTL").toUpperCase() === "RTL";
    // RTL reading order puts the FIRST page on the RIGHT and SECOND page on the LEFT
    const leftIt = isRTL ? b : a;
    const rightIt = isRTL ? a : b;
    const dividerW = 6;
    const maxTotalW = 768; // Strictly 1 Vision tile width!
    const maxTotalH = 640; // Strictly 1 Vision tile height!
    const halfMaxW = Math.floor((maxTotalW - dividerW) / 2);

    const fitDims = (im) => {
      const nw = Math.max(1, im.naturalWidth || im.width || 600);
      const nh = Math.max(1, im.naturalHeight || im.height || 900);
      const scale = Math.min(1, halfMaxW / nw, maxTotalH / nh);
      return { dw: Math.max(1, Math.round(nw * scale)), dh: Math.max(1, Math.round(nh * scale)) };
    };
    const ld = fitDims(leftIt.im);
    const rd = fitDims(rightIt.im);
    const canvasW = ld.dw + dividerW + rd.dw;
    const canvasH = Math.max(ld.dh, rd.dh);

    const c = document.createElement("canvas");
    c.width = canvasW;
    c.height = canvasH;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#1E293B";
    ctx.fillRect(0, 0, canvasW, canvasH);

    const ly = Math.floor((canvasH - ld.dh) / 2);
    const ry = Math.floor((canvasH - rd.dh) / 2);
    const rx = ld.dw + dividerW;
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, ly, ld.dw, ld.dh);
    ctx.fillRect(rx, ry, rd.dw, rd.dh);
    ctx.drawImage(leftIt.im, 0, ly, ld.dw, ld.dh);
    ctx.drawImage(rightIt.im, rx, ry, rd.dw, rd.dh);

    return {
      dataUrl: c.toDataURL("image/jpeg", quality),
      canvasW,
      canvasH,
      halves: [
        { itemIdx: leftIt.idx, xStart: 0, xEnd: ld.dw, yStart: ly, yEnd: ly + ld.dh },
        { itemIdx: rightIt.idx, xStart: rx, xEnd: rx + rd.dw, yStart: ry, yEnd: ry + rd.dh }
      ]
    };
  }

  function splitBundleBubblesToSlices(bubbles, segments, totalH) {
    const out = new Map();
    for (const seg of segments) {
      if (!out.has(seg.itemIdx)) out.set(seg.itemIdx, []);
    }
    if (!Array.isArray(bubbles) || !segments.length || totalH <= 0) return out;

    const mapGlobalYToSlice = (gy, itemSegments, sliceScaledH) => {
      let bestSeg = itemSegments[0];
      let bestDist = Infinity;
      for (const s of itemSegments) {
        if (gy >= s.dstY && gy <= s.dstY + s.h) {
          return Math.max(0, Math.min(sliceScaledH, s.srcY + (gy - s.dstY)));
        }
        const d = Math.min(Math.abs(gy - s.dstY), Math.abs(gy - (s.dstY + s.h)));
        if (d < bestDist) {
          bestDist = d;
          bestSeg = s;
        }
      }
      if (gy < bestSeg.dstY) return Math.max(0, bestSeg.srcY);
      return Math.min(sliceScaledH, bestSeg.srcY + bestSeg.h);
    };

    const segsByItem = new Map();
    for (const s of segments) {
      if (!segsByItem.has(s.itemIdx)) segsByItem.set(s.itemIdx, []);
      segsByItem.get(s.itemIdx).push(s);
    }

    for (const bub of bubbles) {
      if (!bub || !Array.isArray(bub.box_2d) || bub.box_2d.length !== 4) continue;
      const [ymin, xmin, ymax, xmax] = bub.box_2d;
      const y1Px = (ymin / 1000) * totalH;
      const y2Px = (ymax / 1000) * totalH;
      const cyPx = (y1Px + y2Px) / 2;

      let chosen = segments[0];
      let bestDist = Infinity;
      for (const seg of segments) {
        if (cyPx >= seg.dstY && cyPx <= seg.dstY + seg.h) {
          chosen = seg;
          bestDist = 0;
          break;
        }
        const d = Math.min(Math.abs(cyPx - seg.dstY), Math.abs(cyPx - (seg.dstY + seg.h)));
        if (d < bestDist) {
          bestDist = d;
          chosen = seg;
        }
      }

      const itemSegs = segsByItem.get(chosen.itemIdx) || [chosen];
      const origY1 = mapGlobalYToSlice(y1Px, itemSegs, chosen.sliceScaledH);
      const origY2 = mapGlobalYToSlice(y2Px, itemSegs, chosen.sliceScaledH);

      let localYmin = Math.max(0, Math.min(1000, Math.round((origY1 / Math.max(1, chosen.sliceScaledH)) * 1000)));
      let localYmax = Math.max(0, Math.min(1000, Math.round((origY2 / Math.max(1, chosen.sliceScaledH)) * 1000)));
      if (localYmax < localYmin) [localYmin, localYmax] = [localYmax, localYmin];
      if (localYmax - localYmin < 8) {
        localYmax = Math.min(1000, localYmin + 8);
        if (localYmax - localYmin < 8) localYmin = Math.max(0, localYmax - 8);
      }

      const list = out.get(chosen.itemIdx);
      list.push({
        ...bub,
        order: list.length + 1,
        box_2d: [localYmin, xmin, localYmax, xmax]
      });
    }
    return out;
  }

  /**
   * Conservative detector for smooth no-text Manhwa transition/sky/gradient slices (0 tokens, 0 RPD).
   * Returns true ONLY when bright bubble pixels < 1.2% AND sharp horizontal contrast edges < 1.5%.
   */
  function isLikelyNoTextArtSlice(im) {
    try {
      const sw = 96;
      const natW = Math.max(1, im?.naturalWidth || im?.width || 800);
      const natH = Math.max(1, im?.naturalHeight || im?.height || 1000);
      const sh = Math.max(16, Math.min(128, Math.round((natH / natW) * sw)));
      const c = document.createElement("canvas");
      c.width = sw;
      c.height = sh;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(im, 0, 0, sw, sh);
      const data = ctx.getImageData(0, 0, sw, sh).data;
      const total = sw * sh;
      let brightCount = 0;
      let edgeCount = 0;
      for (let y = 0; y < sh; y++) {
        let prevL = 0;
        const rowOff = y * sw * 4;
        for (let x = 0; x < sw; x++) {
          const i = rowOff + x * 4;
          const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          if (l >= 215) brightCount++;
          if (x > 0 && Math.abs(l - prevL) >= 90) edgeCount++;
          prevL = l;
        }
      }
      return brightCount / total < 0.012 && edgeCount / total < 0.015;
    } catch {
      return false;
    }
  }

  /**
   * Detect the white vertical center gutter splitting a 2-column 4-koma (Yonkoma) page.
   * Returns pixel X on the original image (0 if page is a cover or not 2-column).
   */
  function find4KomaCenterGutter(im) {
    try {
      const natW = Math.max(1, im?.naturalWidth || im?.width || 0);
      const natH = Math.max(1, im?.naturalHeight || im?.height || 0);
      if (!natW || !natH) return 0;
      const sw = 160;
      const sh = Math.max(40, Math.min(240, Math.round((natH / natW) * sw)));
      const c = document.createElement("canvas");
      c.width = sw;
      c.height = sh;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(im, 0, 0, sw, sh);
      const data = ctx.getImageData(0, 0, sw, sh).data;

      const xStart = Math.floor(sw * 0.45);
      const xEnd = Math.ceil(sw * 0.55);
      const yStart = Math.floor(sh * 0.06);
      const yEnd = Math.ceil(sh * 0.94);
      const mid = sw / 2;

      let bestX = 0;
      let bestRatio = 0;
      for (let x = xStart; x <= xEnd; x++) {
        let white = 0;
        let total = 0;
        for (let y = yStart; y < yEnd; y++) {
          const i = (y * sw + x) * 4;
          const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          total++;
          if (l >= 225) white++;
        }
        const ratio = total ? white / total : 0;
        if (
          ratio > bestRatio + 0.01 ||
          (Math.abs(ratio - bestRatio) <= 0.01 && Math.abs(x - mid) < Math.abs(bestX - mid))
        ) {
          bestRatio = ratio;
          bestX = x;
        }
      }
      return bestRatio >= 0.42 ? Math.round((bestX / sw) * natW) : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Split a 2-column 4-koma page into Right Column (1->4) and Left Column (1->4),
   * translate each column separately at 2x horizontal clarity, and remap box_2d back to full-page 0..1000.
   * Returns null if no clear vertical center gutter is found (cover/non-2-column page).
   */
  async function translate4KomaTwoColumns({
    p,
    it,
    pageIndex,
    totalPages,
    prevContext,
    preferredModel,
    workerSlots
  }) {
    if (it.isColor) return null;
    const im = it.im;
    const natW = Math.max(1, im?.naturalWidth || im?.width || 0);
    const natH = Math.max(1, im?.naturalHeight || im?.height || 0);
    const splitX = find4KomaCenterGutter(im);
    if (!splitX) return null;

    const cropColumn = (sx, sw) => {
      const colMaxW = state.runFastMode === true ? 480 : 540;
      const colMaxH = state.runFastMode === true ? 960 : 1080;
      const colQ = state.runFastMode === true ? 0.68 : 0.80;
      const scale = Math.min(1, colMaxW / Math.max(1, sw), colMaxH / Math.max(1, natH));
      const dw = Math.max(1, Math.round(sw * scale));
      const dh = Math.max(1, Math.round(natH * scale));
      const c = document.createElement("canvas");
      c.width = dw;
      c.height = dh;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, dw, dh);
      ctx.drawImage(im, sx, 0, sw, natH, 0, 0, dw, dh);
      return {
        dataUrl: c.toDataURL("image/jpeg", colQ),
        isBlank: isBlankImage(c)
      };
    };

    const cols = [
      { key: "R", sx: splitX, sw: Math.max(1, natW - splitX) },
      { key: "L", sx: 0, sw: Math.max(1, splitX) }
    ];

    const merged = [];
    let runningCtx = prevContext || "";
    let latestQuota = state.quota;
    let lastUsedModel = preferredModel || "";
    let fastModeUsed = false;
    let translatedChaptersCount = 0;
    let incompleteColumn = false;
    let failedCols = 0;
    let lastColErr = null;

    const pickAltModel = (curModel, step = 1) => {
      if (!Array.isArray(workerSlots) || workerSlots.length <= 1) return curModel;
      const idx = workerSlots.indexOf(curModel);
      return workerSlots[(Math.max(0, idx) + step) % workerSlots.length];
    };

    for (let ci = 0; ci < cols.length; ci++) {
      if (state.cancelRequested) break;
      const col = cols[ci];
      const colCrop = cropColumn(col.sx, col.sw);
      if (colCrop.isBlank) continue;

      const baseColModel = ci === 0 ? preferredModel : pickAltModel(preferredModel, 1);
      let colBubbles = [];
      let colSucceeded = false;

      for (let colAttempt = 0; colAttempt < 2; colAttempt++) {
        if (state.cancelRequested) break;
        const colModel = colAttempt === 0 ? baseColModel : pickAltModel(baseColModel, 1);
        try {
          const r = await sendBg({
            type: "TRANSLATE_PAGE",
            imageUrl: "",
            inlineDataUrl: colCrop.dataUrl,
            pageTitle: document.title,
            pageUrl: window.location.href,
            pageIndex,
            totalPages,
            prevContext: runningCtx,
            bypassCache: true,
            preferredModel: colModel,
            singleColumn4Koma: true,
            skipProgressIncrement: ci === 0,
            forceFastMode: state.runFastMode
          });

          if (r.limitReached) {
            return { limitReached: true, quota: r.quota };
          }

          latestQuota = r.quota;
          lastUsedModel = r.usedModel || colModel || lastUsedModel;
          if (r.fastModeUsed) fastModeUsed = true;
          if (typeof r.translatedChaptersCount === "number") {
            translatedChaptersCount = Math.max(translatedChaptersCount, r.translatedChaptersCount);
          }
          if (r.context_summary) runningCtx = r.context_summary;
          colBubbles = Array.isArray(r.bubbles) ? r.bubbles : [];
          colSucceeded = true;

          if (colBubbles.length > 0) break;
          // Non-blank column returned 0 bubbles -> retry once on the next model
          if (colAttempt === 0) {
            await new Promise((res) => setTimeout(res, 1200));
            continue;
          }
        } catch (err) {
          lastColErr = err;
          const errMsg = err?.message || String(err);
          const isTransient =
            /503|quá tải|phản hồi quá chậm|chạm giới hạn phút|429/i.test(errMsg) &&
            !/NGÀY|API Key không hợp lệ/i.test(errMsg);
          if (colAttempt === 0 && isTransient && !state.cancelRequested) {
            await new Promise((res) => setTimeout(res, 4000));
            continue;
          }
          if (colAttempt === 1 || !isTransient) {
            incompleteColumn = true;
            failedCols++;
            logPageError(pageIndex, `Cột ${col.key} (4-koma): ${errMsg}`, colModel);
            break;
          }
        }
      }

      if (!colSucceeded || colBubbles.length === 0) {
        incompleteColumn = true;
      }

      for (const b of colBubbles) {
        if (!Array.isArray(b.box_2d) || b.box_2d.length !== 4) continue;
        const [ymin, xmin, ymax, xmax] = b.box_2d;
        const fullXmin = Math.max(0, Math.min(1000, Math.round(((col.sx + (xmin / 1000) * col.sw) / natW) * 1000)));
        const fullXmax = Math.max(0, Math.min(1000, Math.round(((col.sx + (xmax / 1000) * col.sw) / natW) * 1000)));
        if (fullXmax - fullXmin < 8) continue;
        merged.push({
          ...b,
          id: `${col.key}_${b.id}`,
          order: merged.length + 1,
          box_2d: [ymin, fullXmin, ymax, fullXmax]
        });
      }
    }

    if (failedCols >= 2 && merged.length === 0 && lastColErr) {
      throw lastColErr;
    }

    // Only persist full-page cache when BOTH non-blank columns produced bubbles (never lock half-translated pages!)
    if (!incompleteColumn && merged.length > 0) {
      if (p.url && !p.url.startsWith("blob:")) {
        sendBg({
          type: "SAVE_MANUAL_EDIT",
          isAutoCache: true,
          imageUrl: p.url,
          pageUrl: window.location.href,
          imageHash: it.imageHash || "",
          imageAspect: it.imageAspect || 0,
          bubbles: merged,
          context_summary: runningCtx
        }).catch(() => {});
      } else if (it.imageHash) {
        sendBg({
          type: "SAVE_PAGE_HASH",
          imageHash: it.imageHash,
          imageAspect: it.imageAspect || 0,
          pageUrl: window.location.href,
          bubbles: merged,
          context_summary: runningCtx
        }).catch(() => {});
      }
    }

    return {
      fromCache: false,
      bubbles: merged,
      context_summary: runningCtx,
      imageDataUrl: it.dataUrl,
      imageHash: it.imageHash || "",
      imageAspect: it.imageAspect || 0,
      quota: latestQuota,
      usedModel: lastUsedModel,
      fastModeUsed,
      translatedChaptersCount
    };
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
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, sw, sh);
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

  /**
   * Detect whether a colored manga page likely contains white speech bubbles with dark dialogue text
   * (e.g. opening color story pages), so skipColorCreditInManga never skips main dialogue pages.
   */
  function hasLikelySpeechBubbles(im, { relaxed = false } = {}) {
    try {
      const natW = Math.max(1, im?.naturalWidth || im?.width || 0);
      const natH = Math.max(1, im?.naturalHeight || im?.height || 0);
      if (natW < 100 || natH < 100) return false;
      const sw = 160;
      const sh = Math.max(40, Math.min(240, Math.round((natH / natW) * sw)));
      const c = document.createElement("canvas");
      c.width = sw;
      c.height = sh;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, sw, sh);
      ctx.drawImage(im, 0, 0, sw, sh);
      const data = ctx.getImageData(0, 0, sw, sh).data;

      const x0 = Math.floor(sw * 0.05);
      const x1 = Math.ceil(sw * 0.95);
      const y0 = Math.floor(sh * 0.05);
      const y1 = Math.ceil(sh * 0.95);
      const gridCols = 8;
      const gridRows = 10;
      const cellW = Math.max(4, Math.floor((x1 - x0) / gridCols));
      const cellH = Math.max(4, Math.floor((y1 - y0) / gridRows));

      let bubbleTextCells = 0;
      for (let gr = 0; gr < gridRows; gr++) {
        const cy0 = y0 + gr * cellH;
        const cy1 = Math.min(y1, cy0 + cellH);
        for (let gc = 0; gc < gridCols; gc++) {
          const cx0 = x0 + gc * cellW;
          const cx1 = Math.min(x1, cx0 + cellW);
          let total = 0;
          let whiteNeutral = 0;
          let darkInk = 0;
          let whiteDarkEdges = 0;
          for (let y = cy0; y < cy1; y++) {
            let prevWhite = false;
            let prevDark = false;
            for (let x = cx0; x < cx1; x++) {
              const i = (y * sw + x) * 4;
              const r = data[i];
              const g = data[i + 1];
              const b = data[i + 2];
              const l = 0.299 * r + 0.587 * g + 0.114 * b;
              const spread = Math.max(r, g, b) - Math.min(r, g, b);
              const isWhite = l >= 225 && spread <= 24;
              const isDark = l <= 115;
              total++;
              if (isWhite) whiteNeutral++;
              if (isDark) darkInk++;
              if (x > cx0 && ((isWhite && prevDark) || (isDark && prevWhite))) {
                whiteDarkEdges++;
              }
              prevWhite = isWhite;
              prevDark = isDark;
            }
          }
          if (total <= 0) continue;
          const whiteRatio = whiteNeutral / total;
          const darkRatio = darkInk / total;
          const minWhite = relaxed ? 0.22 : 0.28;
          const minDark = relaxed ? 0.03 : 0.04;
          const minEdges = relaxed ? 3 : 4;
          if (whiteRatio >= minWhite && darkRatio >= minDark && darkRatio <= 0.45 && whiteDarkEdges >= minEdges) {
            bubbleTextCells++;
            if (bubbleTextCells >= (relaxed ? 1 : 2)) return true;
          }
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Compute a fast 64-bit perceptual difference hash (dHash) on a 9x8 grayscale thumbnail
   * plus a rounded aspect ratio bucket (w/h * 100) to prevent cross-ratio collisions.
   */
  function computeImageDHash(im) {
    const natW = im?.naturalWidth || im?.width || 1;
    const natH = im?.naturalHeight || im?.height || 1;
    const aspect = Math.round((natW / Math.max(1, natH)) * 100);
    try {
      const c = document.createElement("canvas");
      c.width = 9;
      c.height = 8;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(im, 0, 0, 9, 8);
      const data = ctx.getImageData(0, 0, 9, 8).data;
      const luma = new Float32Array(72);
      let minL = 255;
      let maxL = 0;
      for (let i = 0; i < 72; i++) {
        const idx = i * 4;
        const l = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        luma[i] = l;
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
      }
      if (maxL - minL < 18) return { hash: "", aspect };

      let hi = 0;
      let lo = 0;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const bit = luma[y * 9 + x] > luma[y * 9 + x + 1] ? 1 : 0;
          if (y < 4) {
            hi = ((hi << 1) | bit) >>> 0;
          } else {
            lo = ((lo << 1) | bit) >>> 0;
          }
        }
      }
      const hash = hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
      if (hash === "0000000000000000" || hash === "ffffffffffffffff") {
        return { hash: "", aspect };
      }
      return { hash, aspect };
    } catch {
      return { hash: "", aspect };
    }
  }

  function logPageError(pageIndex, reason, model = "", extra = {}) {
    sendBg({
      type: "ADD_ERROR_LOG",
      pageTitle: document.title,
      pageUrl: window.location.href,
      pageIndex,
      reason,
      model,
      attemptDurationMs: extra?.attemptDurationMs || 0,
      triedModels: Array.isArray(extra?.triedModels) ? extra.triedModels : [],
      finishReason: String(extra?.finishReason || ""),
      blockReason: String(extra?.blockReason || ""),
      rawPreview: String(extra?.rawPreview || "").slice(0, 200),
      partsCount: Number(extra?.partsCount || 0),
      thoughtParts: Number(extra?.thoughtParts || 0),
      parseFailed: Boolean(extra?.parseFailed),
      parsedCount: typeof extra?.parsedCount === "number" ? extra.parsedCount : null,
      filteredCount: typeof extra?.filteredCount === "number" ? extra.filteredCount : null,
      failureNotes: Array.isArray(extra?.failureNotes) ? extra.failureNotes : []
    }).catch(() => {});
  }

  function isSafetyBlockResponse(respOrErr) {
    if (!respOrErr) return false;
    if (respOrErr.isSafetyBlocked || respOrErr.blockReason) return true;
    return /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION|IMAGE_SAFETY/i.test(String(respOrErr.finishReason || ""));
  }

  function describeEmptyAiReason(resp, didRetry = false) {
    const suffix = didRetry ? " sau khi thử lại" : "";
    const finishReason = String(resp?.finishReason || "");
    const blockReason = String(resp?.blockReason || "");
    const partsCount = Number(resp?.partsCount || 0);
    const thoughtParts = Number(resp?.thoughtParts || 0);
    const parseFailed = Boolean(resp?.parseFailed);
    const parsedCount = typeof resp?.parsedCount === "number" ? resp.parsedCount : null;
    const filteredCount = typeof resp?.filteredCount === "number" ? resp.filteredCount : null;

    if (blockReason || isSafetyBlockResponse(resp)) {
      return `AI bị chặn bởi bộ lọc an toàn (${blockReason || finishReason || "SAFETY"})`;
    }
    if (finishReason === "MAX_TOKENS") {
      return `AI bị cắt cụt đầu ra (MAX_TOKENS)${suffix}`;
    }
    if (partsCount > 0 && thoughtParts >= partsCount) {
      return `AI chỉ trả về thought (${thoughtParts}/${partsCount} part), không có nội dung JSON${suffix}`;
    }
    if (parseFailed) {
      return `AI trả về JSON lỗi hoặc sai cấu trúc${suffix} (finishReason=${finishReason || "unknown"})`;
    }
    if (parsedCount !== null && parsedCount > 0 && filteredCount !== null && filteredCount >= parsedCount) {
      return `Hậu xử lý đã lọc sạch ${filteredCount}/${parsedCount} vùng chữ từ AI${suffix}`;
    }
    if (parsedCount === 0) {
      return `Model trả mảng rỗng 0 vùng chữ${suffix} (finishReason=${finishReason || "STOP"})`;
    }
    return `AI trả 0 vùng chữ${suffix} (finishReason=${finishReason || "unknown"})`;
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
   * Compress & resize single pages strictly inside 1 Google Vision 768x768 tile (258 tok instead of 516!)
   * while keeping double spreads at 840x768 (2 tiles) and full-resolution display untouched.
   * Fills white background first so transparent PNGs never turn pitch black on JPEG export,
   * and verifies the encoded canvas is not unexpectedly blank/solid.
   */
  function compressForAI(im, maxWidth = 540, quality = 0.80, maxHeight = 768) {
    const srcW = im?.naturalWidth || im?.width || 0;
    const srcH = im?.naturalHeight || im?.height || 0;
    if (srcW < 4 || srcH < 4) {
      console.warn("[CTH][CANVAS_BLANK] Source image has invalid dimensions:", { srcW, srcH });
      return "";
    }
    const isDoubleSpread = srcW > srcH * 1.15;
    const capW = isDoubleSpread ? Math.max(maxWidth, 840) : maxWidth;
    const capH = isDoubleSpread ? 768 : maxHeight;
    const scale = Math.min(1, capW / Math.max(1, srcW), capH / Math.max(1, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));
    const c = document.createElement("canvas");
    c.width = dstW;
    c.height = dstH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, dstW, dstH);
    ctx.drawImage(im, 0, 0, dstW, dstH);
    try {
      const sample = ctx.getImageData(0, 0, dstW, dstH).data;
      let minL = 255;
      let maxL = 0;
      const step = Math.max(4, Math.floor((dstW * dstH) / 500)) * 4;
      for (let i = 0; i < sample.length; i += step) {
        const l = 0.299 * sample[i] + 0.587 * sample[i + 1] + 0.114 * sample[i + 2];
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
        if (maxL - minL >= 12) break;
      }
      if (maxL - minL < 12) {
        console.warn("[CTH][CANVAS_BLANK] Compressed canvas appears solid/blank:", { dstW, dstH, minL: Math.round(minL), maxL: Math.round(maxL) });
        return "";
      }
    } catch {
      // non-fatal if canvas cannot read pixels
    }
    const encoded = c.toDataURL("image/jpeg", quality);
    if (!encoded || encoded.length < 120) {
      console.warn("[CTH][CANVAS_BLANK] Compressed JPEG data URL unexpectedly tiny:", encoded?.length || 0);
      return "";
    }
    return encoded;
  }

  /**
   * Prepare a high-clarity Set-of-Mark (SoM) AI image for Manga/Comic pages:
   * - Resizes cleanly up to 768x1080 (quality 0.85) so lettering & badges stay crisp.
   * - Pre-detects closed white speech bubbles (or uses custom missed-bubble slots for targeted patching)
   *   and draws small high-contrast red numbered badges [1], [2]... at each bubble's outer top rim
   *   (never covering inner dialogue text, and never mutating the user's displayed source image!).
   */
  function buildSetOfMarkImageForAI(im, readingOrder = "RTL", opts = {}) {
    const srcW = im?.naturalWidth || im?.width || 0;
    const srcH = im?.naturalHeight || im?.height || 0;
    if (srcW < 4 || srcH < 4) return { dataUrl: "", slots: [] };
    const maxWidth = Number(opts.maxWidth || 768);
    const maxHeight = Number(opts.maxHeight || 1080);
    const quality = Number(opts.quality || 0.85);
    const drawHighlightBox = Boolean(opts.drawHighlightBox);
    const isDoubleSpread = srcW > srcH * 1.15;
    const capW = isDoubleSpread ? Math.max(maxWidth, 1024) : maxWidth;
    const capH = isDoubleSpread ? Math.max(maxHeight, 840) : maxHeight;
    const scale = Math.min(1, capW / Math.max(1, srcW), capH / Math.max(1, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));

    let slots = [];
    if (Array.isArray(opts.customSlots)) {
      slots = opts.customSlots.map((s, idx) => ({
        id: idx + 1,
        box_2d: [...s.box_2d],
        box: s.box ? { ...s.box } : null,
        badgePos: s.badgePos ? { ...s.badgePos } : null
      }));
    } else if (window.CTHRenderer?.detectPageSpeechBubbles) {
      try {
        const det = window.CTHRenderer.detectPageSpeechBubbles(im, readingOrder);
        slots = Array.isArray(det?.slots) ? det.slots : [];
      } catch {
        slots = [];
      }
    }

    const c = document.createElement("canvas");
    c.width = dstW;
    c.height = dstH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, dstW, dstH);
    ctx.drawImage(im, 0, 0, dstW, dstH);

    if (slots.length > 0) {
      ctx.save();
      for (const slot of slots) {
        const [y1, x1, y2, x2] = slot.box_2d;
        const bx = (x1 / 1000) * dstW;
        const by = (y1 / 1000) * dstH;
        const bw = ((x2 - x1) / 1000) * dstW;
        const bh = ((y2 - y1) / 1000) * dstH;
        if (drawHighlightBox) {
          ctx.strokeStyle = "#E11D48";
          ctx.lineWidth = 2.5;
          ctx.strokeRect(Math.max(1, bx), Math.max(1, by), Math.max(8, bw), Math.max(8, bh));
        }
        const badgeX = slot.badgePos
          ? Math.max(11, Math.min(dstW - 11, slot.badgePos.x * scale))
          : Math.max(11, Math.min(dstW - 11, bx + bw * 0.16));
        const badgeY = slot.badgePos
          ? Math.max(11, Math.min(dstH - 11, slot.badgePos.y * scale))
          : Math.max(11, Math.min(dstH - 11, by + 2));
        const label = String(slot.id);
        const radius = label.length >= 2 ? 10 : 8.5;
        ctx.beginPath();
        ctx.arc(badgeX, badgeY, radius, 0, Math.PI * 2);
        ctx.fillStyle = "#E11D48";
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = "#FFFFFF";
        ctx.stroke();
        ctx.font = "bold 11px Arial, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#FFFFFF";
        ctx.fillText(label, badgeX, badgeY + 0.5);
      }
      ctx.restore();
    }

    const encoded = c.toDataURL("image/jpeg", quality);
    if (!encoded || encoded.length < 120) {
      return { dataUrl: compressForAI(im, maxWidth, quality, maxHeight), slots: [] };
    }
    return {
      dataUrl: encoded,
      slots: slots.map((s) => ({ id: s.id, box_2d: s.box_2d }))
    };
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
  async function translateTallLongStripImage({
    p,
    rec,
    pageIndex,
    totalPages,
    prevContext,
    bypassCache,
    preferredModel = "",
    preloadedDataUrl = "",
    workerModels = [],
    imageHash = "",
    imageAspect = 0
  }) {
    // Check URL cache first via background (skip blob: URLs which change per session)
    if (!bypassCache && p.url && !p.url.startsWith("blob:")) {
      const cacheCheck = await sendBg({ type: "GET_CACHED_PAGES", imageUrls: [p.url] });
      const cached = cacheCheck?.hits?.[p.url];
      if (cached && Array.isArray(cached.bubbles)) {
        const dataUrl = preloadedDataUrl || (await getPageDataUrl(p.img, p.url));
        return {
          fromCache: true,
          cacheSource: "url",
          bubbles: cached.bubbles,
          context_summary: cached.context_summary || prevContext,
          imageDataUrl: dataUrl,
          imageHash,
          imageAspect,
          quota: state.quota
        };
      }
    }

    const dataUrl = preloadedDataUrl || (await getPageDataUrl(p.img, p.url));
    const im = await loadImageFromDataUrl(dataUrl);
    const w = im.naturalWidth || im.width;
    const h = im.naturalHeight || im.height;
    let hash = imageHash;
    let aspect = imageAspect;
    if (!hash) {
      const dh = computeImageDHash(im);
      hash = dh.hash;
      aspect = dh.aspect;
    }

    // Check visual dHash cache before calling AI API (handles blob: / changed CDN URLs!)
    if (!bypassCache && hash) {
      const hCheck = await sendBg({
        type: "GET_CACHED_BY_HASH",
        queries: [{ key: "q", hash, aspect }],
        maxDistance: 3
      }).catch(() => null);
      const hHit = hCheck?.hits?.q;
      if (hHit && Array.isArray(hHit.bubbles)) {
        return {
          fromCache: true,
          cacheSource: "dhash",
          bubbles: hHit.bubbles,
          context_summary: hHit.context_summary || prevContext,
          imageDataUrl: dataUrl,
          imageHash: hash,
          imageAspect: aspect,
          quota: state.quota
        };
      }
    }

    // Skip colored promo/credit pages when reading B&W manga chapters (NEVER skip color pages containing speech bubbles!)
    if (
      state.settings.skipColorCreditInManga !== false &&
      state.chapterIsGrayscale &&
      isColorPage(im) &&
      !hasLikelySpeechBubbles(im, { relaxed: pageIndex <= 3 })
    ) {
      return {
        fromCache: true,
        skippedColor: true,
        bubbles: [],
        context_summary: prevContext,
        imageDataUrl: dataUrl,
        imageHash: hash,
        imageAspect: aspect,
        quota: state.quota
      };
    }

    if (h <= 2800 || h / Math.max(1, w) <= 3.0) {
      const aiDataUrl =
        compressForAI(im, 584, state.runFastMode === true ? 0.68 : 0.80, 1536) || dataUrl;
      const resp = await sendBg({
        type: "TRANSLATE_PAGE",
        imageUrl: p.url.startsWith("blob:") ? "" : p.url,
        inlineDataUrl: aiDataUrl,
        imageHash: hash,
        imageAspect: aspect,
        pageTitle: document.title,
        pageUrl: window.location.href,
        pageIndex,
        totalPages,
        prevContext,
        bypassCache,
        preferredModel,
        forceFastMode: state.runFastMode
      });
      return { ...resp, imageDataUrl: dataUrl, imageHash: hash, imageAspect: aspect };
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
      tmpCtx.fillStyle = "#FFFFFF";
      tmpCtx.fillRect(0, 0, tmpCanvas.width, tmpCanvas.height);
      tmpCtx.drawImage(im, 0, sy, w, sh, 0, 0, tmpCanvas.width, tmpCanvas.height);

      if (isBlankSlice(tmpCtx, tmpCanvas.width, tmpCanvas.height)) {
        continue;
      }
      sliceQueue.push({
        s,
        sy,
        sh,
        dataUrl: tmpCanvas.toDataURL("image/jpeg", state.runFastMode === true ? 0.68 : 0.78)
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
        ? workerModels.slice(0, 4)
        : [preferredModel || state.settings.geminiModel || "gemma-4-26b-a4b-it"];
    // Order fastest high-quota (flash-lite) models first, then Gemma 4 models (up to 4 parallel workers)
    const sliceSlots = [
      ...slicePoolRaw.filter((m) => m.includes("flash-lite")),
      ...slicePoolRaw.filter((m) => !m.includes("flash-lite"))
    ].slice(0, 4);
    const sliceConcurrency = Math.min(4, Math.max(1, sliceSlots.length), totalActive);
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
              preferredModel: modelForSlice,
              forceFastMode: state.runFastMode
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

    // Save merged full-strip result to URL + dHash cache
    if (p.url && !p.url.startsWith("blob:")) {
      await sendBg({
        type: "SAVE_MANUAL_EDIT",
        isAutoCache: true,
        imageUrl: p.url,
        pageUrl: window.location.href,
        imageHash: hash,
        imageAspect: aspect,
        bubbles: mergedBubbles,
        context_summary: runningCtx
      }).catch(() => {});
    } else if (hash) {
      await sendBg({
        type: "SAVE_PAGE_HASH",
        imageHash: hash,
        imageAspect: aspect,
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
      imageHash: hash,
      imageAspect: aspect,
      quota: latestQuota
    };
  }

  function createPipelineState(totalPages, workerCount = 3) {
    const t0 = Date.now();
    return {
      active: true,
      startedAt: t0,
      totalPages,
      steps: [
        { id: "list", label: "Lấy danh sách trang", status: "done", detail: `Đã có ${totalPages} trang`, pct: 100, sec: 1 },
        { id: "fetch", label: "Tải & nén ảnh song song", status: "running", detail: `0/${totalPages} trang`, pct: 0, sec: 0, startAt: t0 },
        { id: "filter", label: "Đọc & lọc cache / trang màu", status: "pending", detail: "Đang chờ...", pct: 0, sec: 0, startAt: 0 },
        { id: "translate", label: `Dịch nội dung (${workerCount} luồng free)`, status: "pending", detail: "0 vùng chữ", pct: 0, sec: 0, startAt: 0 },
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
    let blankSkippedCount = 0;
    let failedOrEmptyCount = 0;
    let cachedCount = 0;
    let hashCachedCount = 0;
    let fastModeUsedAny = false;
    let seriesChapCount = 0;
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
    // Use top-3 healthy primary models + gemini-3.1-flash-lite (500 RPD, 250K TPM) when enabled & healthy (max 4 workers!)
    // Never pull 20-RPD fallback models (Helium/Hydrogen/3.x Flash) into parallel workers.
    const healthyPool = healthyOrdered.length ? healthyOrdered : orderedEnabled;
    const workerModels = healthyPool.slice(0, 3);
    if (healthyPool.includes("gemini-3.1-flash-lite") && !workerModels.includes("gemini-3.1-flash-lite")) {
      workerModels.push("gemini-3.1-flash-lite");
    }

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
            const hasDialogueBubble = isColor ? hasLikelySpeechBubbles(im, { relaxed: idx < 3 }) : false;
            const isManhuaInput = state.settings.comicType === "manhua";
            // For Manhwa: never aggressively drop slices via isLikelyNoTextArtSlice (keep 100% of pages with any art/text!)
            const isBlank = isBlankImage(im) || (isManhuaInput && isLikelyNoTextArtSlice(im));
            const { hash: imageHash, aspect: imageAspect } = computeImageDHash(im);
            const aiDataUrl =
              isBlank || (mode === "long_strip" && im.naturalHeight > 2800 && im.naturalHeight / Math.max(1, im.naturalWidth) > 3.0)
                ? ""
                : state.settings.comicType === "4koma"
                  ? compressForAI(im, 768, 0.85, 1100)
                  : compressForAI(im, 768, 0.85, 1080);
            loadedItems[idx] = { p, idx, dataUrl, im, isColor, hasDialogueBubble, isBlank, aiDataUrl, imageHash, imageAspect };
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
      // STRICTLY restrict B&W credit-skipping to Manga — full-color Manhwa/Manhua/Comic can start with white intro panels!
      const isMangaComic = (state.settings.comicType || "manga") === "manga" || state.settings.comicType === "4koma";
      if (isMangaComic && state.settings.skipColorCreditInManga !== false && validLoaded.length >= 3) {
        const sampleCount = Math.min(8, validLoaded.length);
        let bwCount = 0;
        for (let s = 0; s < sampleCount; s++) {
          const sampleIdx = Math.min(
            validLoaded.length - 1,
            Math.floor((s * validLoaded.length) / sampleCount)
          );
          if (!validLoaded[sampleIdx].isColor) bwCount++;
        }
        state.chapterIsGrayscale = bwCount / sampleCount >= 0.75;
      } else {
        state.chapterIsGrayscale = false;
      }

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

      // Check visual dHash cache for any non-color item that missed chapterCache & URL cache
      const hashQueries = [];
      if (!bypassCache) {
        for (const it of validLoaded) {
          if (it.isBlank) continue;
          if (state.chapterIsGrayscale && it.isColor && !it.hasDialogueBubble) continue;
          const hasChap = savedPagesByIndex[String(it.idx)] && Array.isArray(savedPagesByIndex[String(it.idx)].bubbles);
          const hasUrl = cacheHits[it.p.url] && Array.isArray(cacheHits[it.p.url].bubbles);
          if (!hasChap && !hasUrl && it.imageHash) {
            hashQueries.push({ key: String(it.idx), hash: it.imageHash, aspect: it.imageAspect });
          }
        }
      }
      const hashCacheResp =
        !bypassCache && hashQueries.length
          ? await sendBg({ type: "GET_CACHED_BY_HASH", queries: hashQueries, maxDistance: 3 }).catch(() => ({ hits: {} }))
          : { hits: {} };
      const hashHits = hashCacheResp?.hits || {};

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

      const pagesToBake = [];
      const bakeRecordsBatch = async (recordsList, onProgress = null) => {
        const work = recordsList.filter((entry) => entry?.rec?.sourceDataUrl && entry.rec.bubbles.length > 0);
        if (!work.length) return;
        let done = 0;
        const queue = [...work];
        const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
          while (queue.length > 0) {
            const entry = queue.shift();
            try {
              const baked = await window.CTHRenderer.bakeTranslatedImage({
                sourceDataUrl: entry.rec.sourceDataUrl,
                cleanedSourceDataUrl: entry.rec.cleanedSourceDataUrl || "",
                bubbles: cloneBubbles(entry.rec.bubbles),
                settings: state.settings,
                pageIndex: entry.pageIndex,
                usedModel: entry.usedModel || ""
              });
              // Cloud Vision blind MissedPatch disabled (white-BFS cannot reliably distinguish manga faces/shirts from speech bubbles;
              // use Local AI mode for exact neural text-block detection!).
              if (baked?.coordDebug?.length) {
                const dbgEntry = {
                  pageIndex: entry.pageIndex,
                  pageIdx: entry.pageIndex,
                  usedModel: entry.usedModel || "",
                  model: entry.usedModel || "",
                  fromCache: Boolean(entry.fromCache),
                  cacheSource: entry.cacheSource || "",
                  imgW: Number(baked.imgW || 0),
                  imgH: Number(baked.imgH || 0),
                  bubbles: baked.coordDebug
                };
                try {
                  if (!Array.isArray(window.__CTH_LAST_COORDS_DEBUG__)) window.__CTH_LAST_COORDS_DEBUG__ = [];
                  window.__CTH_LAST_COORDS_DEBUG__.push(dbgEntry);
                  while (window.__CTH_LAST_COORDS_DEBUG__.length > 15) window.__CTH_LAST_COORDS_DEBUG__.shift();
                } catch {}
                sendBg({ type: "REPORT_COORD_DEBUG", entry: dbgEntry }).catch(() => {});
              }
              if (baked?.overflowBubbles?.length) {
                console.info("[CTH][OverflowBubbles]", {
                  pageIndex: entry.pageIndex,
                  fromCache: Boolean(entry.fromCache),
                  cacheSource: entry.cacheSource || "",
                  usedModel: entry.usedModel || "",
                  count: baked.overflowBubbles.length,
                  bubbles: baked.overflowBubbles
                });
              }
              revokeBakedUrl(entry.rec);
              entry.rec.bakedUrl = baked.bakedUrl;
            } catch (bakeErr) {
              console.warn("[CTH] Lỗi ghép ảnh trang", entry.pageIndex, bakeErr);
            }
            done++;
            if (typeof onProgress === "function") onProgress(done, work.length);
          }
        });
        await Promise.all(workers);
        // Apply ALL baked images in one clean sweep so layout never jumps mid-chapter
        for (const entry of work) {
          applyBakedImage(entry.rec);
          setPageBadge(entry.rec, "");
        }
      };

      const hasOversizedVerticalStripAll = validLoaded.some(
        (it) => it?.im && it.im.naturalHeight > 3200 && it.im.naturalHeight / Math.max(1, it.im.naturalWidth) > 3.2
      );
      const preLocalAiHealth =
        state.settings.useLocalAi !== false && !hasOversizedVerticalStripAll
          ? await sendBg({ type: "CHECK_LOCAL_AI_HEALTH" }).catch(() => ({ online: false }))
          : { online: false };
      const useHybridLocalColorScan = Boolean(preLocalAiHealth?.online);

      const toTranslate = [];
      for (const it of validLoaded) {
        if (it.isBlank) {
          blankSkippedCount++;
          continue;
        }
        // In Hybrid Local AI mode, let Local AI scan color pages at 0 Cloud cost (translate if text found, skip if empty!)
        if (!useHybridLocalColorScan && state.chapterIsGrayscale && it.isColor && !it.hasDialogueBubble) {
          skippedCount++;
          continue;
        }
        const savedChapPageRaw = !bypassCache ? savedPagesByIndex[String(it.idx)] : null;
        // Verify saved chapter-index cache actually belongs to THIS page URL (prevents off-by-one page swaps!)
        const savedChapPage =
          savedChapPageRaw &&
          (!savedChapPageRaw.imageUrl ||
            !it.p.url ||
            it.p.url.startsWith("blob:") ||
            savedChapPageRaw.imageUrl.startsWith("blob:") ||
            savedChapPageRaw.imageUrl === it.p.url)
            ? savedChapPageRaw
            : null;
        const savedUrlPage = !bypassCache && cacheHits[it.p.url] ? cacheHits[it.p.url] : null;
        const savedHashPage = !bypassCache && hashHits[String(it.idx)] ? hashHits[String(it.idx)] : null;
        let cachedSource = "";
        let cachedData = null;
        if (savedChapPage && Array.isArray(savedChapPage.bubbles) && savedChapPage.bubbles.length > 0) {
          cachedData = savedChapPage;
          cachedSource = "chapter";
        } else if (savedUrlPage && Array.isArray(savedUrlPage.bubbles) && savedUrlPage.bubbles.length > 0) {
          cachedData = savedUrlPage;
          cachedSource = "url";
        } else if (savedHashPage && Array.isArray(savedHashPage.bubbles) && savedHashPage.bubbles.length > 0) {
          cachedData = savedHashPage;
          cachedSource = "dhash";
        }

        if (cachedData) {
          cachedCount++;
          if (cachedSource === "dhash") hashCachedCount++;
          completedPageIndices.add(it.idx);
          const rec = ensureCanvasForPage(it.p.img, it.p.url);
          if (it.p.slotEl && !rec.slotEl) rec.slotEl = it.p.slotEl;
          rec.bubbles = cloneBubbles(cachedData.bubbles);
          rec.context_summary = cachedData.context_summary || "";
          rec.imageHash = it.imageHash || "";
          rec.imageAspect = it.imageAspect || 0;
          if (rec.context_summary) {
            prevContext = rec.context_summary;
            contextByPageIdx.set(it.idx, rec.context_summary);
          }
          rec.sourceDataUrl = it.dataUrl;
          totalBubbles += rec.bubbles.length;
          if (rec.bubbles.length > 0) {
            pagesToBake.push({ rec, pageIndex: it.idx + 1, fromCache: true, cacheSource: cachedSource });
          }
          renderedCount++;
          continue;
        }
        toTranslate.push(it);
      }

      const hashTag = hashCachedCount ? ` (${hashCachedCount} vân tay ảnh)` : "";
      if (toTranslate.length === 0 && cachedCount > 0) {
        stepFilter.status = "done";
        stepFilter.pct = 100;
        stepFilter.detail = `Tái sử dụng ${cachedCount} trang${hashTag} = 0 token`;
        stepTrans.status = "done";
        stepTrans.pct = 100;
        stepTrans.detail = `Dùng lại ${totalBubbles} vùng chữ (0 token)`;
        stepRender.status = "running";
        stepRender.startAt = Date.now();
        emitPipeline(pipe, true);
        await bakeRecordsBatch(pagesToBake, (done, total) => {
          stepRender.detail = `Ghép ảnh ${done}/${total} trang`;
          stepRender.pct = Math.round((done / Math.max(1, total)) * 100);
          emitPipeline(pipe);
        });
        stepRender.status = "done";
        stepRender.pct = 100;
        stepRender.sec = Math.max(1, Math.round((Date.now() - stepRender.startAt) / 1000));
        stepRender.detail = `Xong ${renderedCount}/${pages.length} trang`;
        stepDone.status = "done";
        stepDone.pct = 100;
        stepDone.sec = Math.max(1, Math.round((Date.now() - pipe.startedAt) / 1000));
        stepDone.detail = `Đã nạp từ cache${hashTag} (không dịch lại)`;
        pipe.active = false;
        emitPipeline(pipe, true);

        setStatus(
          `✓ Đã tái sử dụng đủ ${cachedCount} trang${hashTag} — 0 token, 0 RPD. Muốn dịch mới: Hub → Lịch sử → Xóa bản dịch chap.`
        );
        return;
      }

      stepFilter.status = "done";
      stepFilter.pct = 100;
      stepFilter.sec = Math.max(1, Math.round((Date.now() - stepFilter.startAt) / 1000));
      const blankNote = blankSkippedCount ? ` • Bỏ lát trắng ${blankSkippedCount}` : "";
      stepFilter.detail = `Cần dịch ${toTranslate.length} • Cache ${cachedCount}${hashTag} • Bỏ trang màu ${skippedCount}${blankNote}`;

      // STEP 4 & 5: Up to 4 parallel workers pinned 1-to-1 to high-quota models (with Manhwa bundling & optional Fast Mode 2-up manga stitch!)
      const cType = state.settings.comicType || "manga";
      const curReadingOrder = String(state.settings.readingOrder || "RTL").toUpperCase();
      const isManhwaStrict = cType === "manhwa" && curReadingOrder !== "RTL";
      const isManhwaType = (cType === "manhwa" || cType === "manhua") && curReadingOrder !== "RTL";
      // Chapter & Manhwa completeness retry/tracking state (shared across Local AI & Cloud Vision paths)
      const manhwaRetryQueue = [];
      const manhwaRetriedSet = new Set();
      const chapterEmptySet = new Set();
      const chapterFailedMap = new Map(); // itemIdx -> lastErrMsg
      const manhwaEmptySet = chapterEmptySet;
      const manhwaFailedMap = chapterFailedMap;
      let translatedCount = 0;

      // STEP 4A: Hybrid Local AI mode (RTX GPU neural detector + multi-lang OCR + surgical OpenCV Inpaint -> batched Text-Only Gemini/Gemma!)
      let localAiHandledAll = false;
      let localAiDeviceUsed = "";
      let localBatchCount = 0;
      let localRetriedPages = 0;
      const localTimingsSum = { detect: 0, ocr: 0, inpaint: 0, total: 0, pages: 0 };
      const hasOversizedVerticalStrip = toTranslate.some(
        (it) => it?.im && it.im.naturalHeight > 3200 && it.im.naturalHeight / Math.max(1, it.im.naturalWidth) > 3.2
      );
      if (state.settings.useLocalAi !== false && !hasOversizedVerticalStrip) {
        const health = preLocalAiHealth;
        if (health?.online) {
          localAiDeviceUsed = String(health.device || "");
          stepTrans.status = "running";
          stepTrans.startAt = Date.now();
          stepTrans.label = `Local AI (${health.device || "GPU"}) + Dịch text-only`;
          stepTrans.detail = `Quét & OCR 0/${toTranslate.length} trang...`;
          stepTrans.pct = 0;
          setStatus(`🚀 Local AI (${health.device || "RTX GPU"}): Đang dò bóng thoại, OCR & xóa chữ sạch ${toTranslate.length} trang...`);
          emitPipeline(pipe, true);

          // Pipelined Producer-Consumer with adaptive batching & end-of-chapter auto-retry!
          const MAX_BATCH_PAGES = 3;
          const MAX_BATCH_BLOCKS = 24;
          const analyzedPages = new Array(toTranslate.length);
          const analyzeQueue = toTranslate.map((it, qIdx) => ({ it, qIdx }));
          const localRetryBatches = [];
          let analyzedDone = 0;
          let nextEmitIdx = 0;
          let pendingNonEmpty = [];
          let pendingBlockCount = 0;
          let nonEmptyQueued = 0;
          let batchedDone = 0;
          let batchChain = Promise.resolve();

          const updateLocalProgress = () => {
            const totalPagesLocal = Math.max(1, toTranslate.length);
            const scanRatio = analyzedDone / totalPagesLocal;
            const transRatio = nonEmptyQueued > 0 ? batchedDone / Math.max(1, nonEmptyQueued) : 0;
            stepTrans.pct = Math.min(100, Math.round(scanRatio * 55 + transRatio * 45));
            stepTrans.sec = Math.max(1, Math.round((Date.now() - stepTrans.startAt) / 1000));
            const bubTag = totalBubbles > 0 ? ` • ${totalBubbles} vùng chữ` : "";
            if (analyzedDone < toTranslate.length) {
              stepTrans.detail = `Quét ${analyzedDone}/${toTranslate.length} • Dịch gối đầu ${batchedDone} trang${bubTag}`;
              setStatus(`🚀 Local AI: quét ${analyzedDone}/${toTranslate.length} • dịch text ${batchedDone} trang${bubTag}...`);
            } else {
              stepTrans.detail = `Dịch text-only ${batchedDone}/${Math.max(batchedDone, nonEmptyQueued)} trang${bubTag}`;
              setStatus(`⚡ Local AI + Text-Only: đã dịch ${batchedDone}/${Math.max(batchedDone, nonEmptyQueued)} trang${bubTag}...`);
            }
            emitPipeline(pipe);
          };

          const runBatchTranslate = async (batch, { isRetry = false } = {}) => {
            if (!batch || !batch.length || state.cancelRequested || limitHit) return;
            for (const entry of batch) {
              setPageBadge(entry.rec, isRetry ? "🔄 Đang dịch bù text..." : "🌐 Đang dịch text...");
            }
            try {
              localBatchCount++;
              const batchResp = await sendBg({
                type: "TRANSLATE_LOCAL_BATCH",
                pagesPayload: batch.map((e) => ({
                  pageIndex: e.it.idx + 1,
                  blocks: e.blocks.map((b) => ({ id: b.id, text_orig: b.text_orig, bg_type: b.bg_type }))
                })),
                pageTitle: document.title,
                pageUrl: window.location.href,
                prevContext
              });
              if (batchResp?.limitReached) {
                limitHit = true;
                return;
              }
              state.quota = batchResp.quota || state.quota;
              if (batchResp.context_summary) prevContext = batchResp.context_summary;
              const tMap = batchResp.translations || {};
              const usedM = batchResp.usedModel || "text-only";

              for (const entry of batch) {
                const pNum = entry.it.idx + 1;
                const mappedBubbles = entry.blocks.map((b, idx) => {
                  const key = `p${pNum}_${b.id}`;
                  const textVi = String(tMap[key] || b.text_orig || "").trim();
                  return {
                    id: b.id || `loc_${idx + 1}`,
                    order: idx + 1,
                    box_2d: b.box_2d,
                    _rawBox: b.box_2d,
                    style: "dialogue",
                    bg_type: b.bg_type || "solid_bubble",
                    text_orig: b.text_orig || "",
                    text_vi: textVi,
                    uppercase: true,
                    font_scale: 1.0,
                    _localCleaned: Boolean(entry.cleanedImageDataUrl),
                    _localBgLuma: Number(b.bg_luma ?? 255)
                  };
                });
                entry.rec.bubbles = cloneBubbles(mappedBubbles);
                entry.rec.cleanedSourceDataUrl = entry.cleanedImageDataUrl || "";
                entry.rec.context_summary = batchResp.context_summary || prevContext;
                completedPageIndices.add(entry.it.idx);
                totalBubbles += mappedBubbles.length;
                translatedCount++;
                renderedCount++;
                if (mappedBubbles.length > 0) {
                  pagesToBake.push({
                    rec: entry.rec,
                    pageIndex: pNum,
                    fromCache: false,
                    cacheSource: "local_ai",
                    usedModel: `local+${usedM}`
                  });
                  setPageBadge(entry.rec, "✓ Đã dịch (chờ xuất)");
                } else {
                  setPageBadge(entry.rec, "");
                }
                if (entry.it.p.url && !entry.it.p.url.startsWith("blob:") && mappedBubbles.length > 0) {
                  sendBg({
                    type: "SAVE_PAGE_CACHE",
                    imageUrl: entry.it.p.url,
                    imageHash: entry.it.imageHash || "",
                    imageAspect: entry.it.imageAspect || 0,
                    pageUrl: window.location.href,
                    bubbles: mappedBubbles,
                    context_summary: entry.rec.context_summary
                  }).catch(() => {});
                }
              }
            } catch (bErr) {
              console.warn("[CTH][LocalAI] Lỗi dịch batch text-only:", bErr);
              if (!isRetry && !state.cancelRequested && !limitHit) {
                localRetryBatches.push(batch);
                for (const entry of batch) {
                  setPageBadge(entry.rec, "⏳ Sẽ tự dịch bù...");
                }
                return;
              }
              for (const entry of batch) {
                chapterFailedMap.set(entry.it.idx, bErr?.message || String(bErr));
                setPageBadge(entry.rec, "⚠ Lỗi dịch text");
                logPageError(entry.it.idx + 1, bErr?.message || String(bErr), "local+text", {
                  attemptDurationMs: Number(bErr?.attemptDurationMs || 0),
                  triedModels: Array.isArray(bErr?.triedModels) ? bErr.triedModels : []
                });
              }
            }
            batchedDone += batch.length;
            updateLocalProgress();
          };

          const flushReadyBatches = (isFinal = false) => {
            while (nextEmitIdx < analyzedPages.length && analyzedPages[nextEmitIdx]) {
              const entry = analyzedPages[nextEmitIdx++];
              if (entry.error) continue;
              if (!entry.blocks || entry.blocks.length === 0) {
                completedPageIndices.add(entry.it.idx);
                entry.rec.bubbles = [];
                translatedCount++;
                renderedCount++;
              } else {
                pendingNonEmpty.push(entry);
                pendingBlockCount += entry.blocks.length;
              }
              while (pendingNonEmpty.length >= MAX_BATCH_PAGES || pendingBlockCount >= MAX_BATCH_BLOCKS) {
                const batch = [];
                let batchBlocks = 0;
                while (pendingNonEmpty.length > 0 && batch.length < MAX_BATCH_PAGES) {
                  const next = pendingNonEmpty[0];
                  if (batch.length > 0 && batchBlocks + next.blocks.length > MAX_BATCH_BLOCKS) break;
                  pendingNonEmpty.shift();
                  pendingBlockCount -= next.blocks.length;
                  batchBlocks += next.blocks.length;
                  batch.push(next);
                }
                if (batch.length > 0) {
                  nonEmptyQueued += batch.length;
                  batchChain = batchChain.then(() => runBatchTranslate(batch));
                } else {
                  break;
                }
              }
            }
            if (isFinal && pendingNonEmpty.length > 0) {
              const tail = pendingNonEmpty.splice(0, pendingNonEmpty.length);
              pendingBlockCount = 0;
              nonEmptyQueued += tail.length;
              batchChain = batchChain.then(() => runBatchTranslate(tail));
            }
          };

          const localWorkers = Array.from({ length: Math.min(2, analyzeQueue.length) }, async () => {
            while (analyzeQueue.length > 0 && !state.cancelRequested) {
              const { it, qIdx } = analyzeQueue.shift();
              const rec = ensureCanvasForPage(it.p.img, it.p.url);
              if (it.p.slotEl && !rec.slotEl) rec.slotEl = it.p.slotEl;
              rec.sourceDataUrl = it.dataUrl;
              rec.imageHash = it.imageHash || "";
              rec.imageAspect = it.imageAspect || 0;
              setPageBadge(rec, "🔍 Local AI đang quét...");
              try {
                const locRes = await sendBg({
                  type: "LOCAL_AI_ANALYZE_PAGE",
                  imageDataUrl: it.dataUrl,
                  comicType: state.settings.comicType || "manga",
                  sourceLang: state.settings.sourceLang || "Tự động",
                  readingOrder: curReadingOrder,
                  cleanImage: true,
                  profile: state.settings.localAiProfile || ""
                });
                if (locRes?.timingsMs) {
                  localTimingsSum.detect += Number(locRes.timingsMs.detect || 0);
                  localTimingsSum.ocr += Number(locRes.timingsMs.ocr || 0);
                  localTimingsSum.inpaint += Number(locRes.timingsMs.inpaint || 0);
                  localTimingsSum.total += Number(locRes.timingsMs.total || 0);
                  localTimingsSum.pages++;
                }
                analyzedPages[qIdx] = {
                  it,
                  rec,
                  blocks: Array.isArray(locRes?.blocks) ? locRes.blocks : [],
                  cleanedImageDataUrl: String(locRes?.cleanedImageDataUrl || "")
                };
                setPageBadge(
                  rec,
                  analyzedPages[qIdx].blocks.length > 0
                    ? `✓ ${analyzedPages[qIdx].blocks.length} vùng chữ (chờ dịch)`
                    : ""
                );
              } catch (locErr) {
                console.warn("[CTH][LocalAI] Lỗi trang", it.idx + 1, locErr);
                analyzedPages[qIdx] = { it, rec, blocks: [], cleanedImageDataUrl: "", error: locErr?.message || String(locErr) };
                chapterFailedMap.set(it.idx, locErr?.message || String(locErr));
                setPageBadge(rec, "⚠ Lỗi Local AI");
              }
              analyzedDone++;
              flushReadyBatches(false);
              updateLocalProgress();
            }
          });
          await Promise.all(localWorkers);
          flushReadyBatches(true);
          await batchChain;

          // Automatic end-of-chapter retry queue for any batches hit by transient 503/timeout (split into smaller 1-2 page chunks!)
          if (localRetryBatches.length > 0 && !state.cancelRequested && !limitHit) {
            const retryPages = localRetryBatches.flat();
            setStatus(`⏳ Chờ 4s rồi tự dịch bù ${retryPages.length} trang gặp lỗi 503/timeout...`, "warn");
            await new Promise((r) => setTimeout(r, 4000));
            let rIdx = 0;
            while (rIdx < retryPages.length && !state.cancelRequested && !limitHit) {
              const chunk = [];
              let cBlocks = 0;
              while (rIdx < retryPages.length && chunk.length < 2) {
                const cand = retryPages[rIdx];
                if (chunk.length > 0 && cBlocks + cand.blocks.length > 16) break;
                chunk.push(cand);
                cBlocks += cand.blocks.length;
                rIdx++;
              }
              localRetriedPages += chunk.length;
              await runBatchTranslate(chunk, { isRetry: true });
            }
          }
          localAiHandledAll = true;
        } else {
          setStatus("⚠ Local AI chưa chạy (mở start_local_ai.bat để dùng RTX GPU) — tự chuyển sang Cloud Vision...", "warn");
        }
      }

      // STEP 4B & 5: Cloud Vision fallback (up to 4 parallel workers pinned 1-to-1 to high-quota models)
      if (!localAiHandledAll) {
      let manhwaConsecutive503 = 0;
      let manhwaConcurrencyCap = 4;
      const pushManhwaRetry = (failedBundle, nextLevel) => {
        if (!failedBundle?.items?.length) return;
        for (const m of failedBundle.items) manhwaRetriedSet.add(m.idx);
        if (failedBundle.items.length > 1) {
          const mid = Math.ceil(failedBundle.items.length / 2);
          const leftItems = failedBundle.items.slice(0, mid);
          const rightItems = failedBundle.items.slice(mid);
          for (const part of [leftItems, rightItems]) {
            if (!part.length) continue;
            if (part.length === 1) {
              manhwaRetryQueue.push({
                items: part,
                compactedList: [],
                isBundled: false,
                is2Up: false,
                isTallSingle: false,
                retryLevel: nextLevel
              });
            } else {
              manhwaRetryQueue.push({
                items: part,
                compactedList: part.map((it) => extractCompactedSlice(it.im, 400)),
                isBundled: true,
                is2Up: false,
                isTallSingle: false,
                retryLevel: nextLevel
              });
            }
          }
        } else {
          manhwaRetryQueue.push({
            items: failedBundle.items,
            compactedList: [],
            isBundled: false,
            is2Up: false,
            isTallSingle: false,
            retryLevel: nextLevel
          });
        }
      };
      const useManhwaStitching = isManhwaType && toTranslate.length >= 2;
      const use2UpStitch =
        state.runFastMode === true &&
        state.settings.fastMode2UpStitch === true &&
        (cType === "manga" || cType === "comic") &&
        !isManhwaType &&
        cType !== "4koma" &&
        toTranslate.length >= 2;
      let workQueue = useManhwaStitching
        ? buildCompactedManhwaBundles(toTranslate, { targetWidth: 400, maxCompactH: 768, maxSlices: 4 })
        : use2UpStitch
          ? build2UpMangaQueue(toTranslate, state.settings.readingOrder || "RTL")
          : toTranslate.map((it) => ({ items: [it], compactedList: [], isBundled: false, is2Up: false, isTallSingle: false }));
      const totalBundles = workQueue.length;
      const bundleHint = useManhwaStitching && totalBundles < toTranslate.length
        ? ` (ghép thành ${totalBundles} lô dọc)`
        : use2UpStitch && totalBundles < toTranslate.length
          ? ` (ghép 2 trang → ${totalBundles} ảnh)`
          : "";

      stepTrans.status = toTranslate.length ? "running" : "done";
      stepTrans.startAt = Date.now();
      stepTrans.detail = `Đã dịch ${totalBubbles} vùng chữ${bundleHint}`;
      stepRender.status = "running";
      stepRender.startAt = Date.now();
      stepRender.detail = `Xong ${renderedCount}/${pages.length} trang`;
      emitPipeline(pipe, true);

      // Rotate queue so the currently visible page/bundle is translated first
      const visPage = window.CTHScanner.findVisiblePage(pages);
      if (visPage) {
        const visPos = workQueue.findIndex((b) =>
          b.items.some((it) => it.p.img === visPage.img || (visPage.url && it.p.url === visPage.url))
        );
        if (visPos > 0) {
          workQueue = [...workQueue.slice(visPos), ...workQueue.slice(0, visPos)];
        }
      }

      // Pure Cloud Vision quality & rate-limit optimization:
      // Always prefer gemini-3.1-flash-lite & gemini-3.1-flash-lite-preview with 2 gentle staggered workers
      // (even in Fast Mode) to eliminate 429/503 storms and prevent spilling onto gemini-3.5-flash-lite.
      const enabled31List = (state.settings.enabledModels || []).filter((m) =>
        m === "gemini-3.1-flash-lite" || m === "gemini-3.1-flash-lite-preview"
      );
      const rawSlots = workerModels.length
        ? workerModels.slice(0, 4)
        : ["gemma-4-26b-a4b-it", "gemma-4-31b-it", "gemini-3.1-flash-lite"];
      let workerSlots;
      if (enabled31List.length > 0) {
        workerSlots = [
          ...(enabled31List.includes("gemini-3.1-flash-lite") ? ["gemini-3.1-flash-lite"] : []),
          ...(enabled31List.includes("gemini-3.1-flash-lite-preview") ? ["gemini-3.1-flash-lite-preview"] : [])
        ];
      } else {
        workerSlots = [
          ...rawSlots.filter((m) => m.startsWith("gemini-3.1-flash-lite")),
          ...rawSlots.filter((m) => !m.includes("flash-lite")),
          ...rawSlots.filter((m) => m === "gemini-3.5-flash-lite")
        ].slice(0, 2);
      }
      const concurrency = Math.min(2, Math.max(1, workerSlots.length), workQueue.length);
      stepTrans.label = `Dịch nội dung (${concurrency} luồng chuẩn xác)`;
      emitPipeline(pipe, true);

      const transWorkers = Array.from({ length: concurrency }, async (_, workerIdx) => {
        if (workerIdx > 0) {
          await new Promise((r) => setTimeout(r, workerIdx * 1600));
        }
        const pinnedModel = workerSlots[workerIdx];

        while (workQueue.length > 0 && !state.cancelRequested && !limitHit) {
          if (isManhwaStrict && workerIdx >= manhwaConcurrencyCap) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }
          const bundle = workQueue.shift();
          if (!bundle || !bundle.items?.length) break;
          const it = bundle.items[0];
          const forwardContext = getForwardPageContext(it.idx) || prevContext;
          const p = it.p;
          const recs = bundle.items.map((item) => {
            const rr = ensureCanvasForPage(item.p.img, item.p.url);
            if (item.p.slotEl && !rr.slotEl) rr.slotEl = item.p.slotEl;
            return rr;
          });
          const rec = recs[0];
          let pageCompleted = false;

          for (let pageAttempt = 0; pageAttempt < 2 && !pageCompleted && !state.cancelRequested && !limitHit; pageAttempt++) {
            const preferredModel =
              pageAttempt === 0 ? pinnedModel : workerSlots[(workerIdx + 1) % workerSlots.length];
            const modelShort = preferredModel.replace("gemini-", "");
            if (bundle.isBundled) {
              for (const r of recs) setPageBadge(r, `Đang dịch lô ${bundle.items.length} lát (${modelShort})...`);
            } else if (bundle.is2Up) {
              for (const r of recs) setPageBadge(r, `Đang dịch cặp 2 trang (${modelShort})...`);
            } else {
              setPageBadge(rec, `Đang dịch (${modelShort})...`);
            }

            try {
              let resp;
              if (bundle.isBundled) {
                const stitched = stitchCompactedBundleForAI(bundle, state.runFastMode === true ? 0.68 : 0.78);
                const r = await sendBg({
                  type: "TRANSLATE_PAGE",
                  imageUrl: "",
                  inlineDataUrl: stitched.dataUrl,
                  pageTitle: document.title,
                  pageUrl: window.location.href,
                  pageIndex: it.idx + 1,
                  totalPages: pages.length,
                  prevContext: forwardContext,
                  bypassCache: true,
                  preferredModel,
                  forceFastMode: state.runFastMode,
                  suppressConsolidation: isManhwaStrict
                });
                if (!r.limitReached) {
                  const rawBubbles = Array.isArray(r.bubbles) ? r.bubbles : [];
                  if (isManhwaStrict && rawBubbles.length === 0) {
                    const nextLv = (bundle.retryLevel || 0) + 1;
                    pushManhwaRetry(bundle, nextLv);
                    for (const rr of recs) setPageBadge(rr, `⏳ Lô trống — sẽ tách nhỏ dịch bù`);
                    pageCompleted = true;
                    resp = r;
                    break;
                  }
                  if (isManhwaStrict) manhwaConsecutive503 = Math.max(0, manhwaConsecutive503 - 1);
                  const splitMap = splitBundleBubblesToSlices(rawBubbles, stitched.segments, stitched.totalH);
                  state.quota = r.quota;
                  if (r.fastModeUsed) fastModeUsedAny = true;
                  if (typeof r.translatedChaptersCount === "number") {
                    seriesChapCount = Math.max(seriesChapCount, r.translatedChaptersCount);
                  }
                  if (r.context_summary) {
                    prevContext = r.context_summary;
                    for (const member of bundle.items) {
                      contextByPageIdx.set(member.idx, r.context_summary);
                    }
                  }
                  for (let mi = 0; mi < bundle.items.length; mi++) {
                    const member = bundle.items[mi];
                    const mRec = recs[mi];
                    const mBubbles = splitMap.get(member.idx) || [];
                    mRec.bubbles = cloneBubbles(mBubbles);
                    mRec.context_summary = r.context_summary || forwardContext || prevContext;
                    mRec.sourceDataUrl = member.dataUrl;
                    mRec.imageHash = member.imageHash || "";
                    mRec.imageAspect = member.imageAspect || 0;
                    completedPageIndices.add(member.idx);
                    totalBubbles += mBubbles.length;
                    translatedCount++;
                    renderedCount++;
                    if (mRec.sourceDataUrl && mBubbles.length > 0) {
                      pagesToBake.push({
                        rec: mRec,
                        pageIndex: member.idx + 1,
                        fromCache: false,
                        cacheSource: "bundle",
                        usedModel: r.usedModel || preferredModel
                      });
                      setPageBadge(mRec, "✓ Đã dịch xong (chờ xuất thành phẩm)");
                    } else {
                      setPageBadge(mRec, "");
                    }
                    // Persist cache per individual slice so future revisits hit dHash/URL at 0 tokens!
                    if (member.p.url && !member.p.url.startsWith("blob:")) {
                      sendBg({
                        type: "SAVE_MANUAL_EDIT",
                        isAutoCache: true,
                        imageUrl: member.p.url,
                        pageUrl: window.location.href,
                        imageHash: member.imageHash || "",
                        imageAspect: member.imageAspect || 0,
                        bubbles: mBubbles,
                        context_summary: mRec.context_summary
                      }).catch(() => {});
                    } else if (member.imageHash) {
                      sendBg({
                        type: "SAVE_PAGE_HASH",
                        imageHash: member.imageHash,
                        imageAspect: member.imageAspect || 0,
                        pageUrl: window.location.href,
                        bubbles: mBubbles,
                        context_summary: mRec.context_summary
                      }).catch(() => {});
                    }
                  }
                  pageCompleted = true;
                  const reuseNote = cachedCount > 0 ? `, tái sử dụng ${cachedCount} cache` : "";
                  stepTrans.detail = `Đã dịch ${totalBubbles} vùng chữ (${translatedCount}/${toTranslate.length} lát${bundleHint}${reuseNote})`;
                  stepTrans.pct = toTranslate.length ? Math.round((translatedCount / toTranslate.length) * 100) : 100;
                  stepTrans.sec = Math.max(1, Math.round((Date.now() - stepTrans.startAt) / 1000));
                  stepRender.detail = `Chờ xuất ${pagesToBake.length} trang sau khi dịch xong...`;
                  stepRender.pct = Math.round((renderedCount / pages.length) * 50);
                  stepRender.sec = Math.max(1, Math.round((Date.now() - stepRender.startAt) / 1000));
                  setStatus(`⚡ ${concurrency} luồng (ghép ${totalBundles} lô): đã dịch ${renderedCount}/${pages.length} trang • ${totalBubbles} vùng chữ...`);
                  emitPipeline(pipe);
                }
                resp = r;
              } else if (bundle.is2Up) {
                const stitched2Up = stitch2UpPairForAI(bundle, 0.68);
                const r = await sendBg({
                  type: "TRANSLATE_PAGE",
                  imageUrl: "",
                  inlineDataUrl: stitched2Up.dataUrl,
                  pageTitle: document.title,
                  pageUrl: window.location.href,
                  pageIndex: it.idx + 1,
                  totalPages: pages.length,
                  prevContext: forwardContext,
                  bypassCache: true,
                  preferredModel,
                  forceFastMode: true
                });
                if (!r.limitReached) {
                  const splitMap = split2UpBubblesToPages(r.bubbles || [], stitched2Up);
                  state.quota = r.quota;
                  if (r.fastModeUsed) fastModeUsedAny = true;
                  if (typeof r.translatedChaptersCount === "number") {
                    seriesChapCount = Math.max(seriesChapCount, r.translatedChaptersCount);
                  }
                  if (r.context_summary) {
                    prevContext = r.context_summary;
                    for (const member of bundle.items) contextByPageIdx.set(member.idx, r.context_summary);
                  }
                  for (let mi = 0; mi < bundle.items.length; mi++) {
                    const member = bundle.items[mi];
                    const mRec = recs[mi];
                    const mBubbles = splitMap.get(member.idx) || [];
                    mRec.bubbles = cloneBubbles(mBubbles);
                    mRec.context_summary = r.context_summary || forwardContext || prevContext;
                    mRec.sourceDataUrl = member.dataUrl;
                    mRec.imageHash = member.imageHash || "";
                    mRec.imageAspect = member.imageAspect || 0;
                    completedPageIndices.add(member.idx);
                    totalBubbles += mBubbles.length;
                    translatedCount++;
                    renderedCount++;
                    if (mRec.sourceDataUrl && mBubbles.length > 0) {
                      pagesToBake.push({
                        rec: mRec,
                        pageIndex: member.idx + 1,
                        fromCache: false,
                        cacheSource: "2up",
                        usedModel: r.finalModel || r.usedModel || preferredModel
                      });
                      setPageBadge(mRec, "✓ Đã dịch xong (chờ xuất thành phẩm)");
                    } else {
                      setPageBadge(mRec, "");
                    }
                    if (member.p.url && !member.p.url.startsWith("blob:")) {
                      sendBg({
                        type: "SAVE_MANUAL_EDIT",
                        isAutoCache: true,
                        imageUrl: member.p.url,
                        pageUrl: window.location.href,
                        imageHash: member.imageHash || "",
                        imageAspect: member.imageAspect || 0,
                        bubbles: mBubbles,
                        context_summary: mRec.context_summary
                      }).catch(() => {});
                    } else if (member.imageHash) {
                      sendBg({
                        type: "SAVE_PAGE_HASH",
                        imageHash: member.imageHash,
                        imageAspect: member.imageAspect || 0,
                        pageUrl: window.location.href,
                        bubbles: mBubbles,
                        context_summary: mRec.context_summary
                      }).catch(() => {});
                    }
                  }
                  pageCompleted = true;
                  stepTrans.detail = `Đã dịch ${totalBubbles} vùng chữ (${translatedCount}/${toTranslate.length} trang${bundleHint})`;
                  stepTrans.pct = toTranslate.length ? Math.round((translatedCount / toTranslate.length) * 100) : 100;
                  stepTrans.sec = Math.max(1, Math.round((Date.now() - stepTrans.startAt) / 1000));
                  stepRender.detail = `Chờ xuất ${pagesToBake.length} trang sau khi dịch xong...`;
                  stepRender.pct = Math.round((renderedCount / pages.length) * 50);
                  stepRender.sec = Math.max(1, Math.round((Date.now() - stepRender.startAt) / 1000));
                  setStatus(`⚡ ${concurrency} luồng (2-up Fast): đã dịch ${renderedCount}/${pages.length} trang • ${totalBubbles} vùng chữ...`);
                  emitPipeline(pipe);
                }
                resp = r;
              } else if (state.settings.comicType === "4koma") {
                resp = await translate4KomaTwoColumns({
                  p,
                  it,
                  pageIndex: it.idx + 1,
                  totalPages: pages.length,
                  prevContext: forwardContext,
                  preferredModel,
                  workerSlots
                });
                if (!resp) {
                  const aiDataUrl =
                    (state.runFastMode === true
                      ? compressForAI(it.im, 512, 0.68, 768)
                      : it.aiDataUrl || compressForAI(it.im, 768, 0.80, 1100)) || it.dataUrl;
                  const r = await sendBg({
                    type: "TRANSLATE_PAGE",
                    imageUrl: p.url.startsWith("blob:") ? "" : p.url,
                    inlineDataUrl: aiDataUrl,
                    imageHash: it.imageHash || "",
                    imageAspect: it.imageAspect || 0,
                    pageTitle: document.title,
                    pageUrl: window.location.href,
                    pageIndex: it.idx + 1,
                    totalPages: pages.length,
                    prevContext: forwardContext,
                    bypassCache,
                    preferredModel,
                    forceFastMode: state.runFastMode
                  });
                  resp = { ...r, imageDataUrl: it.dataUrl };
                }
              } else if (
                isManhwaType &&
                mode === "long_strip" &&
                it.im &&
                it.im.naturalHeight > 2800 &&
                it.im.naturalHeight / Math.max(1, it.im.naturalWidth) > 2.6
              ) {
                resp = await translateTallLongStripImage({
                  p,
                  rec,
                  pageIndex: it.idx + 1,
                  totalPages: pages.length,
                  prevContext: forwardContext,
                  bypassCache,
                  preferredModel,
                  preloadedDataUrl: it.dataUrl,
                  workerModels: workerSlots,
                  imageHash: it.imageHash || "",
                  imageAspect: it.imageAspect || 0
                });
              } else {
                const aiDataUrl =
                  (it.aiDataUrl || compressForAI(it.im, 768, 0.85, 1080)) || it.dataUrl;
                const r = await sendBg({
                  type: "TRANSLATE_PAGE",
                  imageUrl: p.url.startsWith("blob:") ? "" : p.url,
                  inlineDataUrl: aiDataUrl,
                  imageHash: it.imageHash || "",
                  imageAspect: it.imageAspect || 0,
                  pageTitle: document.title,
                  pageUrl: window.location.href,
                  pageIndex: it.idx + 1,
                  totalPages: pages.length,
                  prevContext: forwardContext,
                  bypassCache,
                  preferredModel,
                  forceFastMode: state.runFastMode,
                  suppressConsolidation: isManhwaStrict
                });
                resp = { ...r, imageDataUrl: it.dataUrl };
              }

              if (resp.limitReached) {
                for (const r of recs) setPageBadge(r, "");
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

              if (!bundle.isBundled && !bundle.is2Up) {
                state.quota = resp.quota;
                if (resp.fastModeUsed) fastModeUsedAny = true;
                if (typeof resp.translatedChaptersCount === "number") {
                  seriesChapCount = Math.max(seriesChapCount, resp.translatedChaptersCount);
                }
                if (resp.context_summary) {
                  prevContext = resp.context_summary;
                  contextByPageIdx.set(it.idx, resp.context_summary);
                }
                const nextBubbles = Array.isArray(resp.bubbles) ? resp.bubbles : [];
                if (!resp.fromCache && nextBubbles.length === 0) {
                  const safetyBlocked = isSafetyBlockResponse(resp);
                  // Local 0-token verification: check whether the page actually contains real speech bubbles
                  // before trusting an empty [] response from Cloud AI!
                  let localBubbleCount = 0;
                  try {
                    if (window.CTHRenderer?.detectPageSpeechBubbles) {
                      let probeImg = p.img;
                      if (it.dataUrl && it.dataUrl.startsWith("data:image/")) {
                        probeImg = await new Promise((resolve) => {
                          const im = new Image();
                          im.onload = () => resolve(im);
                          im.onerror = () => resolve(p.img);
                          im.src = it.dataUrl;
                        });
                      }
                      const localDetected = window.CTHRenderer.detectPageSpeechBubbles(
                        probeImg,
                        state.settings.readingOrder || "RTL"
                      );
                      localBubbleCount = Array.isArray(localDetected?.slots) ? localDetected.slots.length : 0;
                    }
                  } catch {
                    localBubbleCount = 0;
                  }
                  const cleanNoText =
                    localBubbleCount === 0 &&
                    !safetyBlocked &&
                    !resp.parseFailed &&
                    String(resp.finishReason || "STOP").toUpperCase() === "STOP" &&
                    !(Number(resp.partsCount || 0) > 0 && Number(resp.thoughtParts || 0) >= Number(resp.partsCount || 0));

                  if (cleanNoText) {
                    // Genuinely textless page (0 AI bubbles AND 0 local detected speech bubbles): skip cleanly!
                    chapterEmptySet.add(it.idx);
                    chapterFailedMap.delete(it.idx);
                    rec.bubbles = [];
                    setPageBadge(rec, "— Trang không chữ (bỏ qua)");
                    pageCompleted = true;
                    renderedCount++;
                    stepTrans.detail = `Đã dịch ${totalBubbles} vùng chữ (${translatedCount}/${toTranslate.length} trang mới • ${chapterEmptySet.size} không chữ)`;
                    emitPipeline(pipe);
                  } else {
                    if (pageAttempt === 0 && !safetyBlocked && !state.cancelRequested) {
                      setPageBadge(
                        rec,
                        localBubbleCount > 0
                          ? `⏳ Phát hiện ${localBubbleCount} bóng thoại, đang dịch lại...`
                          : "⏳ AI trả trống/lỗi JSON, đang thử lại..."
                      );
                      await new Promise((r) => setTimeout(r, 1500));
                      continue;
                    }
                    // Blocked by safety filter or malformed/truncated response: keep visible error log
                    chapterEmptySet.add(it.idx);
                    chapterFailedMap.delete(it.idx);
                    failedOrEmptyCount++;
                    rec.bubbles = [];
                    setPageBadge(
                      rec,
                      safetyBlocked ? "⚠ AI chặn an toàn (SAFETY)" : "⚠ Lỗi cấu trúc / Không thấy chữ"
                    );
                    const emptyReason = describeEmptyAiReason(resp, pageAttempt > 0);
                    logPageError(
                      it.idx + 1,
                      emptyReason,
                      resp.finalModel || resp.usedModel || preferredModel,
                      {
                        attemptDurationMs: resp.attemptDurationMs,
                        triedModels: resp.triedModels,
                        finishReason: resp.finishReason,
                        blockReason: resp.blockReason,
                        rawPreview: resp.rawPreview,
                        partsCount: resp.partsCount,
                        thoughtParts: resp.thoughtParts,
                        parseFailed: resp.parseFailed,
                        parsedCount: resp.parsedCount,
                        filteredCount: resp.filteredCount,
                        failureNotes: resp.failureNotes
                      }
                    );
                    pageCompleted = true;
                    renderedCount++;
                    stepTrans.detail = `Đã dịch ${totalBubbles} vùng chữ (${translatedCount}/${toTranslate.length} trang mới • ⚠ ${failedOrEmptyCount} trống)`;
                    emitPipeline(pipe);
                  }
                } else {
                  rec.bubbles = cloneBubbles(nextBubbles);
                  rec.context_summary = resp.context_summary || forwardContext || prevContext;
                  rec.sourceDataUrl = resp.imageDataUrl || it.dataUrl;
                  rec.imageHash = resp.imageHash || it.imageHash || "";
                  rec.imageAspect = resp.imageAspect || it.imageAspect || 0;
                  completedPageIndices.add(it.idx);
                  totalBubbles += rec.bubbles.length;
                  if (resp.fromCache) {
                    cachedCount++;
                    if (resp.cacheSource === "dhash") hashCachedCount++;
                  } else {
                    translatedCount++;
                  }
                  pageCompleted = true;

                  const reuseNote = cachedCount > 0 ? `, tái sử dụng ${cachedCount} cache` : "";
                  stepTrans.detail = `Đã dịch ${totalBubbles} vùng chữ (${translatedCount}/${toTranslate.length} trang mới${reuseNote})`;
                  stepTrans.pct = toTranslate.length ? Math.round((translatedCount / toTranslate.length) * 100) : 100;
                  stepTrans.sec = Math.max(1, Math.round((Date.now() - stepTrans.startAt) / 1000));

                  if (rec.sourceDataUrl && rec.bubbles.length > 0) {
                    pagesToBake.push({
                      rec,
                      pageIndex: it.idx + 1,
                      fromCache: Boolean(resp.fromCache),
                      cacheSource: resp.cacheSource || "",
                      usedModel: resp.usedModel || preferredModel
                    });
                    setPageBadge(rec, "✓ Đã dịch xong (chờ xuất thành phẩm)");
                  } else {
                    setPageBadge(rec, "");
                  }
                  renderedCount++;
                  stepRender.detail = `Chờ xuất ${pagesToBake.length} trang sau khi dịch xong...`;
                  stepRender.pct = Math.round((renderedCount / pages.length) * 50);
                  stepRender.sec = Math.max(1, Math.round((Date.now() - stepRender.startAt) / 1000));
                  setStatus(`⚡ ${concurrency} luồng riêng: đã dịch ${renderedCount}/${pages.length} trang (${totalBubbles} vùng chữ) — chờ dịch xong để xuất thành phẩm...`);
                  emitPipeline(pipe);
                }
              }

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
              const isSafetyErr = isSafetyBlockResponse(pageErr);
              const isTransientRetryable =
                !isFatalConfig &&
                !isSafetyErr &&
                isOverloadOrLimit &&
                !/hết hạn mức token\/RPD hôm nay|NGÀY/i.test(errMsg);

              if (pageAttempt === 0 && isTransientRetryable && !state.cancelRequested) {
                setPageBadge(rec, "⏳ Đợi 10s thử lại...");
                setStatus(`⏳ Server AI đang bận ở trang ${it.idx + 1}, tự nghỉ 10s rồi thử lại bằng model kế tiếp...`, "warn");
                await new Promise((r) => setTimeout(r, 10000));
                continue;
              }

              if (isManhwaStrict && !isFatalConfig && !isSafetyErr && !/hết hạn mức token\/RPD hôm nay|NGÀY/i.test(errMsg)) {
                const is503Now = /503|quá tải|UNAVAILABLE|timeout|quá chậm/i.test(errMsg);
                if (is503Now) {
                  manhwaConsecutive503++;
                  if (manhwaConsecutive503 >= 3) manhwaConcurrencyCap = 1;
                  else if (manhwaConsecutive503 >= 1) manhwaConcurrencyCap = Math.min(manhwaConcurrencyCap, 2);
                }
                const nextLv = (bundle.retryLevel || 0) + 1;
                if (bundle.items.length > 1 || nextLv <= 3) {
                  pushManhwaRetry(bundle, nextLv);
                  for (const rr of recs) {
                    setPageBadge(rr, bundle.items.length > 1 ? `⏳ Tách nhỏ dịch bù (${nextLv})` : `⏳ Chờ dịch bù (${nextLv}/3)`);
                  }
                  setStatus(`⏳ Lô trang ${it.idx + 1} gặp lỗi tạm (${errMsg.slice(0, 60)}) — hạ còn ${manhwaConcurrencyCap} luồng & đưa vào hàng đợi dịch bù...`, "warn");
                  break;
                }
                for (const m of bundle.items) manhwaFailedMap.set(m.idx, errMsg);
              }
              if (!isManhwaStrict) {
                for (const m of bundle.items) chapterFailedMap.set(m.idx, errMsg);
              }
              failedOrEmptyCount++;
              logPageError(it.idx + 1, errMsg, preferredModel, {
                attemptDurationMs: pageErr?.attemptDurationMs || 0,
                triedModels: Array.isArray(pageErr?.triedModels) ? pageErr.triedModels : [],
                finishReason: pageErr?.finishReason || "",
                blockReason: pageErr?.blockReason || "",
                rawPreview: pageErr?.rawPreview || "",
                partsCount: Number(pageErr?.partsCount || 0),
                thoughtParts: Number(pageErr?.thoughtParts || 0),
                parseFailed: Boolean(pageErr?.parseFailed),
                failureNotes: Array.isArray(pageErr?.failureNotes) ? pageErr.failureNotes : []
              });
              for (const rr of recs) setPageBadge(rr, "Bỏ qua trang lỗi");
              console.warn("[CTH] Bỏ qua trang lỗi:", it.idx + 1, pageErr);
              const isDailyHardStop = isFatalConfig || /hết hạn mức token\/RPD hôm nay|NGÀY/i.test(errMsg);
              if (isDailyHardStop || (!isManhwaStrict && isOverloadOrLimit)) {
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

      // Manhwa automatic retry queue: drain split/failed bundles with 3s -> 6s -> 12s backoff (never drops pages silently!)
      if (isManhwaStrict && manhwaRetryQueue.length > 0 && !state.cancelRequested && !limitHit) {
        const backoffs = [3000, 6000, 12000];
        let retryCursor = 0;
        while (manhwaRetryQueue.length > 0 && !state.cancelRequested && !limitHit) {
          const rb = manhwaRetryQueue.shift();
          if (!rb || !rb.items?.length) continue;
          const lv = Math.max(1, rb.retryLevel || 1);
          const waitMs = backoffs[Math.min(backoffs.length - 1, lv - 1)];
          const rRecs = rb.items.map((item) => ensureCanvasForPage(item.p.img, item.p.url));
          const rIt = rb.items[0];
          const rModel = workerSlots[retryCursor % workerSlots.length];
          retryCursor++;
          for (const rr of rRecs) {
            setPageBadge(rr, `🔄 Dịch bù lần ${lv} (chờ ${Math.round(waitMs / 1000)}s)...`);
          }
          setStatus(`🔄 Hàng đợi dịch bù Manhwa: còn ${manhwaRetryQueue.length + 1} mục (trang ${rIt.idx + 1}, chờ ${Math.round(waitMs / 1000)}s)...`, "warn");
          await new Promise((r) => setTimeout(r, waitMs));
          if (state.cancelRequested || limitHit) break;
          try {
            let rrResp;
            if (rb.isBundled && rb.items.length > 1) {
              const stitched = stitchCompactedBundleForAI(rb, state.runFastMode === true ? 0.68 : 0.78);
              rrResp = await sendBg({
                type: "TRANSLATE_PAGE",
                imageUrl: "",
                inlineDataUrl: stitched.dataUrl,
                pageTitle: document.title,
                pageUrl: window.location.href,
                pageIndex: rIt.idx + 1,
                totalPages: pages.length,
                prevContext: getForwardPageContext(rIt.idx) || prevContext,
                bypassCache: true,
                preferredModel: rModel,
                forceFastMode: state.runFastMode,
                suppressConsolidation: true
              });
              if (rrResp.limitReached) {
                limitHit = true;
                break;
              }
              const rawB = Array.isArray(rrResp.bubbles) ? rrResp.bubbles : [];
              if (rawB.length === 0) {
                pushManhwaRetry(rb, lv + 1);
                continue;
              }
              const splitMap = splitBundleBubblesToSlices(rawB, stitched.segments, stitched.totalH);
              state.quota = rrResp.quota;
              if (rrResp.context_summary) prevContext = rrResp.context_summary;
              for (let mi = 0; mi < rb.items.length; mi++) {
                const m = rb.items[mi];
                const mRec = rRecs[mi];
                const mB = splitMap.get(m.idx) || [];
                mRec.bubbles = cloneBubbles(mB);
                mRec.context_summary = rrResp.context_summary || prevContext;
                mRec.sourceDataUrl = m.dataUrl;
                mRec.imageHash = m.imageHash || "";
                mRec.imageAspect = m.imageAspect || 0;
                completedPageIndices.add(m.idx);
                manhwaFailedMap.delete(m.idx);
                if (mB.length === 0) manhwaEmptySet.add(m.idx);
                else manhwaEmptySet.delete(m.idx);
                totalBubbles += mB.length;
                translatedCount++;
                renderedCount++;
                if (mRec.sourceDataUrl && mB.length > 0) {
                  pagesToBake.push({ rec: mRec, pageIndex: m.idx + 1, fromCache: false, cacheSource: "retry_bundle", usedModel: rrResp.usedModel || rModel });
                  setPageBadge(mRec, "✓ Đã dịch bù (chờ xuất)");
                } else {
                  setPageBadge(mRec, "");
                }
              }
            } else {
              const aiUrl = compressForAI(rIt.im, 540, 0.80, 768) || rIt.dataUrl;
              rrResp = await sendBg({
                type: "TRANSLATE_PAGE",
                imageUrl: rIt.p.url.startsWith("blob:") ? "" : rIt.p.url,
                inlineDataUrl: aiUrl,
                imageHash: rIt.imageHash || "",
                imageAspect: rIt.imageAspect || 0,
                pageTitle: document.title,
                pageUrl: window.location.href,
                pageIndex: rIt.idx + 1,
                totalPages: pages.length,
                prevContext: getForwardPageContext(rIt.idx) || prevContext,
                bypassCache: true,
                preferredModel: rModel,
                forceFastMode: false,
                suppressConsolidation: true
              });
              if (rrResp.limitReached) {
                limitHit = true;
                break;
              }
              state.quota = rrResp.quota;
              if (rrResp.context_summary) prevContext = rrResp.context_summary;
              const bList = Array.isArray(rrResp.bubbles) ? rrResp.bubbles : [];
              const mRec = rRecs[0];
              mRec.bubbles = cloneBubbles(bList);
              mRec.context_summary = rrResp.context_summary || prevContext;
              mRec.sourceDataUrl = rIt.dataUrl;
              mRec.imageHash = rIt.imageHash || "";
              mRec.imageAspect = rIt.imageAspect || 0;
              completedPageIndices.add(rIt.idx);
              manhwaFailedMap.delete(rIt.idx);
              if (bList.length === 0) {
                manhwaEmptySet.add(rIt.idx);
                setPageBadge(mRec, "");
              } else {
                manhwaEmptySet.delete(rIt.idx);
                totalBubbles += bList.length;
                pagesToBake.push({ rec: mRec, pageIndex: rIt.idx + 1, fromCache: false, cacheSource: "retry_single", usedModel: rrResp.usedModel || rModel });
                setPageBadge(mRec, "✓ Đã dịch bù (chờ xuất)");
              }
              translatedCount++;
              renderedCount++;
            }
          } catch (retryErr) {
            const rMsg = retryErr?.message || String(retryErr);
            const isDailyStop = /API Key không hợp lệ|Khu vực mạng không được|hết hạn mức token\/RPD hôm nay|NGÀY/i.test(rMsg);
            if (isDailyStop) {
              limitHit = true;
              for (const m of rb.items) manhwaFailedMap.set(m.idx, rMsg);
              logPageError(rIt.idx + 1, rMsg, rModel, {
                attemptDurationMs: retryErr?.attemptDurationMs || 0,
                triedModels: Array.isArray(retryErr?.triedModels) ? retryErr.triedModels : []
              });
              break;
            }
            if (rb.items.length > 1 || lv < 3) {
              pushManhwaRetry(rb, lv + 1);
            } else {
              manhwaFailedMap.set(rIt.idx, rMsg);
              logPageError(rIt.idx + 1, rMsg, rModel, {
                attemptDurationMs: retryErr?.attemptDurationMs || 0,
                triedModels: Array.isArray(retryErr?.triedModels) ? retryErr.triedModels : []
              });
              setPageBadge(rRecs[0], "⚠ Lỗi dịch bù");
            }
          }
        }
      }
      } // end if (!localAiHandledAll)

      {
        const failedPageNumbers = Array.from(chapterFailedMap.keys()).map((i) => i + 1).sort((a, b) => a - b);
        const chapterStats = {
          comicType: cType,
          readingOrder: curReadingOrder,
          layoutMode: mode,
          totalPages: pages.length,
          queuedPages: toTranslate.length,
          translatedPages: completedPageIndices.size,
          cachedPages: cachedCount,
          skippedColorPages: skippedCount,
          blankSkippedPages: blankSkippedCount,
          emptyPages: chapterEmptySet.size,
          retriedPages: manhwaRetriedSet.size + localRetriedPages,
          failedPages: failedPageNumbers.length,
          failedPageNumbers,
          usedLocalAi: Boolean(localAiHandledAll),
          localAiProfile: localAiHandledAll ? String(state.settings.localAiProfile || "") : "",
          localAiDevice: localAiHandledAll ? localAiDeviceUsed : "",
          localBatchCount: localAiHandledAll ? localBatchCount : 0,
          localTimingAvgMs: localTimingsSum.pages > 0
            ? {
                detect: Math.round(localTimingsSum.detect / localTimingsSum.pages),
                ocr: Math.round(localTimingsSum.ocr / localTimingsSum.pages),
                inpaint: Math.round(localTimingsSum.inpaint / localTimingsSum.pages),
                total: Math.round(localTimingsSum.total / localTimingsSum.pages)
              }
            : null,
          totalBubbles,
          totalDurationSec: Math.max(1, Math.round((Date.now() - (pipe?.startedAt || Date.now())) / 1000)),
          pageUrl: window.location.href,
          updatedAt: new Date().toISOString()
        };
        try {
          if (chrome?.storage?.local) {
            if (isManhwaStrict) {
              chrome.storage.local.set({ lastChapterStats: chapterStats, lastManhwaStats: chapterStats });
            } else {
              chrome.storage.local.set({ lastChapterStats: chapterStats });
              chrome.storage.local.remove("lastManhwaStats").catch(() => {});
            }
          }
        } catch {}
        console.info(isManhwaStrict ? "[CTH][ManhwaStats]" : "[CTH][ChapterStats]", chapterStats);
      }

      // STEP 5: Bake & apply ALL finished pages together into permanent images (zero scroll drift!)
      stepTrans.status = limitHit ? "error" : "done";
      stepTrans.pct = 100;
      stepTrans.sec = Math.max(1, Math.round((Date.now() - stepTrans.startAt) / 1000));
      stepRender.status = "running";
      stepRender.startAt = Date.now();
      setStatus(`🎨 Đang ghép & xuất thành phẩm ${pagesToBake.length} trang...`);
      emitPipeline(pipe, true);

      await bakeRecordsBatch(pagesToBake, (done, total) => {
        stepRender.detail = `Ghép & xuất ảnh ${done}/${total} trang`;
        stepRender.pct = Math.round((done / Math.max(1, total)) * 100);
        stepRender.sec = Math.max(1, Math.round((Date.now() - stepRender.startAt) / 1000));
        setStatus(`🎨 Đang xuất thành phẩm: ${done}/${total} trang...`);
        emitPipeline(pipe);
      });

      // Always persist partial or full chapter cache by page index (so reruns resume cleanly even on MangaDex blob: URLs!)
      const pagesByIndex = { ...savedPagesByIndex };
      for (const it of validLoaded) {
        if (!completedPageIndices.has(it.idx)) continue;
        const rec = state.pageRecords.get(it.p.img);
        if (rec && Array.isArray(rec.bubbles)) {
          pagesByIndex[String(it.idx)] = {
            imageUrl: it.p.url && !it.p.url.startsWith("blob:") ? it.p.url : "",
            imageHash: it.imageHash || "",
            bubbles: cloneBubbles(rec.bubbles),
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

      stepRender.status = "done";
      stepRender.pct = 100;
      stepRender.detail = `Đã xuất ${pagesToBake.length} trang thành phẩm`;
      stepRender.sec = Math.max(1, Math.round((Date.now() - stepRender.startAt) / 1000));

      stepDone.status = "done";
      stepDone.pct = 100;
      stepDone.sec = Math.max(1, Math.round((Date.now() - pipe.startedAt) / 1000));
      stepDone.detail = `Đã xong trong ${stepDone.sec} giây`;
      pipe.active = false;
      emitPipeline(pipe, true);

      if (!state.cancelRequested && !limitHit) {
        const q = state.quota;
        const qText = "";
        const cacheNote = cachedCount > 0 ? ` • Tái sử dụng ${cachedCount}${hashCachedCount ? ` (${hashCachedCount} dHash)` : ""} (0 tok)` : "";
        const modeNote = fastModeUsedAny
          ? " • ⚡ Dịch Nhanh (đã nhớ hồ sơ bộ)"
          : seriesChapCount > 0 && seriesChapCount < 10
            ? ` • 🧠 Ngữ cảnh bộ ${seriesChapCount}/10 chap`
            : "";
        const warnEmptyNote = isManhwaStrict
          ? ` • Đủ ${completedPageIndices.size}/${pages.length} (trống ${manhwaEmptySet.size}, dịch bù ${manhwaRetriedSet.size}, lỗi ${manhwaFailedMap.size})`
          : failedOrEmptyCount > 0
            ? ` • ⚠ ${failedOrEmptyCount} trang bỏ qua/trống`
            : "";
        setStatus(
          `✓ Xong ${renderedCount}/${pages.length} trang (${totalBubbles} vùng chữ) trong ${stepDone.sec}s!${cacheNote}${modeNote}${warnEmptyNote}${qText}`,
          q?.isWarning || (isManhwaStrict ? manhwaFailedMap.size > 0 : failedOrEmptyCount > 0) ? "warn" : "info"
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

  function calcVisionTokens(dstW, dstH, opts = false) {
    const isBundle = typeof opts === "boolean" ? opts : Boolean(opts?.isBundle);
    const is4KomaCol = typeof opts === "object" && opts !== null ? Boolean(opts.is4KomaCol) : false;
    const isFast = typeof opts === "object" && opts !== null ? Boolean(opts.fastMode) : false;
    const tiles = Math.max(1, Math.ceil(Math.max(1, dstW) / 768) * Math.ceil(Math.max(1, dstH) / 768));
    const imageTok = tiles * 258;
    // Calibrated for real Vietnamese Gemma 4 / Flash Lite usage (~2 chars/tok + glossary + series memory + JSON output)
    const promptTok = isFast
      ? (is4KomaCol ? 540 : isBundle ? 500 : 520)
      : (is4KomaCol ? 820 : isBundle ? 760 : 780);
    const outTok = isFast
      ? (isBundle ? 600 : is4KomaCol ? 480 : 520)
      : (isBundle ? 720 : is4KomaCol ? 580 : 620);
    const overheadTok = isFast ? 90 : 140; // avg thoughtsTokens / occasional retry buffer
    return imageTok + promptTok + outTok + overheadTok;
  }

  function computeEstimate(pages, mode, quota, cacheHits = {}, settings = {}) {
    let cachedCount = 0;
    let totalEstTokens = 0;
    let slicesTotal = 0;
    let bundleCount = 0;
    const uncachedDims = [];
    for (const p of pages) {
      if (cacheHits[p.url] && Array.isArray(cacheHits[p.url].bubbles)) {
        cachedCount++;
        continue;
      }
      const img = p.img;
      const w = img.naturalWidth || img.getBoundingClientRect().width || 800;
      const h = img.naturalHeight || img.getBoundingClientRect().height || 1200;
      uncachedDims.push({ w, h });
    }
    const uncachedPages = uncachedDims.length;
    const estFast = Boolean(settings?.__fastModePreview);
    const estLocalAi = Boolean(settings?.__localAiPreview);
    const isManhwaLong =
      settings?.comicType === "manhwa" || settings?.comicType === "manhua";

    if (estLocalAi && uncachedDims.length > 0) {
      // Hybrid Local AI mode: RTX GPU detector + OCR + OpenCV inpaint -> batched text-only calls (BATCH_SIZE = 4, 0 image tokens!)
      const batchSize = 4;
      bundleCount = Math.ceil(uncachedDims.length / batchSize);
      slicesTotal = bundleCount;
      // ~1,200 text-only tokens per 4-page batch (system/context + OCR text + Vietnamese JSON output)
      totalEstTokens = bundleCount * (estFast ? 1050 : 1400);
    } else if (isManhwaLong && uncachedDims.length >= 2) {
      // Match buildCompactedManhwaBundles (dstW=400, ~0.60 gutter compaction, maxCompactH=768 STRICTLY 1 Vision tile, up to 3–4 slices!)
      const targetW = 400;
      const compactFactor = 0.60;
      let curCompactH = 0;
      let curCount = 0;
      const flushBundle = () => {
        if (!curCount) return;
        totalEstTokens += calcVisionTokens(targetW, curCompactH, { isBundle: curCount > 1, fastMode: estFast });
        slicesTotal++;
        bundleCount++;
        curCompactH = 0;
        curCount = 0;
      };
      for (const d of uncachedDims) {
        if (d.h > 2200 || d.h / Math.max(1, d.w) > 3.0) {
          flushBundle();
          const estSlices = d.h > 2800 && d.h / Math.max(1, d.w) > 3.0 ? Math.ceil(d.h / 2400) : 1;
          for (let s = 0; s < estSlices; s++) {
            const sliceH = Math.min(2400, d.h - s * 2400);
            const scale = Math.min(1, 576 / Math.max(1, d.w), 1536 / Math.max(1, sliceH));
            totalEstTokens += calcVisionTokens(d.w * scale, sliceH * scale, { fastMode: estFast });
            slicesTotal++;
            bundleCount++;
          }
          continue;
        }
        const scaledH = Math.round((d.h / Math.max(1, d.w)) * Math.min(targetW, d.w));
        const estCompactH = Math.max(12, Math.round(scaledH * compactFactor));
        if (curCount > 0 && (curCount >= 4 || curCompactH + estCompactH > 768)) {
          flushBundle();
        }
        curCompactH += estCompactH;
        curCount++;
      }
      flushBundle();
    } else {
      const is4Koma = settings?.comicType === "4koma";
      for (const d of uncachedDims) {
        if (is4Koma) {
          slicesTotal += 2;
          totalEstTokens += 2 * calcVisionTokens(420, estFast ? 960 : 1080, { is4KomaCol: true, fastMode: estFast });
          continue;
        }
        const isDoubleSpread = d.w > d.h * 1.15;
        const capW = isDoubleSpread ? 840 : estFast ? 480 : 540;
        const capH = estFast ? 720 : 768;
        const scale = Math.min(1, capW / Math.max(1, d.w), capH / Math.max(1, d.h));
        totalEstTokens += calcVisionTokens(d.w * scale, d.h * scale, { fastMode: estFast });
        slicesTotal++;
      }
    }

    // Account for background text-only memory consolidation triggered every 10 newly translated pages
    const consolidationRuns = uncachedPages >= 10 ? Math.floor(uncachedPages / 10) : 0;
    if (consolidationRuns > 0 && !estFast) {
      totalEstTokens += consolidationRuns * 1500;
      slicesTotal += consolidationRuns;
    } else if (consolidationRuns > 0 && estFast) {
      totalEstTokens += consolidationRuns * 750;
    }

    const estRpd = slicesTotal; // 1 API request (RPD) per uncached page/column/bundle + background consolidation
    const avgPerPage = uncachedPages > 0 ? Math.round(totalEstTokens / uncachedPages) : 1800;
    const avgRpdPerPage = uncachedPages > 0 ? +(estRpd / uncachedPages).toFixed(2) : 1;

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
      bundleCount,
      estRpd,
      avgRpdPerPage,
      remainingRpd,
      readyModelsCount,
      enoughRpd,
      avgPerPage,
      totalEstTokens,
      remainingQuota,
      enough,
      maxPagesFit,
      usedLocalAi: estLocalAi
    };
  }

  function showPreTranslateModal(est, recomputeEst = null, seriesInfo = null, localAiInfo = null) {
    return new Promise((resolve) => {
      const old = document.getElementById("cth-confirm-backdrop");
      if (old) old.remove();

      const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
      const backdrop = document.createElement("div");
      backdrop.id = "cth-confirm-backdrop";

      const mem = seriesInfo?.memory || null;
      const chapCount = Number(mem?.translatedChaptersCount || 0);
      let chosenFastMode = Boolean(mem?.fastModeActive);
      const localAiOnline = Boolean(localAiInfo?.online);
      const localAiDevice = String(localAiInfo?.device || "RTX GPU");
      let chosenLocalAi = state.settings.useLocalAi !== false;
      const localAiProfileMeta = {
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
      const serverProfiles = localAiInfo?.profiles && typeof localAiInfo.profiles === "object" ? localAiInfo.profiles : null;
      const rawDetectedProf = String(localAiInfo?.activeProfile || state.settings.localAiProfile || "").trim().toLowerCase();
      const detectedLocalAiProfile = localAiProfileMeta[rawDetectedProf] ? rawDetectedProf : "";

      backdrop.innerHTML = `
        <div id="cth-confirm-modal">
          <h3>📊 Dự đoán Token &amp; RPD trước khi dịch</h3>
          <div class="cth-est-card">
            <div style="margin-bottom:8px;">
              <select id="cth-cfm-type" class="cth-select" style="width:100%;margin-bottom:6px;">
                <option value="manga">Manga (Nhật)</option>
                <option value="4koma">Manga 4-koma (Yonkoma — phóng to chữ)</option>
                <option value="manhwa">Manhwa (Hàn)</option>
                <option value="manhua">Manhua (Trung)</option>
                <option value="comic">Comic (Âu Mỹ)</option>
              </select>
              <div style="display:flex;gap:4px;background:#0f172a;padding:3px;border-radius:8px;border:1px solid #334155;margin-bottom:4px;">
                <button type="button" id="cth-cfm-mode-learn" style="flex:1;border:none;border-radius:6px;padding:6px 8px;font-size:11.5px;font-weight:700;cursor:pointer;">🧠 Học ngữ cảnh</button>
                <button type="button" id="cth-cfm-mode-fast" style="flex:1;border:none;border-radius:6px;padding:6px 8px;font-size:11.5px;font-weight:700;cursor:pointer;">⚡ Dịch nhanh</button>
              </div>
              <div id="cth-cfm-mode-hint" style="font-size:10.5px;color:#94a3b8;margin-bottom:6px;"></div>
              <div style="padding:6px 8px;border-radius:8px;background:#0f172a;border:1px solid ${localAiOnline ? "#16a34a" : "#334155"};margin-bottom:6px;">
                <label id="cth-cfm-local-ai-row" style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:#e2e8f0;margin:0;cursor:pointer;">
                  <span style="display:flex;align-items:center;gap:6px;">
                    <input type="checkbox" id="cth-cfm-local-ai" style="margin:0;cursor:pointer;" />
                    <span><b>Local AI (${localAiDevice})</b> — OCR máy, gửi text lô 4 trang</span>
                  </span>
                  <span id="cth-cfm-local-ai-badge" style="font-size:10px;font-weight:700;color:${localAiOnline ? "#86efac" : "#fca5a5"};">${localAiOnline ? "● Online" : "○ Offline"}</span>
                </label>
                <div id="cth-cfm-local-ai-prof-hint" style="font-size:10px;color:#94a3b8;margin-top:4px;line-height:1.35;"></div>
              </div>
              <label id="cth-cfm-skip-color-row" style="display:flex;align-items:center;gap:6px;font-size:11px;color:#cbd5e1;margin-bottom:6px;cursor:pointer;">
                <input type="checkbox" id="cth-cfm-skip-color" style="margin:0;cursor:pointer;" />
                <span>Bỏ qua trang màu credit/Ko-fi không có bóng thoại (giữ trang màu có thoại)</span>
              </label>
              <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Thể loại (chọn nhiều, tối đa 5) — <span id="cth-cfm-genre-count" style="color:#93c5fd;"></span></div>
              <div id="cth-cfm-genres" style="display:flex;flex-wrap:wrap;gap:4px;"></div>
            </div>
            <div id="cth-cfm-summary"></div>
          </div>
          <div class="cth-est-actions">
            <button class="cth-btn cth-btn-primary" id="cth-cfm-all"></button>
            <button class="cth-btn" id="cth-cfm-single">⌖ Chuyển sang Dịch từng khung (1 RPD/khung)</button>
            <button class="cth-btn" id="cth-cfm-cancel" style="background:#334155;">Hủy</button>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);

      const typeEl = backdrop.querySelector("#cth-cfm-type");
      const modeLearnBtn = backdrop.querySelector("#cth-cfm-mode-learn");
      const modeFastBtn = backdrop.querySelector("#cth-cfm-mode-fast");
      const modeHintEl = backdrop.querySelector("#cth-cfm-mode-hint");
      const localAiEl = backdrop.querySelector("#cth-cfm-local-ai");
      const localAiProfHint = backdrop.querySelector("#cth-cfm-local-ai-prof-hint");
      const skipColorRow = backdrop.querySelector("#cth-cfm-skip-color-row");
      const skipColorEl = backdrop.querySelector("#cth-cfm-skip-color");
      const genresWrap = backdrop.querySelector("#cth-cfm-genres");
      const genreCountEl = backdrop.querySelector("#cth-cfm-genre-count");
      const summaryEl = backdrop.querySelector("#cth-cfm-summary");
      const allBtnEl = backdrop.querySelector("#cth-cfm-all");
      typeEl.value = state.settings.comicType || "manga";
      if (localAiEl) localAiEl.checked = chosenLocalAi;
      if (skipColorEl) skipColorEl.checked = state.settings.skipColorCreditInManga !== false;
      const syncSkipColorVisibility = () => {
        if (!skipColorRow) return;
        const isMangaKind = typeEl.value === "manga" || typeEl.value === "4koma";
        skipColorRow.style.display = isMangaKind ? "flex" : "none";
      };
      syncSkipColorVisibility();
      let chosenGenres = [...getSelectedGenresList(state.settings)];

      const renderEstimateSummary = (curEst) => {
        const statusHtml = curEst.enoughRpd
          ? `<span style="color:#86efac;font-weight:700;">✓ Đủ RPD hôm nay (${curEst.readyModelsCount} model sẵn sàng • tự giãn nhịp chống 429/503/400)</span>`
          : curEst.readyModelsCount === 0
            ? `<span style="color:#fca5a5;font-weight:700;">⛔ Các model đã hết RPD hôm nay — hãy đổi tài khoản hoặc chờ reset PT</span>`
            : `<span style="color:#fde68a;font-weight:700;">⚠ Thiếu RPD (cần ${fmt(curEst.estRpd)}, chỉ còn ${fmt(curEst.remainingRpd)} — dịch được ~${curEst.maxPagesFit}/${curEst.uncachedPages} trang)</span>`;
        const bundleNote = curEst.usedLocalAi
          ? ` → <b>${fmt(curEst.bundleCount)} lô text-only</b>`
          : Number(curEst.bundleCount || 0) > 0 && Number(curEst.bundleCount) < Number(curEst.uncachedPages || 0)
            ? ` → <b>${fmt(curEst.bundleCount)} lô ghép</b>`
            : "";
        const modeTag = curEst.usedLocalAi ? " (Local AI • 0 token ảnh)" : "";
        summaryEl.innerHTML = `
          <div>• <b>Toàn truyện (${curEst.totalPages} trang, ${curEst.cachedCount} cache = 0${bundleNote}):</b> ~<b>${fmt(curEst.estRpd)} RPD</b> • ~<b>${fmt(curEst.totalEstTokens)}</b> token${modeTag}</div>
          <div>• <b>Trung bình 1 trang:</b> ~${curEst.avgRpdPerPage} RPD • ~${fmt(curEst.avgPerPage)} token</div>
          <div>• <b>Dịch từng khung riêng:</b> 1 RPD • ~1.200 token / khung</div>
          <div style="margin-top:4px;">• <b>Còn lại hôm nay (PT):</b> <b>${fmt(curEst.remainingRpd)} RPD</b> (${fmt(curEst.remainingQuota)} tok)</div>
          <div style="margin-top:3px;">${statusHtml}</div>
        `;
        allBtnEl.textContent = `⚡ Dịch toàn truyện (~${fmt(curEst.estRpd)} RPD • ~${fmt(curEst.totalEstTokens)} tok)`;
      };

      const renderModeToggle = () => {
        if (chosenFastMode) {
          modeFastBtn.style.background = "#16a34a";
          modeFastBtn.style.color = "#fff";
          modeLearnBtn.style.background = "transparent";
          modeLearnBtn.style.color = "#94a3b8";
          modeHintEl.textContent = "Đang dùng: ⚡ Dịch nhanh (prompt gọn, nhịp nhanh hơn ~20-25%, dùng lại hồ sơ bộ)";
          modeHintEl.style.color = "#86efac";
        } else {
          modeLearnBtn.style.background = "#2563eb";
          modeLearnBtn.style.color = "#fff";
          modeFastBtn.style.background = "transparent";
          modeFastBtn.style.color = "#94a3b8";
          modeHintEl.textContent = `Đang dùng: 🧠 Học ngữ cảnh (chap ${chapCount}/10 — ghi nhớ nhân vật, từ điển & xưng hô)`;
          modeHintEl.style.color = "#93c5fd";
        }
      };

      const triggerRecompute = () => {
        if (typeof recomputeEst === "function") {
          renderEstimateSummary(recomputeEst(typeEl.value, chosenFastMode, chosenLocalAi && localAiOnline));
        }
      };

      const renderLocalAiProfileInfo = () => {
        if (!localAiProfHint) return;
        if (!chosenLocalAi) {
          localAiProfHint.style.display = "none";
          return;
        }
        localAiProfHint.style.display = "block";
        if (!detectedLocalAiProfile) {
          localAiProfHint.textContent = "Chưa kết nối Local AI — hãy chạy start_local_ai.bat để tự nhận diện bản đã tải.";
          localAiProfHint.style.color = "#94a3b8";
          return;
        }
        const meta = (serverProfiles && serverProfiles[detectedLocalAiProfile]) || localAiProfileMeta[detectedLocalAiProfile];
        localAiProfHint.textContent = `Bản đã tải: ${meta.label} • ${meta.vram_text} • ${meta.ram_text}`;
        localAiProfHint.style.color = localAiOnline ? "#86efac" : "#cbd5e1";
      };

      renderModeToggle();
      renderLocalAiProfileInfo();
      renderEstimateSummary(est);
      modeLearnBtn.addEventListener("click", () => {
        chosenFastMode = false;
        renderModeToggle();
        triggerRecompute();
      });
      modeFastBtn.addEventListener("click", () => {
        chosenFastMode = true;
        renderModeToggle();
        triggerRecompute();
      });
      if (localAiEl) {
        localAiEl.addEventListener("change", () => {
          chosenLocalAi = Boolean(localAiEl.checked);
          renderLocalAiProfileInfo();
          triggerRecompute();
        });
      }
      typeEl.addEventListener("change", () => {
        syncSkipColorVisibility();
        triggerRecompute();
      });

      const renderModalChips = () => {
        if (genreCountEl) genreCountEl.textContent = `${chosenGenres.length}/5`;
        genresWrap.innerHTML = "";
        for (const g of GENRE_OPTIONS) {
          const active = chosenGenres.includes(g);
          const chip = document.createElement("button");
          chip.type = "button";
          chip.textContent = active ? `✓ ${g}` : g;
          chip.style.cssText =
            `border-radius:999px;padding:3px 7px;font-size:10.5px;font-weight:600;cursor:pointer;border:1px solid ${active ? "#60a5fa" : "#334155"};background:${active ? "#1d4ed8" : "#0f172a"};color:${active ? "#fff" : "#cbd5e1"};`;
          chip.addEventListener("click", () => {
            if (chosenGenres.includes(g)) {
              if (chosenGenres.length <= 1) return;
              chosenGenres = chosenGenres.filter((x) => x !== g);
            } else {
              if (chosenGenres.length >= 5) return;
              chosenGenres = [...chosenGenres, g];
            }
            renderModalChips();
          });
          genresWrap.appendChild(chip);
        }
      };
      renderModalChips();

      const saveSelection = async () => {
        const comicType = typeEl.value;
        const selectedGenres = chosenGenres.slice(0, 5);
        const defaultGenre = selectedGenres.join(", ");
        const readingOrder = comicType === "manga" || comicType === "4koma" ? "RTL" : "LTR";
        const isManhwaKind = comicType === "manhwa" || comicType === "manhua";
        let nextLayoutMode = state.settings.layoutMode || "auto";
        if (isManhwaKind) {
          if (nextLayoutMode === "auto") nextLayoutMode = "long_strip";
        } else if (nextLayoutMode === "long_strip") {
          // Switching back to Manga/4-koma/Comic clears sticky long_strip mode from previous Manhwa sessions
          nextLayoutMode = "auto";
        }
        const skipColorCreditInManga = skipColorEl ? Boolean(skipColorEl.checked) : state.settings.skipColorCreditInManga !== false;
        const useLocalAi = localAiEl ? Boolean(localAiEl.checked) : state.settings.useLocalAi !== false;
        state.settings.comicType = comicType;
        state.settings.selectedGenres = selectedGenres;
        state.settings.defaultGenre = defaultGenre;
        state.settings.readingOrder = readingOrder;
        state.settings.layoutMode = nextLayoutMode;
        state.settings.skipColorCreditInManga = skipColorCreditInManga;
        const savedLocalProfile = detectedLocalAiProfile || state.settings.localAiProfile || "";
        state.settings.useLocalAi = useLocalAi;
        state.settings.localAiProfile = savedLocalProfile;
        if (modeSelect) modeSelect.value = nextLayoutMode;
        state.runFastMode = chosenFastMode;
        await sendBg({
          type: "SAVE_SETTINGS",
          settings: {
            comicType,
            selectedGenres,
            defaultGenre,
            readingOrder,
            layoutMode: nextLayoutMode,
            layoutModeManual: false,
            skipColorCreditInManga,
            useLocalAi,
            localAiProfile: savedLocalProfile
          }
        }).catch(() => {});
        if (seriesInfo?.seriesTitle) {
          await sendBg({
            type: "UPDATE_SERIES_META",
            seriesTitle: seriesInfo.seriesTitle,
            patch: { comicType, fastModeOverride: chosenFastMode }
          }).catch(() => {});
        }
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
        const [cacheResp, seriesInfo, localAiInfo] = await Promise.all([
          urls.length
            ? sendBg({ type: "GET_CACHED_PAGES", imageUrls: urls }).catch(() => ({ hits: {} }))
            : Promise.resolve({ hits: {} }),
          sendBg({
            type: "GET_SERIES_MEMORY",
            pageTitle: document.title,
            pageUrl: window.location.href
          }).catch(() => null),
          sendBg({ type: "CHECK_LOCAL_AI_HEALTH" }).catch(() => ({ online: false }))
        ]);
        const initFastMode = Boolean(seriesInfo?.memory?.fastModeActive);
        const initLocalAiActive = state.settings.useLocalAi !== false && Boolean(localAiInfo?.online);
        const est = computeEstimate(pages, mode, state.quota, cacheResp?.hits || {}, {
          ...state.settings,
          __fastModePreview: initFastMode,
          __localAiPreview: initLocalAiActive
        });
        const choice = await showPreTranslateModal(
          est,
          (nextType, nextFastMode, nextLocalAiActive) =>
            computeEstimate(pages, mode, state.quota, cacheResp?.hits || {}, {
              ...state.settings,
              comicType: nextType,
              __fastModePreview: Boolean(nextFastMode),
              __localAiPreview: Boolean(nextLocalAiActive)
            }),
          seriesInfo,
          localAiInfo
        );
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

    const pendingPages = pages.filter((p) => {
      const existing = state.pageRecords.get(p.img);
      return !(existing && Array.isArray(existing.bubbles) && existing.bubbles.length > 0);
    });
    if (!pendingPages.length) return;

    // Layer 1: Chapter cache (by page URL + index)
    const chapCacheResp = await sendBg({
      type: "GET_CHAPTER_CACHE",
      pageUrl: window.location.href
    }).catch(() => null);
    const chapPagesByIdx =
      chapCacheResp?.entry?.pagesByIndex && typeof chapCacheResp.entry.pagesByIndex === "object"
        ? chapCacheResp.entry.pagesByIndex
        : {};

    // Layer 2: Exact URL page cache (non-blob URLs)
    const nonBlobUrls = pendingPages.map((p) => p.url).filter((u) => u && !u.startsWith("blob:"));
    const urlCacheResp = nonBlobUrls.length
      ? await sendBg({ type: "GET_CACHED_PAGES", imageUrls: nonBlobUrls }).catch(() => ({ hits: {} }))
      : { hits: {} };
    const urlHits = urlCacheResp?.hits || {};

    let restored = 0;
    let hashRestored = 0;
    const missedForHash = [];
    const recsToBake = [];

    for (let i = 0; i < pendingPages.length; i++) {
      const p = pendingPages[i];
      // Virtualized long-strip readers (MangaFire) mount only a window of .reader-page slots,
      // so pages.indexOf(p) is the ordinal among MOUNTED pages, not the chapter page index.
      // Always read the real slot index from data-index / slotIndex when available.
      const slotElIdx = p?.img?.closest?.(".reader-page[data-index]");
      const rawSlotAttr = slotElIdx ? slotElIdx.getAttribute("data-index") : p?.slotEl?.getAttribute?.("data-index");
      const pageIdx =
        rawSlotAttr !== null && rawSlotAttr !== undefined && Number.isFinite(Number(rawSlotAttr))
          ? Number(rawSlotAttr)
          : Number.isFinite(Number(p?.slotIndex))
            ? Number(p.slotIndex)
            : pages.indexOf(p);
      const chapHitRaw = pageIdx >= 0 ? chapPagesByIdx[String(pageIdx)] : null;
      const chapHit =
        chapHitRaw &&
        (!chapHitRaw.imageUrl ||
          !p.url ||
          p.url.startsWith("blob:") ||
          chapHitRaw.imageUrl.startsWith("blob:") ||
          chapHitRaw.imageUrl === p.url)
          ? chapHitRaw
          : null;
      const urlHit = urlHits[p.url] || null;
      const hit =
        urlHit && Array.isArray(urlHit.bubbles)
          ? urlHit
          : chapHit && Array.isArray(chapHit.bubbles)
            ? chapHit
            : null;
      if (hit && hit.bubbles.length > 0) {
        const dataUrl = await getPageDataUrl(p.img, p.url).catch(() => null);
        if (!dataUrl) continue;
        const rec = ensureCanvasForPage(p.img, p.url);
        rec.bubbles = cloneBubbles(hit.bubbles);
        rec.context_summary = hit.context_summary || "";
        rec.sourceDataUrl = dataUrl;
        recsToBake.push(rec);
        restored++;
      } else {
        missedForHash.push(p);
      }
    }

    // Layer 3: Visual dHash cache for remaining pages (blob: URLs, changed CDN/mirror links)
    if (missedForHash.length > 0) {
      const hashCandidates = [];
      const queue = [...missedForHash];
      const hashWorkers = Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (queue.length > 0) {
          const p = queue.shift();
          try {
            const dataUrl = await getPageDataUrl(p.img, p.url);
            if (!dataUrl) continue;
            const im = await loadImageFromDataUrl(dataUrl);
            const { hash, aspect } = computeImageDHash(im);
            if (hash) {
              hashCandidates.push({ p, dataUrl, hash, aspect });
            }
          } catch {
            // ignore unreadable/unloaded images during passive restore
          }
        }
      });
      await Promise.all(hashWorkers);

      if (hashCandidates.length > 0) {
        const hResp = await sendBg({
          type: "GET_CACHED_BY_HASH",
          queries: hashCandidates.map((c, idx) => ({ key: String(idx), hash: c.hash, aspect: c.aspect })),
          maxDistance: 3
        }).catch(() => ({ hits: {} }));
        const hHits = hResp?.hits || {};
        for (let idx = 0; idx < hashCandidates.length; idx++) {
          const hit = hHits[String(idx)];
          if (!hit || !Array.isArray(hit.bubbles) || !hit.bubbles.length) continue;
          const cand = hashCandidates[idx];
          const rec = ensureCanvasForPage(cand.p.img, cand.p.url);
          rec.bubbles = cloneBubbles(hit.bubbles);
          rec.context_summary = hit.context_summary || "";
          rec.imageHash = cand.hash;
          rec.imageAspect = cand.aspect;
          rec.sourceDataUrl = cand.dataUrl;
          recsToBake.push(rec);
          restored++;
          hashRestored++;
        }
      }
    }

    if (recsToBake.length > 0) {
      const queue = [...recsToBake];
      const bakeWorkers = Array.from({ length: Math.min(3, queue.length) }, async () => {
        while (queue.length > 0) {
          const rec = queue.shift();
          try {
            const baked = await window.CTHRenderer.bakeTranslatedImage({
              sourceDataUrl: rec.sourceDataUrl,
              bubbles: cloneBubbles(rec.bubbles),
              settings: state.settings
            });
            revokeBakedUrl(rec);
            rec.bakedUrl = baked.bakedUrl;
          } catch {}
        }
      });
      await Promise.all(bakeWorkers);
      for (const rec of recsToBake) {
        applyBakedImage(rec);
      }
    }

    if (restored > 0) {
      const hashInfo = hashRestored > 0 ? ` (${hashRestored} qua vân tay ảnh)` : "";
      setStatus(`✓ Tự động nạp lại ${restored} trang đã dịch${hashInfo} (0 token).`);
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

      const baked = await window.CTHRenderer.bakeTranslatedImage({
        sourceDataUrl: rec.sourceDataUrl,
        bubbles: rec.bubbles,
        settings: state.settings,
        pageIndex: page.index || 1,
        usedModel: resp.finalModel || resp.usedModel || ""
      });
      if (baked?.coordDebug?.length) {
        const dbgEntry = {
          pageIndex: page.index || 1,
          pageIdx: page.index || 1,
          usedModel: resp.finalModel || resp.usedModel || "",
          model: resp.finalModel || resp.usedModel || "",
          fromCache: false,
          cacheSource: "single_select",
          imgW: Number(baked.imgW || 0),
          imgH: Number(baked.imgH || 0),
          bubbles: baked.coordDebug
        };
        try {
          if (!Array.isArray(window.__CTH_LAST_COORDS_DEBUG__)) window.__CTH_LAST_COORDS_DEBUG__ = [];
          window.__CTH_LAST_COORDS_DEBUG__.push(dbgEntry);
          while (window.__CTH_LAST_COORDS_DEBUG__.length > 15) window.__CTH_LAST_COORDS_DEBUG__.shift();
        } catch {}
        sendBg({ type: "REPORT_COORD_DEBUG", entry: dbgEntry }).catch(() => {});
      }
      revokeBakedUrl(rec);
      rec.bakedUrl = baked.bakedUrl;
      applyBakedImage(rec);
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
        `✓ Đã dịch khung (${resp.tokensUsed || 0} token) • Còn kéo khung khác hoặc bấm Esc để tắt`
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
      state.settings.layoutModeManual = modeSelect.value !== "auto";
      sendBg({
        type: "SAVE_SETTINGS",
        settings: { layoutMode: modeSelect.value, layoutModeManual: modeSelect.value !== "auto" }
      }).catch(() => {});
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

  window.addEventListener("scroll", scheduleSyncPositions, { passive: true, capture: true });
  window.addEventListener("resize", scheduleSyncPositions, { passive: true });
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
    } else if (msg.type === "CMD_GET_FAB_STATE") {
      sendResponse({ ok: true, visible: Boolean(fabEl && fabEl.style.display !== "none") });
    } else if (msg.type === "CMD_TOGGLE_FAB") {
      const isCurrentlyVisible = Boolean(fabEl && fabEl.style.display !== "none");
      if (isCurrentlyVisible) {
        stopScrollMode();
        closeInlineEditor();
        if (fabEl) fabEl.style.display = "none";
        sendResponse({ ok: true, visible: false });
      } else {
        mountFab();
        sendResponse({ ok: true, visible: true });
      }
    } else if (msg.type === "CMD_SETTINGS_UPDATED") {
      state.settings = msg.settings || state.settings;
      if (modeSelect && state.settings.layoutMode) {
        modeSelect.value = state.settings.layoutMode;
      }
      for (const rec of state.pageRecords.values()) {
        if (rec.sourceDataUrl && rec.bubbles.length) {
          window.CTHRenderer.bakeTranslatedImage({
            sourceDataUrl: rec.sourceDataUrl,
            bubbles: rec.bubbles,
            settings: state.settings
          })
            .then((baked) => {
              revokeBakedUrl(rec);
              rec.bakedUrl = baked.bakedUrl;
              applyBakedImage(rec);
            })
            .catch(() => {});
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
      // Clear stale long_strip left over from an earlier Manhwa session when reading Manga (RTL)
      const isRtlManga =
        (state.settings.comicType === "manga" || state.settings.comicType === "4koma") &&
        String(state.settings.readingOrder || "RTL").toUpperCase() === "RTL";
      if (isRtlManga && state.settings.layoutMode === "long_strip" && !state.settings.layoutModeManual) {
        state.settings.layoutMode = "auto";
        sendBg({ type: "SAVE_SETTINGS", settings: { layoutMode: "auto" } }).catch(() => {});
      }
    }
    const { pages } = window.CTHScanner.scanComicPages(
      state.settings.layoutMode || "auto",
      state.settings.readingOrder || "RTL"
    );
    // Floating overlay (#cth-fab) stays hidden by default on new tabs until explicitly opened from Hub,
    // while already-cached chapters still restore their saved translation automatically (0 token).
    if (pages.length > 0) {
      restoreCachedPagesIfAny();
    } else {
      setTimeout(() => {
        const later = window.CTHScanner.scanComicPages(
          state.settings.layoutMode || "auto",
          state.settings.readingOrder || "RTL"
        );
        if (later.pages.length > 0) {
          restoreCachedPagesIfAny();
        }
      }, 2000);
    }
  }

  init();
  window.CTHOverlayUI = { scanFullChapter, scanVisiblePageOnly, mountFab };
})();
