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
        { name: "ComicDialogue", file: "assets/fonts/ComicDialogue.ttf", weight: "400", style: "normal" }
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

  function drawFeatheredEllipse(ctx, cx, cy, rx, ry, r, g, b) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    const grad = ctx.createRadialGradient(0, 0, 0.78, 0, 0, 1.0);
    grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
    grad.addColorStop(0.88, `rgba(${r},${g},${b},0.98)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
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

  function cleanActionOverlay(ctx, srcCanvas, x, y, w, h, bg) {
    // Softly mask original text strokes using a heavily blurred local stamp + translucent glow
    // so speed lines / artwork around the text remain natural instead of a harsh white block.
    const pad = Math.max(4, Math.round(Math.min(w, h) * 0.08));
    const rx = Math.max(0, x - pad);
    const ry = Math.max(0, y - pad);
    const rw = Math.min(srcCanvas.width - rx, w + pad * 2);
    const rh = Math.min(srcCanvas.height - ry, h + pad * 2);

    ctx.save();
    drawRoundedRect(ctx, rx, ry, rw, rh, Math.min(rw, rh) * 0.25);
    ctx.clip();
    ctx.filter = "blur(9px)";
    ctx.drawImage(srcCanvas, rx, ry, rw, rh, rx, ry, rw, rh);
    ctx.filter = "none";

    // Soft radial blend matching the sampled background tone so old ink disappears cleanly
    const cx = x + w / 2;
    const cy = y + h / 2;
    const fillTone = bg.luma >= 115 ? [252, 252, 252] : [20, 20, 24];
    ctx.translate(cx, cy);
    ctx.scale(w * 0.62, h * 0.62);
    const grad = ctx.createRadialGradient(0, 0, 0.2, 0, 0, 1.0);
    grad.addColorStop(0, `rgba(${fillTone[0]},${fillTone[1]},${fillTone[2]},0.86)`);
    grad.addColorStop(0.75, `rgba(${fillTone[0]},${fillTone[1]},${fillTone[2]},0.62)`);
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
        weight: style === "action" ? "800" : style === "skill" ? "700" : "500",
        italic: style === "action" || style === "skill",
        lineHeightRatio: style === "action" ? 1.06 : 1.18
      };
    }

    if (style === "skill") {
      // Matches Images 1 & 5: sharp calligraphic fantasy serif italic
      return {
        family: '"ComicSkill", "Georgia", serif',
        weight: "700",
        italic: true,
        lineHeightRatio: 1.12
      };
    }
    if (style === "action") {
      // Matches Images 2, 3, 4: bold condensed italic uppercase comic shout
      return {
        family: '"ComicAction", "Impact", sans-serif',
        weight: "800",
        italic: true,
        lineHeightRatio: 1.05
      };
    }
    if (style === "narration") {
      return {
        family: '"ComicDialogue", "Segoe UI", sans-serif',
        weight: "600",
        italic: false,
        lineHeightRatio: 1.2
      };
    }
    return {
      family: '"ComicDialogue", "Segoe UI", sans-serif',
      weight: "400",
      italic: false,
      lineHeightRatio: 1.18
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

  function fitTextToBox(ctx, text, spec, maxW, maxH, globalScale = 1.0, bubbleScale = 1.0) {
    const startSize = Math.max(
      11,
      Math.min(72, Math.round(Math.sqrt((maxW * maxH) / Math.max(8, text.length * 0.58)) * 1.15 * globalScale * bubbleScale))
    );
    const minSize = 10;

    let best = { size: minSize, lines: [text], lineH: Math.round(minSize * spec.lineHeightRatio) };
    for (let size = startSize; size >= minSize; size--) {
      ctx.font = makeFontString(spec, size);
      const lines = wrapLines(ctx, text, maxW);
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

    // Offscreen source canvas for pixel sampling + blurred local cleanup
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = imgW;
    srcCanvas.height = imgH;
    const srcCtx = srcCanvas.getContext("2d", { willReadFrequently: true });
    srcCtx.drawImage(img, 0, 0, imgW, imgH);

    // Output overlay canvas (transparent everywhere EXCEPT translated bubbles!)
    canvas.width = imgW;
    canvas.height = imgH;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, imgW, imgH);

    const globalScale = Number(settings.fontScale || 1.0);

    for (const b of bubbles || []) {
      const rawText = String(b.text_vi || "").trim();
      if (!rawText || !Array.isArray(b.box_2d)) continue;

      const [ymin, xmin, ymax, xmax] = b.box_2d;
      const x = (xmin / 1000) * imgW;
      const y = (ymin / 1000) * imgH;
      const w = Math.max(20, ((xmax - xmin) / 1000) * imgW);
      const h = Math.max(18, ((ymax - ymin) / 1000) * imgH);

      const bg = sampleBorderColor(srcCtx, x, y, w, h, imgW, imgH);
      const bgType = b.bg_type || "solid_bubble";

      // 1. Clean original text cleanly based on bubble type
      if (bgType === "action_overlay") {
        cleanActionOverlay(ctx, srcCanvas, x, y, w, h, bg);
      } else if (bgType === "narration_box") {
        ctx.save();
        drawRoundedRect(ctx, x, y, w, h, 4);
        ctx.fillStyle = `rgb(${bg.r},${bg.g},${bg.b})`;
        ctx.fill();
        ctx.restore();
      } else {
        // solid_bubble: soft feathered ellipse matching exact interior bubble color
        drawFeatheredEllipse(ctx, x + w / 2, y + h / 2, w * 0.56, h * 0.56, bg.r, bg.g, bg.b);
      }

      // 2. Choose synced typography matching the 5 reference styles
      const spec = pickFontSpec(b, settings);
      const displayText = b.uppercase || b.style === "action" ? rawText.toLocaleUpperCase("vi-VN") : rawText;

      const padX = bgType === "solid_bubble" ? w * 0.1 : w * 0.04;
      const padY = bgType === "solid_bubble" ? h * 0.1 : h * 0.04;
      const maxW = Math.max(24, w - padX * 2);
      const maxH = Math.max(20, h - padY * 2);

      const fitted = fitTextToBox(ctx, displayText, spec, maxW, maxH, globalScale, Number(b.font_scale || 1.0));

      ctx.save();
      ctx.font = makeFontString(spec, fitted.size);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;

      const isLightBg = bg.luma >= 120 || bgType === "action_overlay";
      const fillColor = isLightBg ? "#0E0E10" : "#F8FAFC";
      const strokeColor = isLightBg ? "#FFFFFF" : "#0F172A";

      const totalH = fitted.lines.length * fitted.lineH;
      let curY = y + (h - totalH) / 2 + fitted.lineH / 2;
      const cx = x + w / 2;

      for (const line of fitted.lines) {
        if (b.style === "action" || bgType === "action_overlay") {
          // Thick crisp comic white outline (just like Images 2, 3, 4)
          ctx.lineWidth = Math.max(4, fitted.size * 0.25);
          ctx.strokeStyle = strokeColor;
          ctx.strokeText(line, cx, curY);
        } else if (b.style === "skill") {
          // Subtle white crisp halo for fantasy skill lettering (Images 1 & 5)
          ctx.lineWidth = Math.max(2, fitted.size * 0.12);
          ctx.strokeStyle = strokeColor;
          ctx.strokeText(line, cx, curY);
        }

        ctx.fillStyle = fillColor;
        ctx.fillText(line, cx, curY);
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
