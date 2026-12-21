(() => {
  if (window.CTHScanner) return;

  const AD_HINT_RE = /(ads|banner|logo|avatar|icon|emoji|thumb|sponsor|promo|button|badge|comment)/i;

  function resolveImageUrl(img) {
    const attrs = [
      img.currentSrc,
      img.src,
      img.getAttribute("data-src"),
      img.getAttribute("data-original"),
      img.getAttribute("data-lazy-src"),
      img.getAttribute("data-url")
    ];
    for (const candidate of attrs) {
      if (candidate && !candidate.startsWith("data:image/gif") && !candidate.includes("loading")) {
        try {
          return new URL(candidate, window.location.href).href;
        } catch {
          return candidate;
        }
      }
    }
    return "";
  }

  function isLikelyComicPage(img) {
    if (!img || img.closest("#cth-fab, #cth-bubble-editor, nav, header, footer")) return false;
    const style = window.getComputedStyle(img);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
      return false;
    }

    const rect = img.getBoundingClientRect();
    const w = Math.max(rect.width, img.naturalWidth || 0);
    const h = Math.max(rect.height, img.naturalHeight || 0);
    if (w < 240 || h < 240) return false;

    const aspect = w / Math.max(1, h);
    // Allow tall webtoon strips (aspect down to 0.03) and wide double spreads (up to 3.4)
    if (aspect > 3.4 || aspect < 0.03) return false;

    const url = resolveImageUrl(img);
    if (!url) return false;
    const meta = `${img.className || ""} ${img.id || ""} ${img.alt || ""}`;
    if (AD_HINT_RE.test(meta) && w < 520) return false;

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

    return items.map((it, idx) => ({
      img: it.img,
      url: it.url,
      index: idx + 1
    }));
  }

  function scanComicPages(layoutMode = "auto", readingOrder = "RTL") {
    const allImgs = Array.from(document.querySelectorAll("img"));
    const candidates = allImgs.filter(isLikelyComicPage);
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
          const steps = Math.min(20, Math.max(4, Math.ceil(maxX / Math.max(600, hEl.clientWidth))));
          for (let i = 1; i <= steps; i++) {
            hEl.scrollLeft = Math.round((maxX * i) / steps);
            if (onProgress) onProgress(Math.round((i / steps) * 100));
            await new Promise((r) => setTimeout(r, 90));
          }
          hEl.scrollLeft = startX;
          await new Promise((r) => setTimeout(r, 180));
        } else if (onProgress) {
          onProgress(100);
        }
      } else if (onProgress) {
        onProgress(100);
      }
      return scanComicPages("wide_strip", readingOrder);
    }

    // Long strip: vertical scroll
    const startY = window.scrollY;
    const maxScroll = Math.max(
      0,
      Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - window.innerHeight
    );

    if (maxScroll > 100) {
      const steps = Math.min(20, Math.max(4, Math.ceil(maxScroll / Math.max(600, window.innerHeight))));
      for (let i = 1; i <= steps; i++) {
        const y = Math.round((maxScroll * i) / steps);
        window.scrollTo({ top: y, behavior: "instant" });
        if (onProgress) onProgress(Math.round((i / steps) * 100));
        await new Promise((r) => setTimeout(r, 90));
      }
      window.scrollTo({ top: startY, behavior: "instant" });
      await new Promise((r) => setTimeout(r, 180));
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
