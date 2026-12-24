(() => {
  if (window.CTHScanner) return;

  const AD_HINT_RE = /(ads|banner|logo|avatar|icon|emoji|thumb|sponsor|promo|button|badge|comment|cover|recommend|related|sidebar|widget)/i;

  const READER_SELECTORS = [
    ".reader-strip",
    ".reader-surface",
    ".md--pages",
    ".md--reader-pages",
    "[class*='reader-pages']",
    "#_imageList",
    ".reading-content",
    ".container-chapter-reader",
    ".chapter-content",
    ".page-chapter",
    "#readerarea",
    ".vung-doc"
  ];

  function findReaderContainer() {
    for (const sel of READER_SELECTORS) {
      const el = document.querySelector(sel);
      if (el && el.querySelectorAll("img").length > 0) {
        return el;
      }
    }
    return null;
  }

  function isLikelyComicPage(img, insideKnownReader = false) {
    if (!img || img.closest("#cth-fab, #cth-bubble-editor, nav, header, footer, aside, [class*='comment'], [class*='sidebar'], [class*='recommend']")) {
      return false;
    }
    const style = window.getComputedStyle(img);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
      return false;
    }

    const rect = img.getBoundingClientRect();
    const w = Math.max(rect.width, img.naturalWidth || 0);
    const h = Math.max(rect.height, img.naturalHeight || 0);
    const minDim = insideKnownReader ? 200 : 380;
    if (w < minDim || h < minDim) return false;

    const aspect = w / Math.max(1, h);
    if (aspect > 2.6 || aspect < 0.03) return false;

    const url = resolveImageUrl(img);
    if (!url) return false;
    const meta = `${img.className || ""} ${img.id || ""} ${img.alt || ""}`;
    if (!insideKnownReader && AD_HINT_RE.test(meta) && w < 700) return false;

    return true;
  }

  function findHorizontalScrollContainer(imgs) {
    for (const img of imgs) {
      let el = img.parentElement;
      while (el && el !== document.body && el !== document.documentElement) {
        const st = window.getComputedStyle(el);
        if (
          (st.overflowX === "auto" || st.overflowX === "scroll") &&
          el.scrollWidth > el.clientWidth + 200
        ) {
          return el;
        }
        el = el.parentElement;
      }
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 200) {
      return document.scrollingElement || document.documentElement;
    }
    return null;
  }

  function getVisiblePages(pages) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return pages.filter((p) => {
      const r = p.img.getBoundingClientRect();
      const ox = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const oy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      return ox > 40 && oy > 40;
    });
  }

  function detectLayoutMode(pages) {
    if (!pages.length) return "long_strip";
    if (pages.length === 1) return "single";

    // Check if there is a horizontal wide-strip scroll container
    const hScroll = findHorizontalScrollContainer(pages.map((p) => p.img));
    if (hScroll && pages.length >= 2) {
      // Verify pages are arranged mostly horizontally (similar Y, spread across X)
      const tops = pages.map((p) => p.img.getBoundingClientRect().top + window.scrollY);
      const spreadY = Math.max(...tops) - Math.min(...tops);
      if (spreadY < window.innerHeight * 0.6) {
        return "wide_strip";
      }
    }

    // Check Double Page: exactly 2 visible pages side by side on the same row
    const visible = getVisiblePages(pages);
    if (visible.length === 2 && pages.length <= 3) {
      const r0 = visible[0].img.getBoundingClientRect();
      const r1 = visible[1].img.getBoundingClientRect();
      const sameRow = Math.abs(r0.top - r1.top) < Math.min(r0.height, r1.height) * 0.45;
      const sideBySide = Math.abs(r0.left - r1.left) > Math.min(r0.width, r1.width) * 0.5;
      if (sameRow && sideBySide) return "double";
    }

    if (visible.length === 1 && pages.length === 1) {
      return "single";
    }

    return "long_strip";
  }

  function sortPagesForLayout(candidates, layoutMode, readingOrder = "RTL") {
    const isRTL = String(readingOrder).toUpperCase() === "RTL";
    const items = candidates.map((img) => ({
      img,
      rect: img.getBoundingClientRect(),
      url: resolveImageUrl(img)
    }));

    if (layoutMode === "wide_strip") {
      // Sort strictly horizontally: RTL reads right-to-left, LTR reads left-to-right
      items.sort((a, b) => {
        const ax = a.rect.left + window.scrollX;
        const bx = b.rect.left + window.scrollX;
        return isRTL ? bx - ax : ax - bx;
      });
    } else if (layoutMode === "double") {
      // Group by row (top), within each double spread sort RTL or LTR
      items.sort((a, b) => {
        const ay = a.rect.top + window.scrollY;
        const by = b.rect.top + window.scrollY;
        if (Math.abs(ay - by) > 120) return ay - by;
        const ax = a.rect.left + window.scrollX;
        const bx = b.rect.left + window.scrollX;
        return isRTL ? bx - ax : ax - bx;
      });
    } else {
      // Single Page / Long Strip: top to bottom, then RTL/LTR
      items.sort((a, b) => {
        const ay = a.rect.top + window.scrollY;
        const by = b.rect.top + window.scrollY;
        if (Math.abs(ay - by) > 30) return ay - by;
        const ax = a.rect.left + window.scrollX;
        const bx = b.rect.left + window.scrollX;
        return isRTL ? bx - ax : ax - bx;
      });
    }

    // Deduplicate identical resolved image URLs while preserving first appearance in reading order
    const seenUrls = new Set();
    const uniqueItems = [];
    for (const it of items) {
      if (!it.url) continue;
      if (seenUrls.has(it.url)) continue;
      seenUrls.add(it.url);
      uniqueItems.push(it);
    }

    return uniqueItems.map((it, idx) => ({
      img: it.img,
      url: it.url,
      index: idx + 1
    }));
  }

  const PLACEHOLDER_URL_RE = /(?:placeholder|blank|spacer|loading|spinner|1x1|pixel\.gif|transparent|empty)/i;

  function isPlaceholderSrc(val, img) {
    const s = String(val || "").trim();
    if (!s) return true;
    if (s.startsWith("data:image/")) return true;
    if (PLACEHOLDER_URL_RE.test(s)) return true;
    if (img && img.naturalWidth > 0 && img.naturalWidth <= 2 && (s === img.currentSrc || s === img.src)) {
      return true;
    }
    return false;
  }

  function normalizeCandidateUrl(candidate) {
    const s = String(candidate || "").trim();
    if (!s) return "";
    if (s.startsWith("blob:") || s.startsWith("data:")) return s;
    try {
      return new URL(s, window.location.href).href;
    } catch {
      return s;
    }
  }

  function resolveImageUrl(img) {
    const lazyAttrs = [
      img.getAttribute("data-src"),
      img.getAttribute("data-original"),
      img.getAttribute("data-lazy-src"),
      img.getAttribute("data-url"),
      img.getAttribute("data-cfsrc")
    ];
    const directAttrs = [img.currentSrc, img.src];
    const preferLazyFirst =
      isPlaceholderSrc(img.currentSrc, img) && isPlaceholderSrc(img.src, img);

    const ordered = preferLazyFirst
      ? [...lazyAttrs, ...directAttrs]
      : [...directAttrs, ...lazyAttrs];

    for (const candidate of ordered) {
      if (!candidate || isPlaceholderSrc(candidate, null)) continue;
      const resolved = normalizeCandidateUrl(candidate);
      if (resolved) return resolved;
    }

    // Last-resort fallback: accept non-tiny data:image (e.g. inline base64 comic page > 512 chars) if no HTTP/blob URL exists
    for (const candidate of [...lazyAttrs, ...directAttrs]) {
      const s = String(candidate || "").trim();
      if (s.startsWith("data:image/") && !s.startsWith("data:image/gif") && s.length > 512) {
        return s;
      }
    }
    return "";
  }

  function scanComicPages(layoutMode = "auto", readingOrder = "RTL") {
    const reader = findReaderContainer();
    const allImgs = Array.from((reader || document).querySelectorAll("img"));
    const candidates = allImgs.filter((img) => isLikelyComicPage(img, Boolean(reader)));
    const prelim = sortPagesForLayout(candidates, "long_strip", readingOrder);
    const resolvedMode = layoutMode === "auto" ? detectLayoutMode(prelim) : layoutMode;
    return {
      mode: resolvedMode,
      pages: sortPagesForLayout(candidates, resolvedMode, readingOrder)
    };
  }

  async function triggerLazyLoadAll(layoutMode = "auto", readingOrder = "RTL", onProgress) {
    const initial = scanComicPages(layoutMode, readingOrder);
    const mode = initial.mode;

    // Single page & Double page don't need full document scrolling
    if (mode === "single") {
      if (onProgress) onProgress(100);
      const vis = findVisiblePage(initial.pages);
      return { mode, pages: vis ? [vis] : initial.pages.slice(0, 1) };
    }

    if (mode === "double") {
      if (onProgress) onProgress(100);
      const visible = getVisiblePages(initial.pages);
      const pair = visible.length >= 2 ? visible.slice(0, 2) : initial.pages.slice(0, 2);
      return { mode, pages: pair };
    }

    if (mode === "wide_strip") {
      const hEl = findHorizontalScrollContainer(initial.pages.map((p) => p.img));
      if (hEl) {
        const startX = hEl.scrollLeft;
        const maxX = Math.max(0, hEl.scrollWidth - hEl.clientWidth);
        if (maxX > 100) {
          const steps = Math.min(40, Math.max(4, Math.ceil(maxX / Math.max(600, hEl.clientWidth))));
          for (let i = 1; i <= steps; i++) {
            hEl.scrollLeft = Math.round((maxX * i) / steps);
            if (onProgress) onProgress(Math.round((i / steps) * 100));
            await new Promise((r) => setTimeout(r, 160));
          }
          await new Promise((r) => setTimeout(r, 260));
          hEl.scrollLeft = startX;
          await new Promise((r) => setTimeout(r, 220));
        } else if (onProgress) {
          onProgress(100);
        }
      } else if (onProgress) {
        onProgress(100);
      }
      return scanComicPages("wide_strip", readingOrder);
    }

    // Virtualized long-strip reader (e.g. MangaFire: div.reader-page[data-index] mounts/unmounts <img> by viewport window!)
    const virtualSlots = Array.from(document.querySelectorAll(".reader-page[data-index]"));
    if (virtualSlots.length >= 2) {
      const startY = window.scrollY;
      const collected = new Map();
      const collectMounted = () => {
        for (const slot of virtualSlots) {
          const idxRaw = slot.getAttribute("data-index");
          const slotIdx = Number.isFinite(Number(idxRaw)) ? Number(idxRaw) : -1;
          if (slotIdx < 0) continue;
          const img = slot.querySelector("img");
          if (!img) continue;
          const url = resolveImageUrl(img);
          if (!url) continue;
          const prev = collected.get(slotIdx);
          if (!prev || prev.url !== url || !document.body.contains(prev.img)) {
            collected.set(slotIdx, {
              img,
              url,
              slotEl: slot,
              slotIndex: slotIdx,
              isVirtualized: true
            });
          }
        }
      };

      collectMounted();
      const stepStride = Math.max(4, Math.floor((window.innerHeight * 2.2) / Math.max(400, virtualSlots[0]?.getBoundingClientRect().height || 1000)));
      for (let i = 0; i < virtualSlots.length; i += stepStride) {
        const slot = virtualSlots[i];
        if (!collected.has(Number(slot.getAttribute("data-index")))) {
          slot.scrollIntoView({ behavior: "instant", block: "center" });
          await new Promise((r) => setTimeout(r, 140));
          collectMounted();
          if (onProgress) onProgress(Math.round(((i + 1) / virtualSlots.length) * 100));
        }
      }
      // Second targeted pass for any slots that hadn't mounted an <img> yet
      for (const slot of virtualSlots) {
        const slotIdx = Number(slot.getAttribute("data-index"));
        if (!collected.has(slotIdx)) {
          slot.scrollIntoView({ behavior: "instant", block: "center" });
          for (let tries = 0; tries < 5; tries++) {
            await new Promise((r) => setTimeout(r, 120));
            collectMounted();
            if (collected.has(slotIdx)) break;
          }
        }
      }
      if (onProgress) onProgress(100);
      window.scrollTo({ top: startY, behavior: "instant" });
      await new Promise((r) => setTimeout(r, 180));
      collectMounted();

      if (collected.size > 0) {
        const orderedPages = Array.from(collected.values())
          .sort((a, b) => a.slotIndex - b.slotIndex)
          .map((it, idx) => ({
            img: it.img,
            url: it.url,
            index: idx + 1,
            slotEl: it.slotEl,
            slotIndex: it.slotIndex,
            isVirtualized: true
          }));
        return { mode: "long_strip", pages: orderedPages };
      }
    }

    // Long strip: vertical scroll
    const startY = window.scrollY;
    const maxScroll = Math.max(
      0,
      Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - window.innerHeight
    );

    if (maxScroll > 100) {
      const steps = Math.min(40, Math.max(4, Math.ceil(maxScroll / Math.max(600, window.innerHeight))));
      for (let i = 1; i <= steps; i++) {
        const y = Math.round((maxScroll * i) / steps);
        window.scrollTo({ top: y, behavior: "instant" });
        if (onProgress) onProgress(Math.round((i / steps) * 100));
        await new Promise((r) => setTimeout(r, 160));
      }
      await new Promise((r) => setTimeout(r, 260));
      window.scrollTo({ top: startY, behavior: "instant" });
      await new Promise((r) => setTimeout(r, 220));
    } else if (onProgress) {
      onProgress(100);
    }

    return scanComicPages("long_strip", readingOrder);
  }

  function findVisiblePage(pages) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let best = null;
    let bestArea = 0;
    for (const p of pages) {
      const r = p.img.getBoundingClientRect();
      const ox = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const oy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const area = ox * oy;
      if (area > bestArea) {
        bestArea = area;
        best = p;
      }
    }
    return best || pages[0] || null;
  }

  window.CTHScanner = {
    resolveImageUrl,
    scanComicPages,
    triggerLazyLoadAll,
    findVisiblePage,
    detectLayoutMode
  };
})();
