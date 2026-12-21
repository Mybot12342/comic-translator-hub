(() => {
  if (window.CTHRenderer) return;

  let fontsLoaded = false;
  let loadedCustomFontUrl = "";
  let customFontActive = false;

  async function ensureFontsLoaded(settings = {}) {
    if (!fontsLoaded) {
      const specs = [
        { name: "ComicSkill", file: "assets/fonts/ComicSkill.ttf", weight: "700", style: "italic" },
        { name: "ComicAction", file: "assets/fonts/ComicAction.ttf", weight: "800", style: "italic" },
        { name: "ComicDialogue", file: "assets/fonts/ComicDialogue.ttf", weight: "700", style: "normal" }
      ];
      await Promise.all(
        specs.map(async (f) => {
          try {
            const url = chrome.runtime.getURL(f.file);
            const face = new FontFace(f.name, `url("${url}")`, {
              weight: f.weight,
              style: f.style
            });
            const loaded = await face.load();
            document.fonts.add(loaded);
          } catch (e) {
            console.warn("[CTH] Không tải được font:", f.name, e);
          }
        })
      );
      fontsLoaded = true;
    }

    if (settings.customFontDataUrl && settings.customFontDataUrl !== loadedCustomFontUrl) {
      try {
        const face = new FontFace("ComicCustom", `url("${settings.customFontDataUrl}")`);
        const loaded = await face.load();
        document.fonts.add(loaded);
        loadedCustomFontUrl = settings.customFontDataUrl;
        customFontActive = true;
      } catch (e) {
        console.warn("[CTH] Không nạp được font tùy chỉnh:", e);
        customFontActive = false;
      }
    } else if (!settings.customFontDataUrl) {
      customFontActive = false;
      loadedCustomFontUrl = "";
    }
  }

  function loadHtmlImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = (e) => reject(e);
      im.src = dataUrl;
    });
  }

  function sampleBorderColor(srcCtx, x, y, w, h, imgW, imgH) {
    const sx = Math.max(0, Math.floor(x));
    const sy = Math.max(0, Math.floor(y));
    const sw = Math.max(1, Math.min(imgW - sx, Math.ceil(w)));
    const sh = Math.max(1, Math.min(imgH - sy, Math.ceil(h)));
    const data = srcCtx.getImageData(sx, sy, sw, sh).data;

    const rs = [];
    const gs = [];
    const bs = [];
    const pushPixel = (px, py) => {
      const idx = (py * sw + px) * 4;
      rs.push(data[idx]);
      gs.push(data[idx + 1]);
      bs.push(data[idx + 2]);
    };

    const stepX = Math.max(1, Math.floor(sw / 20));
    const stepY = Math.max(1, Math.floor(sh / 20));
    for (let px = 0; px < sw; px += stepX) {
      pushPixel(px, 0);
      pushPixel(px, sh - 1);
    }
    for (let py = 0; py < sh; py += stepY) {
      pushPixel(0, py);
      pushPixel(sw - 1, py);
    }

    const median = (arr) => {
      arr.sort((a, b) => a - b);
      return arr[Math.floor(arr.length / 2)] ?? 255;
    };
    const r = median(rs);
    const g = median(gs);
    const b = median(bs);
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    return { r, g, b, luma };
  }

  /**
   * Expand the AI box slightly in all 4 directions, stopping just before a solid dark bubble outline,
   * so leftover letters at the left/right edges (like "TI.. / N..") are 100% erased without clipping the border.
   */
  function expandBubbleBounds(srcData, imgW, imgH, x, y, w, h, bg) {
    // Only apply dark-border expansion for light solid bubbles
    if (bg.luma < 165) {
      return { x, y, w, h };
    }

    const lumAt = (px, py) => {
      const ix = Math.max(0, Math.min(imgW - 1, Math.floor(px)));
      const iy = Math.max(0, Math.min(imgH - 1, Math.floor(py)));
      const i = (iy * imgW + ix) * 4;
      return 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
    };

    const colIsMostlyDark = (px, y1, y2) => {
      let dark = 0;
      let total = 0;
      const step = Math.max(1, Math.floor((y2 - y1) / 18));
      for (let py = y1; py <= y2; py += step) {
        total++;
        if (lumAt(px, py) < 95) dark++;
      }
      // Require continuous line (>78% dark) so thick letter stems inside the bubble don't stop expansion
      return total > 0 && dark / total > 0.78;
    };

    const rowIsMostlyDark = (py, x1, x2) => {
      let dark = 0;
      let total = 0;
      const step = Math.max(1, Math.floor((x2 - x1) / 18));
      for (let px = x1; px <= x2; px += step) {
        total++;
        if (lumAt(px, py) < 95) dark++;
      }
      return total > 0 && dark / total > 0.78;
    };

    const maxPadX = Math.max(8, Math.round(w * 0.16));
    const maxPadY = Math.max(6, Math.round(h * 0.12));

    let x1 = Math.max(0, Math.floor(x));
    let x2 = Math.min(imgW - 1, Math.ceil(x + w));
    let y1 = Math.max(0, Math.floor(y));
    let y2 = Math.min(imgH - 1, Math.ceil(y + h));

    const limitX1 = Math.max(0, x1 - maxPadX);
    const limitX2 = Math.min(imgW - 1, x2 + maxPadX);
    const limitY1 = Math.max(0, y1 - maxPadY);
    const limitY2 = Math.min(imgH - 1, y2 + maxPadY);

    while (x1 > limitX1 && !colIsMostlyDark(x1 - 2, y1 + 2, y2 - 2)) x1--;
    while (x2 < limitX2 && !colIsMostlyDark(x2 + 2, y1 + 2, y2 - 2)) x2++;
    while (y1 > limitY1 && !rowIsMostlyDark(y1 - 2, x1 + 2, x2 - 2)) y1--;
    while (y2 < limitY2 && !rowIsMostlyDark(y2 + 2, x1 + 2, x2 - 2)) y2++;

    // Keep a tiny 2px safety margin away from the detected black border
    const safeX1 = Math.min(x1 + 2, x);
    const safeX2 = Math.max(x2 - 2, x + w);
    const safeY1 = Math.min(y1 + 2, y);
    const safeY2 = Math.max(y2 - 2, y + h);

    return {
      x: safeX1,
      y: safeY1,
      w: Math.max(20, safeX2 - safeX1),
      h: Math.max(18, safeY2 - safeY1)
    };
  }

  function drawRoundedRect(ctx, x, y, w, h, radius) {
    const r = Math.min(radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawEllipseBubble(ctx, x, y, w, h) {
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    ctx.closePath();
  }

  function drawCleanSolidBubble(ctx, x, y, w, h, r, g, b, luma, useEllipse = false) {
    // Keep white manga bubbles crisp white without bleeding over black bubble outlines
    const fr = luma >= 205 ? 255 : r;
    const fg = luma >= 205 ? 255 : g;
    const fb = luma >= 205 ? 255 : b;
    ctx.save();
    if (useEllipse) {
      drawEllipseBubble(ctx, x, y, w, h);
    } else {
      const rx = Math.min(w, h) * 0.22;
      drawRoundedRect(ctx, x, y, w, h, rx);
    }
    ctx.fillStyle = `rgb(${fr},${fg},${fb})`;
    ctx.fill();
    ctx.restore();
  }

  function cleanActionOverlay(ctx, srcCanvas, x, y, w, h, bg) {
    // Tight, subtle cleanup so speedlines/artwork stay crisp instead of a giant white smudge
    const pad = Math.max(2, Math.round(Math.min(w, h) * 0.04));
    const rx = Math.max(0, x - pad);
    const ry = Math.max(0, y - pad);
    const rw = Math.min(srcCanvas.width - rx, w + pad * 2);
    const rh = Math.min(srcCanvas.height - ry, h + pad * 2);

    ctx.save();
    drawRoundedRect(ctx, rx, ry, rw, rh, Math.min(rw, rh) * 0.22);
    ctx.clip();
    ctx.filter = "blur(5px)";
    ctx.globalAlpha = 0.72;
    ctx.drawImage(srcCanvas, rx, ry, rw, rh, rx, ry, rw, rh);
    ctx.filter = "none";

    // Soft core tint only where the text sits
    const cx = x + w / 2;
    const cy = y + h / 2;
    const fillTone = bg.luma >= 120 ? [252, 252, 252] : [18, 18, 22];
    ctx.globalAlpha = 1;
    ctx.translate(cx, cy);
    ctx.scale(w * 0.56, h * 0.56);
    const grad = ctx.createRadialGradient(0, 0, 0.2, 0, 0, 1.0);
    grad.addColorStop(0, `rgba(${fillTone[0]},${fillTone[1]},${fillTone[2]},0.62)`);
    grad.addColorStop(0.7, `rgba(${fillTone[0]},${fillTone[1]},${fillTone[2]},0.34)`);
    grad.addColorStop(1, `rgba(${fillTone[0]},${fillTone[1]},${fillTone[2]},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function pickFontSpec(bubble, settings) {
    const style = bubble.style || "dialogue";
    const target = settings.customFontTarget || "dialogue";
    if (customFontActive && (target === "all" || target === style)) {
      return {
        family: '"ComicCustom", "ComicDialogue", sans-serif',
        weight: style === "action" ? "800" : "700",
        italic: style === "action" || style === "skill",
        lineHeightRatio: style === "action" ? 1.08 : 1.18,
        uppercase: style === "action" || style === "dialogue"
      };
    }

    if (style === "skill") {
      return {
        family: '"ComicSkill", "Georgia", serif',
        weight: "700",
        italic: true,
        lineHeightRatio: 1.14,
        uppercase: false
      };
    }
    if (style === "action") {
      return {
        family: '"ComicAction", "Impact", sans-serif',
        weight: "800",
        italic: true,
        lineHeightRatio: 1.06,
        uppercase: true
      };
    }
    if (style === "narration") {
      return {
        family: '"ComicDialogue", "Segoe UI", sans-serif',
        weight: "700",
        italic: false,
        lineHeightRatio: 1.2,
        uppercase: false
      };
    }
    // Dialogue: bold rounded hand-lettered uppercase comic font (matches reference image 1)
    return {
      family: '"ComicDialogue", "Segoe UI", sans-serif',
      weight: "700",
      italic: false,
      lineHeightRatio: 1.16,
      uppercase: true
    };
  }

  function makeFontString(spec, sizePx) {
    return `${spec.italic ? "italic " : ""}${spec.weight} ${sizePx}px ${spec.family}`;
  }

  function wrapLines(ctx, text, maxWidth) {
    const paragraphs = String(text || "").split(/\r?\n/);
    const lines = [];

    for (const para of paragraphs) {
      const words = para.trim().split(/\s+/).filter(Boolean);
      if (words.length === 0) continue;

      let line = words[0];
      for (let i = 1; i < words.length; i++) {
        const test = `${line} ${words[i]}`;
        if (ctx.measureText(test).width <= maxWidth) {
          line = test;
        } else {
          lines.push(line);
          line = words[i];
        }
      }
      lines.push(line);
    }
    return lines.length ? lines : [text];
  }

  function wrapLinesBalanced(ctx, text, maxWidth) {
    const rawLines = wrapLines(ctx, text, maxWidth);
    if (rawLines.length <= 1) return rawLines;
    // If last line is a tiny orphan word (e.g. "EM...") while earlier lines are wide, re-wrap tighter
    const widths = rawLines.map((ln) => ctx.measureText(ln).width);
    const maxW = Math.max(...widths);
    const lastW = widths[widths.length - 1];
    if (lastW < maxW * 0.42 && rawLines.length >= 2) {
      const targetW = Math.max(maxW * 0.72, maxWidth * 0.68);
      const balanced = wrapLines(ctx, text, targetW);
      if (balanced.length <= rawLines.length + 1) {
        return balanced;
      }
    }
    return rawLines;
  }

  /**
   * Measure ratio of bright white pixels inside a rectangle (used to detect if AI's box missed a manga bubble).
   */
  function whiteRatioInRect(srcData, imgW, imgH, x, y, w, h) {
    const x1 = Math.max(0, Math.floor(x));
    const y1 = Math.max(0, Math.floor(y));
    const x2 = Math.min(imgW - 1, Math.ceil(x + w));
    const y2 = Math.min(imgH - 1, Math.ceil(y + h));
    const stepX = Math.max(1, Math.floor((x2 - x1) / 14));
    const stepY = Math.max(1, Math.floor((y2 - y1) / 14));
    let white = 0;
    let total = 0;
    for (let py = y1; py <= y2; py += stepY) {
      for (let px = x1; px <= x2; px += stepX) {
        const i = (py * imgW + px) * 4;
        const luma = 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
        total++;
        if (luma >= 218) white++;
      }
    }
    return total > 0 ? white / total : 0;
  }

  /**
   * If AI's box_2d drifted slightly off a white speech bubble (e.g. landed on hair/eye next to the bubble),
   * search nearby offsets for the closest bright white region of matching size, then snap inside its dark outline.
   */
  function snapBoxToWhiteBubble(srcData, imgW, imgH, rawX, rawY, rawW, rawH) {
    const baseRatio = whiteRatioInRect(srcData, imgW, imgH, rawX, rawY, rawW, rawH);

    // If the box sits mostly on dark/grey artwork (<18% white), it's likely floating thought/narration text
    // with NO closed white bubble — NEVER drag it across the panel to a bright sky! Keep it in place as overlay.
    if (baseRatio < 0.18) {
      return { x: rawX, y: rawY, w: rawW, h: rawH, forceOverlay: true };
    }

    let bestX = rawX;
    let bestY = rawY;
    let bestScore = baseRatio;

    // Only apply a tight nudge (<= 0.45x width) when slightly off a white speech bubble
    if (baseRatio < 0.45) {
      const maxDx = Math.min(imgW * 0.14, Math.max(rawW * 0.45, 36));
      const maxDy = Math.min(imgH * 0.08, Math.max(rawH * 0.3, 24));
      const stepX = Math.max(8, Math.round(rawW * 0.18));
      const stepY = Math.max(8, Math.round(rawH * 0.15));

      for (let dy = -maxDy; dy <= maxDy; dy += stepY) {
        for (let dx = -maxDx; dx <= maxDx; dx += stepX) {
          if (dx === 0 && dy === 0) continue;
          const cx = Math.max(0, Math.min(imgW - rawW, rawX + dx));
          const cy = Math.max(0, Math.min(imgH - rawH, rawY + dy));
          const ratio = whiteRatioInRect(srcData, imgW, imgH, cx, cy, rawW, rawH);
          const distPenalty = (Math.hypot(dx, dy) / Math.max(1, maxDx + maxDy)) * 0.14;
          const score = ratio - distPenalty;
          if (ratio >= 0.72 && score > bestScore) {
            bestScore = score;
            bestX = cx;
            bestY = cy;
          }
        }
      }
    }

    // Refine edges tightly so adjacent bubbles never bloat into each other
    if (bestScore >= 0.52) {
      const bg = { r: 255, g: 255, b: 255, luma: 255 };
      const expanded = expandBubbleBounds(srcData, imgW, imgH, bestX, bestY, rawW, rawH, bg);
      if (
        expanded.w <= rawW * 1.18 &&
        expanded.h <= rawH * 1.15 &&
        whiteRatioInRect(srcData, imgW, imgH, expanded.x, expanded.y, expanded.w, expanded.h) >= 0.58
      ) {
        return expanded;
      }
    }
    return { x: bestX, y: bestY, w: rawW, h: rawH, forceOverlay: false };
  }

  function expandBoxByPercent(box, pct, imgW, imgH) {
    const padX = box.w * (pct / 2);
    const padY = box.h * (pct / 2);
    const x1 = Math.max(0, box.x - padX);
    const y1 = Math.max(0, box.y - padY);
    const x2 = Math.min(imgW, box.x + box.w + padX);
    const y2 = Math.min(imgH, box.y + box.h + padY);
    return { x: x1, y: y1, w: Math.max(20, x2 - x1), h: Math.max(18, y2 - y1) };
  }

  /**
   * Safety net: if AI accidentally merged a wide 2-lobe linked bubble into 1 wide box with a long sentence,
   * split it into 2 side-by-side boxes in reading order so each lobe gets a clean half of the dialogue.
   */
  function splitMergedBubbleIfNeeded(box, text, bgType, readingOrder = "RTL") {
    if (bgType !== "solid_bubble") return [{ box, text }];
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    if (box.w <= box.h * 1.15 || words.length < 8) return [{ box, text }];

    // Prefer splitting right after punctuation near the middle of the sentence
    const midIdx = Math.floor(words.length / 2);
    let splitAt = midIdx;
    let bestDist = Infinity;
    for (let i = 2; i <= words.length - 3; i++) {
      if (/[,.;:!?…]$/.test(words[i])) {
        const d = Math.abs(i + 1 - midIdx);
        if (d < bestDist && d <= Math.max(3, Math.floor(words.length * 0.25))) {
          bestDist = d;
          splitAt = i + 1;
        }
      }
    }
    const firstText = words.slice(0, splitAt).join(" ").trim();
    const secondText = words.slice(splitAt).join(" ").trim();
    if (!firstText || !secondText) return [{ box, text }];

    const halfGap = 3;
    const midX = box.x + box.w / 2;
    const leftBox = { x: box.x, y: box.y, w: Math.max(24, midX - halfGap - box.x), h: box.h };
    const rightBox = { x: midX + halfGap, y: box.y, w: Math.max(24, box.x + box.w - (midX + halfGap)), h: box.h };

    return String(readingOrder).toUpperCase() === "RTL"
      ? [
          { box: rightBox, text: firstText },
          { box: leftBox, text: secondText }
        ]
      : [
          { box: leftBox, text: firstText },
          { box: rightBox, text: secondText }
        ];
  }

  /**
   * Resolve overlapping/touching boxes before rendering so bubbles never eat into each other.
   */
  function deoverlapBoxes(items) {
    const gap = 3;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i].box;
        const b = items[j].box;
        const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (ox <= 0 || oy <= 0) continue;

        const acx = a.x + a.w / 2;
        const acy = a.y + a.h / 2;
        const bcx = b.x + b.w / 2;
        const bcy = b.y + b.h / 2;

        // Split along whichever axis has the smaller overlap fraction
        const fracX = ox / Math.max(1, Math.min(a.w, b.w));
        const fracY = oy / Math.max(1, Math.min(a.h, b.h));
        if (fracX <= fracY) {
          const left = acx <= bcx ? a : b;
          const right = acx <= bcx ? b : a;
          const mid = (left.x + left.w + right.x) / 2;
          const newLeftW = Math.max(24, mid - gap - left.x);
          const newRightX = Math.min(right.x + right.w - 24, mid + gap);
          left.w = newLeftW;
          right.w = Math.max(24, right.x + right.w - newRightX);
          right.x = newRightX;
        } else {
          const top = acy <= bcy ? a : b;
          const bot = acy <= bcy ? b : a;
          const mid = (top.y + top.h + bot.y) / 2;
          const newTopH = Math.max(20, mid - gap - top.y);
          const newBotY = Math.min(bot.y + bot.h - 20, mid + gap);
          top.h = newTopH;
          bot.h = Math.max(20, bot.y + bot.h - newBotY);
          bot.y = newBotY;
        }
      }
    }
  }

  function fitTextToBox(ctx, text, spec, maxW, maxH, globalScale = 1.0, bubbleScale = 1.0, imgW = 900, isEmphasis = false) {
    // Generous readable comic lettering: always pick the largest crisp font that fits cleanly in the bubble
    const capRatio = isEmphasis ? 0.052 : 0.038;
    const capMax = isEmphasis ? 48 : 38;
    const pageCap = Math.max(18, Math.min(capMax, Math.round(imgW * capRatio)));
    const areaFactor = isEmphasis ? 1.04 : 0.94;
    const areaEstimate = Math.round(Math.sqrt((maxW * maxH) / Math.max(6, text.length * 0.78)) * areaFactor);
    const startSize = Math.max(
      14,
      Math.max(Math.min(pageCap, areaEstimate * 1.15), Math.min(pageCap, areaEstimate)) * globalScale * bubbleScale
    );
    const roundedStart = Math.min(capMax, Math.max(14, Math.round(startSize)));
    const minSize = isEmphasis ? 13 : 11;

    let best = { size: minSize, lines: wrapLinesBalanced(ctx, text, maxW), lineH: Math.round(minSize * spec.lineHeightRatio) };
    for (let size = roundedStart; size >= minSize; size--) {
      ctx.font = makeFontString(spec, size);
      const lines = wrapLinesBalanced(ctx, text, maxW);
      const lineH = size * spec.lineHeightRatio;
      const totalH = lines.length * lineH;
      const widest = lines.reduce((m, ln) => Math.max(m, ctx.measureText(ln).width), 0);
      best = { size, lines, lineH };
      if (totalH <= maxH && widest <= maxW) {
        return best;
      }
    }
    return best;
  }

  async function renderOverlayForPage({ canvas, sourceDataUrl, bubbles, settings }) {
    await ensureFontsLoaded(settings);
    const img = await loadHtmlImage(sourceDataUrl);
    const imgW = img.naturalWidth || img.width;
    const imgH = img.naturalHeight || img.height;

    // Offscreen source canvas at original resolution for pixel sampling
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = imgW;
    srcCanvas.height = imgH;
    const srcCtx = srcCanvas.getContext("2d", { willReadFrequently: true });
    srcCtx.drawImage(img, 0, 0, imgW, imgH);
    const srcImgData = srcCtx.getImageData(0, 0, imgW, imgH).data;

    // HiDPI crisp canvas scaling (makes Vietnamese text razor-sharp even on low-res scans)
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const renderScale = imgW < 900 ? Math.min(2.2, Math.max(1.5, dpr)) : Math.min(1.5, dpr);
    const maxDim = 8192;
    const safeScale = Math.min(renderScale, maxDim / Math.max(imgW, imgH));

    canvas.width = Math.round(imgW * safeScale);
    canvas.height = Math.round(imgH * safeScale);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(safeScale, 0, 0, safeScale, 0, 0);
    ctx.clearRect(0, 0, imgW, imgH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const globalScale = Number(settings.fontScale || 1.0);
    const isManga = (settings.comicType || "manga") === "manga";
    const readingOrder = settings.readingOrder || "RTL";
    const items = [];

    for (const b of bubbles || []) {
      const rawText = String(b.text_vi || "").trim();
      if (!rawText || !Array.isArray(b.box_2d)) continue;

      const [ymin, xmin, ymax, xmax] = b.box_2d;
      const rawX = (xmin / 1000) * imgW;
      const rawY = (ymin / 1000) * imgH;
      const rawW = Math.max(20, ((xmax - xmin) / 1000) * imgW);
      const rawH = Math.max(18, ((ymax - ymin) / 1000) * imgH);

      let bgType = b.bg_type || "solid_bubble";

      // Auto-snap solid manga bubbles only slightly if drifted; keep dark-background thought text in place!
      let box =
        bgType === "solid_bubble"
          ? snapBoxToWhiteBubble(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH)
          : { x: rawX, y: rawY, w: rawW, h: rawH };

      if (box.forceOverlay) {
        bgType = "action_overlay";
      }

      // Expand manga solid bubbles by ~12% (+6% each side) so original English letters never peek out at edges
      if (isManga && bgType === "solid_bubble") {
        box = expandBoxByPercent(box, 0.12, imgW, imgH);
      }

      const bg = sampleBorderColor(srcCtx, box.x, box.y, box.w, box.h, imgW, imgH);
      const parts = splitMergedBubbleIfNeeded(box, rawText, bgType, readingOrder);
      for (const part of parts) {
        items.push({ b, rawText: part.text, bgType, box: part.box, bg });
      }
    }

    // Resolve overlapping/touching boxes before drawing so bubbles never eat into each other
    deoverlapBoxes(items);

    // PASS 1: Draw ALL bubble cleanup backgrounds first
    for (const { bgType, box, bg } of items) {
      if (bgType === "action_overlay") {
        cleanActionOverlay(ctx, srcCanvas, box.x, box.y, box.w, box.h, bg);
      } else if (bgType === "narration_box") {
        ctx.save();
        drawRoundedRect(ctx, box.x, box.y, box.w, box.h, 3);
        ctx.fillStyle = `rgb(${bg.r},${bg.g},${bg.b})`;
        ctx.fill();
        ctx.restore();
      } else {
        drawCleanSolidBubble(ctx, box.x, box.y, box.w, box.h, bg.r, bg.g, bg.b, bg.luma, isManga);
      }
    }

    // PASS 2: Render ALL Vietnamese text on top (backgrounds can NEVER erase neighboring text)
    for (const { b, rawText, bgType, box, bg } of items) {
      const spec = pickFontSpec(b, settings);
      const displayText = spec.uppercase || b.uppercase ? rawText.toLocaleUpperCase("vi-VN") : rawText;

      const isEmphasis = b.style === "skill" || b.style === "action" || bgType === "action_overlay";
      const isOvalManga = isManga && bgType === "solid_bubble";
      // Extra inner padding inside oval manga bubbles prevents top/bottom corner clipping (e.g. "NHƯNG" -> "HƯNG")
      const padX = isOvalManga
        ? Math.max(4, box.w * 0.14)
        : bgType === "solid_bubble"
          ? Math.max(2, box.w * 0.04)
          : Math.max(2, box.w * 0.025);
      const padY = isOvalManga
        ? Math.max(4, box.h * 0.11)
        : bgType === "solid_bubble"
          ? Math.max(2, box.h * 0.04)
          : Math.max(2, box.h * 0.025);
      const maxW = Math.max(20, box.w - padX * 2);
      const maxH = Math.max(18, box.h - padY * 2);

      const fitted = fitTextToBox(ctx, displayText, spec, maxW, maxH, globalScale, Number(b.font_scale || 1.0), imgW, isEmphasis);

      ctx.save();
      // Hard clip matching bubble shape so text NEVER overflows outside oval manga bubbles or boxes
      if (isManga && bgType === "solid_bubble") {
        drawEllipseBubble(ctx, box.x, box.y, box.w, box.h);
      } else {
        ctx.beginPath();
        ctx.rect(box.x, box.y, box.w, box.h);
      }
      ctx.clip();

      ctx.font = makeFontString(spec, fitted.size);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;

      const isLightBg = bg.luma >= 120;
      const fillColor = isLightBg ? "#0A0A0A" : "#FFFFFF";
      const strokeColor = isLightBg ? "#FFFFFF" : "#0A0D14";

      const totalH = fitted.lines.length * fitted.lineH;
      let curY = box.y + (box.h - totalH) / 2 + fitted.lineH / 2;
      const cx = Math.round(box.x + box.w / 2);

      for (const line of fitted.lines) {
        const ly = Math.round(curY);
        if (b.style === "action" || bgType === "action_overlay" || b.style === "skill") {
          ctx.lineWidth = Math.max(4, fitted.size * 0.24);
          ctx.strokeStyle = strokeColor;
          ctx.strokeText(line, cx, ly);
        } else {
          // Subtle crisp halo keeps dialogue legible even over lightly shaded bubbles
          ctx.lineWidth = Math.max(2, fitted.size * 0.12);
          ctx.strokeStyle = strokeColor;
          ctx.strokeText(line, cx, ly);
        }

        ctx.fillStyle = fillColor;
        ctx.fillText(line, cx, ly);
        curY += fitted.lineH;
      }
      ctx.restore();
    }
  }

  window.CTHRenderer = {
    ensureFontsLoaded,
    renderOverlayForPage
  };
})();
