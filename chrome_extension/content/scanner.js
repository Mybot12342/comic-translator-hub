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
    if (w < 260 || h < 260) return false;

    const aspect = w / Math.max(1, h);
    // Reject ultra-wide ad banners or tiny strips
    if (aspect > 3.2 || aspect < 0.08) return false;

    const url = resolveImageUrl(img);
    if (!url) return false;
    const meta = `${img.className || ""} ${img.id || ""} ${img.alt || ""}`;
    if (AD_HINT_RE.test(meta) && w < 520) return false;

    return true;
  }

  function scanComicPages() {
    const allImgs = Array.from(document.querySelectorAll("img"));
    const candidates = allImgs.filter(isLikelyComicPage);

    // Sort strictly by vertical document position, then horizontal
    candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const topDiff = (ra.top + window.scrollY) - (rb.top + window.scrollY);
      if (Math.abs(topDiff) > 20) return topDiff;
      return (ra.left + window.scrollX) - (rb.left + window.scrollX);
    });

    return candidates.map((img, idx) => ({
      img,
      url: resolveImageUrl(img),
      index: idx + 1
    }));
  }

  async function triggerLazyLoadAll(onProgress) {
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

    return scanComicPages();
  }

  function findVisiblePage(pages) {
    const vh = window.innerHeight;
    let best = null;
    let bestOverlap = 0;
    for (const p of pages) {
      const r = p.img.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = p;
      }
    }
    return best || pages[0] || null;
  }

  window.CTHScanner = {
    resolveImageUrl,
    scanComicPages,
    triggerLazyLoadAll,
    findVisiblePage
  };
})();
