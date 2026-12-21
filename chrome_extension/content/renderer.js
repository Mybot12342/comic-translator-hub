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

  function drawCleanSolidBubble(ctx, x, y, w, h, r, g, b, luma) {
    // Keep white manga bubbles crisp white without bleeding over black bubble outlines
    const fr = luma >= 205 ? 255 : r;
    const fg = luma >= 205 ? 255 : g;
    const fb = luma >= 205 ? 255 : b;
    ctx.save();
    // Tight inset rounded fill strictly within the text box (never destroys outer bubble border)
    const rx = Math.min(w, h) * 0.22;
    drawRoundedRect(ctx, x, y, w, h, rx);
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

  function fitTextToBox(ctx, text, spec, maxW, maxH, globalScale = 1.0, bubbleScale = 1.0, imgW = 900, isEmphasis = false) {
    // Allow larger crisp lettering for skill/action titles, compact for normal bubbles
    const capRatio = isEmphasis ? 0.044 : 0.03;
    const capMax = isEmphasis ? 44 : 34;
    const pageCap = Math.max(16, Math.min(capMax, Math.round(imgW * capRatio)));
    const areaFactor = isEmphasis ? 0.96 : 0.84;
    const areaEstimate = Math.round(Math.sqrt((maxW * maxH) / Math.max(8, text.length * 0.88)) * areaFactor);
    const startSize = Math.max(
      11,
      Math.min(pageCap, areaEstimate) * globalScale * bubbleScale
    );
    const roundedStart = Math.max(11, Math.round(startSize));
    const minSize = isEmphasis ? 11 : 8;

    let best = { size: minSize, lines: [text], lineH: Math.round(minSize * spec.lineHeightRatio) };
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

    for (const b of bubbles || []) {
      const rawText = String(b.text_vi || "").trim();
      if (!rawText || !Array.isArray(b.box_2d)) continue;

      const [ymin, xmin, ymax, xmax] = b.box_2d;
      const rawX = (xmin / 1000) * imgW;
      const rawY = (ymin / 1000) * imgH;
      const rawW = Math.max(20, ((xmax - xmin) / 1000) * imgW);
      const rawH = Math.max(18, ((ymax - ymin) / 1000) * imgH);

      const bg = sampleBorderColor(srcCtx, rawX, rawY, rawW, rawH, imgW, imgH);
      const bgType = b.bg_type || "solid_bubble";

      // Strictly respect AI's tight text box (do NOT bloat over thin oval borders or adjacent L-shaped boxes)
      const box = { x: rawX, y: rawY, w: rawW, h: rawH };

      // 1. Clean original text strictly inside the text box
      if (bgType === "action_overlay") {
        cleanActionOverlay(ctx, srcCanvas, box.x, box.y, box.w, box.h, bg);
      } else if (bgType === "narration_box") {
        ctx.save();
        drawRoundedRect(ctx, box.x, box.y, box.w, box.h, 3);
        ctx.fillStyle = `rgb(${bg.r},${bg.g},${bg.b})`;
        ctx.fill();
        ctx.restore();
      } else {
        drawCleanSolidBubble(ctx, box.x, box.y, box.w, box.h, bg.r, bg.g, bg.b, bg.luma);
      }

      // 2. Render crisp Vietnamese text strictly clipped & centered inside its own box
      const spec = pickFontSpec(b, settings);
      const displayText = spec.uppercase || b.uppercase ? rawText.toLocaleUpperCase("vi-VN") : rawText;

      const isEmphasis = b.style === "skill" || b.style === "action" || bgType === "action_overlay";
      const padX = bgType === "solid_bubble" ? Math.max(3, box.w * 0.06) : Math.max(2, box.w * 0.03);
      const padY = bgType === "solid_bubble" ? Math.max(3, box.h * 0.06) : Math.max(2, box.h * 0.03);
      const maxW = Math.max(18, box.w - padX * 2);
      const maxH = Math.max(16, box.h - padY * 2);

      const fitted = fitTextToBox(ctx, displayText, spec, maxW, maxH, globalScale, Number(b.font_scale || 1.0), imgW, isEmphasis);

      ctx.save();
      // Hard clip so text can NEVER overflow outside its speech/narration box
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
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
