(() => {
  if (window.CTHRenderer) return;

  let fontsLoaded = false;
  let loadedCustomFontUrl = "";
  let customFontActive = false;

  async function ensureFontsLoaded(settings = {}) {
    if (!fontsLoaded) {
      if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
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
            if (!/Extension context invalidated/i.test(String(e?.message || e))) {
              console.warn("[CTH] Không tải được font:", f.name, e);
            }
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

    const colIsCleanInterior = (px, y1, y2) => {
      let dark = 0;
      let bright = 0;
      let total = 0;
      const step = Math.max(1, Math.floor((y2 - y1) / 18));
      for (let py = y1; py <= y2; py += step) {
        total++;
        const l = lumAt(px, py);
        if (l < 95) dark++;
        if (l >= 205) bright++;
      }
      if (!total) return false;
      // Stop before solid dark outlines (>45% dark) AND stop at open bubble edges (<72% bright background)
      return dark / total < 0.45 && bright / total >= 0.72;
    };

    const rowIsCleanInterior = (py, x1, x2) => {
      let dark = 0;
      let bright = 0;
      let total = 0;
      const step = Math.max(1, Math.floor((x2 - x1) / 18));
      for (let px = x1; px <= x2; px += step) {
        total++;
        const l = lumAt(px, py);
        if (l < 95) dark++;
        if (l >= 205) bright++;
      }
      if (!total) return false;
      return dark / total < 0.45 && bright / total >= 0.72;
    };

    // Allow generous expansion (55% X / 45% Y) when bounded by continuous dark bubble outlines
    const maxPadX = Math.max(8, Math.round(w * 0.55));
    const maxPadY = Math.max(6, Math.round(h * 0.45));

    let x1 = Math.max(0, Math.floor(x));
    let x2 = Math.min(imgW - 1, Math.ceil(x + w));
    let y1 = Math.max(0, Math.floor(y));
    let y2 = Math.min(imgH - 1, Math.ceil(y + h));

    const limitX1 = Math.max(0, x1 - maxPadX);
    const limitX2 = Math.min(imgW - 1, x2 + maxPadX);
    const limitY1 = Math.max(0, y1 - maxPadY);
    const limitY2 = Math.min(imgH - 1, y2 + maxPadY);

    while (x1 > limitX1 && colIsCleanInterior(x1 - 2, y1 + 2, y2 - 2)) x1--;
    while (x2 < limitX2 && colIsCleanInterior(x2 + 2, y1 + 2, y2 - 2)) x2++;
    while (y1 > limitY1 && rowIsCleanInterior(y1 - 2, x1 + 2, x2 - 2)) y1--;
    while (y2 < limitY2 && rowIsCleanInterior(y2 + 2, x1 + 2, x2 - 2)) y2++;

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

  /**
   * Detect the FULL enclosed white interior of a comic speech bubble via 4-way BFS flood-fill
   * + reverse-BFS hole filling (captures 100% of enclosed dark English letters & jagged scream-bubble corners
   * without touching outer black ink borders or leaking into white page margins).
   */
  function detectFullWhiteBubbleMask(srcData, imgW, imgH, seedBox, opts = {}) {
    const padX = Math.max(Math.round(seedBox.w * 1.6), 180);
    const padY = Math.max(Math.round(seedBox.h * 1.6), 200);
    const winX1 = Math.max(0, Math.floor(seedBox.x - padX));
    const winY1 = Math.max(0, Math.floor(seedBox.y - padY));
    const winX2 = Math.min(imgW - 1, Math.ceil(seedBox.x + seedBox.w + padX));
    const winY2 = Math.min(imgH - 1, Math.ceil(seedBox.y + seedBox.h + padY));
    const winW = winX2 - winX1 + 1;
    const winH = winY2 - winY1 + 1;
    if (winW < 12 || winH < 12) return null;

    const totalImgArea = Math.max(1, imgW * imgH);
    const maxAreaRatio = Math.max(0.08, Number(opts.maxAreaRatio) || 0.14);
    const maxAllowedArea = Math.floor(totalImgArea * maxAreaRatio);
    // darkMode: detect dark-filled speech/thought bubbles with light text (inverted polarity)
    const darkMode = Boolean(opts.dark);

    const rgbAt = (gx, gy) => {
      const idx = (gy * imgW + gx) * 4;
      const r = srcData[idx];
      const g = srcData[idx + 1];
      const b = srcData[idx + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      return { r, g, b, luma, spread };
    };

    // 1. Sample 7x7 grid inside seedBox (nudged +10% in case AI box sits right on edge)
    // Accepts both white bubbles (luma >= 210) and uniform grey/tinted solid bubbles (135 <= luma < 210, low chroma spread)
    const expX = seedBox.w * 0.10;
    const expY = seedBox.h * 0.10;
    const sx1 = Math.max(winX1 + 1, Math.floor(seedBox.x - expX));
    const sy1 = Math.max(winY1 + 1, Math.floor(seedBox.y - expY));
    const sx2 = Math.min(winX2 - 1, Math.ceil(seedBox.x + seedBox.w + expX));
    const sy2 = Math.min(winY2 - 1, Math.ceil(seedBox.y + seedBox.h + expY));
    const seedCx = seedBox.x + seedBox.w / 2;
    const seedCy = seedBox.y + seedBox.h / 2;

    const candidates = [];
    for (let gyi = 0; gyi < 7; gyi++) {
      const gy = Math.round(sy1 + ((sy2 - sy1) * (gyi + 0.5)) / 7);
      for (let gxi = 0; gxi < 7; gxi++) {
        const gx = Math.round(sx1 + ((sx2 - sx1) * (gxi + 0.5)) / 7);
        const px = rgbAt(gx, gy);
        const ok = darkMode
          ? px.luma <= 105 && px.spread <= 58
          : px.luma >= 135 && px.spread <= 32;
        if (ok) {
          const dist = Math.hypot(gx - seedCx, gy - seedCy);
          candidates.push({ gx, gy, l: px.luma, dist });
        }
      }
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => a.dist - b.dist || (darkMode ? a.l - b.l : b.l - a.l));

    const triedGlobal = new Uint8Array(winW * winH);
    const bfsQueue = new Int32Array(winW * winH);
    let bestMask = null;
    let bestScore = -Infinity;

    // 2. Try candidate seeds until we find a clean closed bubble component (preferring ones enclosing dark text!)
    for (const cand of candidates) {
      const slx = cand.gx - winX1;
      const sly = cand.gy - winY1;
      const startIdx = sly * winW + slx;
      if (triedGlobal[startIdx]) continue;

      const isWhiteMode = !darkMode && cand.l >= 210;
      const matchesTone = (gx, gy) => {
        const px = rgbAt(gx, gy);
        if (darkMode) {
          return px.luma <= 128 && Math.abs(px.luma - cand.l) <= 30 && px.spread <= 62;
        }
        if (isWhiteMode) {
          return px.luma >= 180;
        }
        return Math.abs(px.luma - cand.l) <= 26 && px.spread <= 34;
      };

      const compMask = new Uint8Array(winW * winH);
      let head = 0;
      let tail = 0;
      bfsQueue[tail++] = startIdx;
      compMask[startIdx] = 1;
      triedGlobal[startIdx] = 1;

      let area = 0;
      let minLx = slx;
      let maxLx = slx;
      let minLy = sly;
      let maxLy = sly;
      // Track edge hits PER SIDE so a bubble clipped cleanly at 1 panel/image edge (e.g. top edge) is NOT rejected as a leak
      let hitL = 0;
      let hitR = 0;
      let hitT = 0;
      let hitB = 0;
      let imgHitL = 0;
      let imgHitR = 0;
      let imgHitT = 0;
      let imgHitB = 0;
      let leaked = false;

      while (head < tail) {
        const cur = bfsQueue[head++];
        const lx = cur % winW;
        const ly = (cur - lx) / winW;
        const gx = winX1 + lx;
        const gy = winY1 + ly;
        area++;
        if (lx < minLx) minLx = lx;
        if (lx > maxLx) maxLx = lx;
        if (ly < minLy) minLy = ly;
        if (ly > maxLy) maxLy = ly;

        if (lx === 0) hitL++;
        if (lx === winW - 1) hitR++;
        if (ly === 0) hitT++;
        if (ly === winH - 1) hitB++;
        if (gx === 0) imgHitL++;
        if (gx === imgW - 1) imgHitR++;
        if (gy === 0) imgHitT++;
        if (gy === imgH - 1) imgHitB++;

        const winSidesTouched =
          (hitL > 12 ? 1 : 0) +
          (hitR > 12 ? 1 : 0) +
          (hitT > 12 ? 1 : 0) +
          (hitB > 12 ? 1 : 0);

        if (
          area > maxAllowedArea ||
          winSidesTouched >= 2 ||
          hitL > winH * 0.55 ||
          hitR > winH * 0.55 ||
          hitT > winW * 0.55 ||
          hitB > winW * 0.55 ||
          imgHitL > imgH * 0.40 ||
          imgHitR > imgH * 0.40 ||
          imgHitT > imgW * 0.45 ||
          imgHitB > imgW * 0.45
        ) {
          leaked = true;
          break;
        }

        // 4-way neighbors
        if (lx > 0) {
          const ni = cur - 1;
          if (!compMask[ni] && matchesTone(gx - 1, gy)) {
            compMask[ni] = 1;
            triedGlobal[ni] = 1;
            bfsQueue[tail++] = ni;
          }
        }
        if (lx + 1 < winW) {
          const ni = cur + 1;
          if (!compMask[ni] && matchesTone(gx + 1, gy)) {
            compMask[ni] = 1;
            triedGlobal[ni] = 1;
            bfsQueue[tail++] = ni;
          }
        }
        if (ly > 0) {
          const ni = cur - winW;
          if (!compMask[ni] && matchesTone(gx, gy - 1)) {
            compMask[ni] = 1;
            triedGlobal[ni] = 1;
            bfsQueue[tail++] = ni;
          }
        }
        if (ly + 1 < winH) {
          const ni = cur + winW;
          if (!compMask[ni] && matchesTone(gx, gy + 1)) {
            compMask[ni] = 1;
            triedGlobal[ni] = 1;
            bfsQueue[tail++] = ni;
          }
        }
      }

      if (leaked) continue;
      if (area < Math.max(120, Math.round(seedBox.w * seedBox.h * 0.16))) continue;

      // 3. Reverse BFS from 1px perimeter around [minLx..maxLx, minLy..maxLy] to fill enclosed text & holes!
      const bw = maxLx - minLx + 1;
      const bh = maxLy - minLy + 1;
      if (bw < 16 || bh < 14) continue;
      if (darkMode) {
        // A real dark speech bubble can't be much larger than the AI box (prevents latching onto hair/artwork)
        if (bw > Math.max(seedBox.w * 1.4, 48) || bh > Math.max(seedBox.h * 1.4, 48)) continue;
      }

      const pw = bw + 2;
      const ph = bh + 2;
      const outside = new Uint8Array(pw * ph);
      const revQ = new Int32Array(pw * ph);
      let rHead = 0;
      let rTail = 0;

      const enqueueOut = (px, py) => {
        const pi = py * pw + px;
        if (outside[pi]) return;
        outside[pi] = 1;
        revQ[rTail++] = pi;
      };
      const touchesImgEdgeL = winX1 + minLx <= 0;
      const touchesImgEdgeR = winX1 + maxLx >= imgW - 1;
      const touchesImgEdgeT = winY1 + minLy <= 0;
      const touchesImgEdgeB = winY1 + maxLy >= imgH - 1;
      for (let px = 0; px < pw; px++) {
        if (!(darkMode && touchesImgEdgeT)) enqueueOut(px, 0);
        if (!(darkMode && touchesImgEdgeB)) enqueueOut(px, ph - 1);
      }
      for (let py = 1; py < ph - 1; py++) {
        if (!(darkMode && touchesImgEdgeL)) enqueueOut(0, py);
        if (!(darkMode && touchesImgEdgeR)) enqueueOut(pw - 1, py);
      }

      const isWhiteAtPadded = (px, py) => {
        if (px <= 0 || px >= pw - 1 || py <= 0 || py >= ph - 1) return false;
        const lx = minLx + (px - 1);
        const ly = minLy + (py - 1);
        return compMask[ly * winW + lx] === 1;
      };

      while (rHead < rTail) {
        const cur = revQ[rHead++];
        const px = cur % pw;
        const py = (cur - px) / pw;
        if (px > 0 && !outside[cur - 1] && !isWhiteAtPadded(px - 1, py)) {
          outside[cur - 1] = 1;
          revQ[rTail++] = cur - 1;
        }
        if (px + 1 < pw && !outside[cur + 1] && !isWhiteAtPadded(px + 1, py)) {
          outside[cur + 1] = 1;
          revQ[rTail++] = cur + 1;
        }
        if (py > 0 && !outside[cur - pw] && !isWhiteAtPadded(px, py - 1)) {
          outside[cur - pw] = 1;
          revQ[rTail++] = cur - pw;
        }
        if (py + 1 < ph && !outside[cur + pw] && !isWhiteAtPadded(px, py + 1)) {
          outside[cur + pw] = 1;
          revQ[rTail++] = cur + pw;
        }
      }

      // Build tight filledMask + per-row horizontal spans + enclosed ink statistics
      const filledMask = new Uint8Array(bw * bh);
      const rowLeft = new Int32Array(bh);
      const rowRight = new Int32Array(bh);
      let filledArea = 0;
      let darkInteriorPixels = 0;
      let sumX = 0;
      let sumY = 0;
      let seedOverlap = 0;

      const gx0 = winX1 + minLx;
      const gy0 = winY1 + minLy;

      for (let ry = 0; ry < bh; ry++) {
        let bestRunL = -1;
        let bestRunR = -1;
        let curRunL = -1;
        for (let rx = 0; rx < bw; rx++) {
          const isInside = outside[(ry + 1) * pw + (rx + 1)] === 0;
          if (isInside) {
            const fi = ry * bw + rx;
            filledMask[fi] = 1;
            filledArea++;
            sumX += rx;
            sumY += ry;
            const lx = minLx + rx;
            const ly = minLy + ry;
            if (compMask[ly * winW + lx] === 0) {
              darkInteriorPixels++;
            }
            const gx = gx0 + rx;
            const gy = gy0 + ry;
            if (gx >= seedBox.x && gx <= seedBox.x + seedBox.w && gy >= seedBox.y && gy <= seedBox.y + seedBox.h) {
              seedOverlap++;
            }
            if (curRunL === -1) curRunL = rx;
          } else if (curRunL !== -1) {
            if (rx - 1 - curRunL > bestRunR - bestRunL) {
              bestRunL = curRunL;
              bestRunR = rx - 1;
            }
            curRunL = -1;
          }
        }
        if (curRunL !== -1 && bw - 1 - curRunL > bestRunR - bestRunL) {
          bestRunL = curRunL;
          bestRunR = bw - 1;
        }
        rowLeft[ry] = bestRunL;
        rowRight[ry] = bestRunR;
      }

      if (filledArea > maxAllowedArea || filledArea < Math.max(150, seedBox.w * seedBox.h * 0.25)) {
        continue;
      }
      if (darkMode && filledArea > seedBox.w * seedBox.h * 2.6) continue;

      const overlapRatio = seedOverlap / Math.max(1, seedBox.w * seedBox.h);
      if (darkMode) {
        // A dark bubble must enclose real light text strokes (not just dark artwork)
        if (darkInteriorPixels < Math.max(16, Math.round(filledArea * 0.01))) continue;
        if (darkInteriorPixels > filledArea * 0.5) continue;
        if (overlapRatio < 0.25) continue;
      }
      const candIdx = (cand.y * imgW + cand.x) * 4;
      const fillR = srcData[candIdx];
      const fillG = srcData[candIdx + 1];
      const fillB = srcData[candIdx + 2];
      const fillLuma = cand.l;
      // Strongly reward closed bubbles that contain enclosed dark text strokes & overlap the AI box
      const score = (darkInteriorPixels >= 12 ? 1000 : 0) + overlapRatio * 500 + Math.min(darkInteriorPixels, 600) * 0.4;
      if (score > bestScore) {
        bestScore = score;
        const fillRatio = filledArea / Math.max(1, bw * bh);
        bestMask = {
          x: gx0,
          y: gy0,
          w: bw,
          h: bh,
          filledMask,
          rowLeft,
          rowRight,
          filledArea,
          fillRatio,
          isRectangular: fillRatio >= 0.87,
          darkInteriorPixels,
          fillR,
          fillG,
          fillB,
          fillLuma,
          centroidX: gx0 + sumX / Math.max(1, filledArea),
          centroidY: gy0 + sumY / Math.max(1, filledArea)
        };
        // Good closed bubble with real enclosed text & strong overlap -> accept immediately!
        if (darkInteriorPixels >= 20 && overlapRatio >= 0.45) {
          break;
        }
      }
    }

    return bestMask;
  }

  /**
   * Separable 1D binary dilation with Chebyshev (square) radius r in O(w * h).
   */
  function dilateBinaryMask(src, w, h, r) {
    if (r <= 0) return src;
    const tmp = new Uint8Array(w * h);
    const prefix = new Int32Array(Math.max(w, h) + 1);
    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      prefix[0] = 0;
      for (let x = 0; x < w; x++) {
        prefix[x + 1] = prefix[x] + src[rowOff + x];
      }
      for (let x = 0; x < w; x++) {
        const x1 = x > r ? x - r : 0;
        const x2 = x + r < w ? x + r : w - 1;
        tmp[rowOff + x] = prefix[x2 + 1] - prefix[x1] > 0 ? 1 : 0;
      }
    }
    const out = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) {
      prefix[0] = 0;
      for (let y = 0; y < h; y++) {
        prefix[y + 1] = prefix[y] + tmp[y * w + x];
      }
      for (let y = 0; y < h; y++) {
        const y1 = y > r ? y - r : 0;
        const y2 = y + r < h ? y + r : h - 1;
        out[y * w + x] = prefix[y2 + 1] - prefix[y1] > 0 ? 1 : 0;
      }
    }
    return out;
  }

  /**
   * Build mask geometry metrics (rowLeft, rowRight, filledArea, centroid) from a binary filledMask.
   */
  function finalizeMaskGeometry(filledMask, gx0, gy0, bw, bh) {
    const rowLeft = new Int32Array(bh);
    const rowRight = new Int32Array(bh);
    rowLeft.fill(-1);
    rowRight.fill(-1);
    let filledArea = 0;
    let sumX = 0;
    let sumY = 0;
    for (let ry = 0; ry < bh; ry++) {
      const rowOff = ry * bw;
      for (let rx = 0; rx < bw; rx++) {
        if (filledMask[rowOff + rx] === 1) {
          if (rowLeft[ry] === -1) rowLeft[ry] = rx;
          rowRight[ry] = rx;
          filledArea++;
          sumX += rx;
          sumY += ry;
        }
      }
    }
    return {
      x: gx0,
      y: gy0,
      w: bw,
      h: bh,
      filledMask,
      rowLeft,
      rowRight,
      filledArea,
      centroidX: gx0 + sumX / Math.max(1, filledArea),
      centroidY: gy0 + sumY / Math.max(1, filledArea)
    };
  }

  /**
   * Find 4-way connected dark-ink (luma < 175) letter-sized components inside [winX1..winX2, winY1..winY2].
   * Automatically ignores long black panel borders, radiating bursts touching artwork, and hair/body ink.
   */
  function findLetterComponentsInWindow(srcData, imgW, imgH, winX1, winY1, winX2, winY2) {
    const x1 = Math.max(0, Math.floor(winX1));
    const y1 = Math.max(0, Math.floor(winY1));
    const x2 = Math.min(imgW - 1, Math.ceil(winX2));
    const y2 = Math.min(imgH - 1, Math.ceil(winY2));
    const ww = x2 - x1 + 1;
    const wh = y2 - y1 + 1;
    if (ww < 6 || wh < 6) return [];

    const maxCompW = Math.max(44, Math.round(imgW * 0.045));
    const maxCompH = Math.max(48, Math.round(imgH * 0.045));
    const vis = new Uint8Array(ww * wh);
    const q = new Int32Array(ww * wh);
    const comps = [];

    for (let ly = 0; ly < wh; ly++) {
      const gy = y1 + ly;
      const rowOff = ly * ww;
      for (let lx = 0; lx < ww; lx++) {
        const si = rowOff + lx;
        if (vis[si]) continue;
        const gx = x1 + lx;
        const p = (gy * imgW + gx) * 4;
        const luma = 0.299 * srcData[p] + 0.587 * srcData[p + 1] + 0.114 * srcData[p + 2];
        if (luma >= 175) continue;

        let head = 0;
        let tail = 0;
        q[tail++] = si;
        vis[si] = 1;
        let minLx = lx;
        let maxLx = lx;
        let minLy = ly;
        let maxLy = ly;
        let area = 0;
        let touchBoundary = false;

        while (head < tail) {
          const cur = q[head++];
          const cx = cur % ww;
          const cy = (cur - cx) / ww;
          area++;
          if (cx < minLx) minLx = cx;
          if (cx > maxLx) maxLx = cx;
          if (cy < minLy) minLy = cy;
          if (cy > maxLy) maxLy = cy;
          if (cx === 0 || cx === ww - 1 || cy === 0 || cy === wh - 1) touchBoundary = true;

          if (cx > 0) {
            const ni = cur - 1;
            if (!vis[ni]) {
              const np = ((y1 + cy) * imgW + (x1 + cx - 1)) * 4;
              if (0.299 * srcData[np] + 0.587 * srcData[np + 1] + 0.114 * srcData[np + 2] < 175) {
                vis[ni] = 1;
                q[tail++] = ni;
              }
            }
          }
          if (cx + 1 < ww) {
            const ni = cur + 1;
            if (!vis[ni]) {
              const np = ((y1 + cy) * imgW + (x1 + cx + 1)) * 4;
              if (0.299 * srcData[np] + 0.587 * srcData[np + 1] + 0.114 * srcData[np + 2] < 175) {
                vis[ni] = 1;
                q[tail++] = ni;
              }
            }
          }
          if (cy > 0) {
            const ni = cur - ww;
            if (!vis[ni]) {
              const np = ((y1 + cy - 1) * imgW + (x1 + cx)) * 4;
              if (0.299 * srcData[np] + 0.587 * srcData[np + 1] + 0.114 * srcData[np + 2] < 175) {
                vis[ni] = 1;
                q[tail++] = ni;
              }
            }
          }
          if (cy + 1 < wh) {
            const ni = cur + ww;
            if (!vis[ni]) {
              const np = ((y1 + cy + 1) * imgW + (x1 + cx)) * 4;
              if (0.299 * srcData[np] + 0.587 * srcData[np + 1] + 0.114 * srcData[np + 2] < 175) {
                vis[ni] = 1;
                q[tail++] = ni;
              }
            }
          }
        }

        const cw = maxLx - minLx + 1;
        const ch = maxLy - minLy + 1;
        if (!touchBoundary && cw >= 2 && ch >= 4 && cw <= maxCompW && ch <= maxCompH && area >= 4 && area <= 1100) {
          const minX = x1 + minLx;
          const minY = y1 + minLy;
          const maxX = x1 + maxLx;
          const maxY = y1 + maxLy;
          comps.push({
            minX,
            minY,
            maxX,
            maxY,
            cx: (minX + maxX) / 2,
            cy: (minY + maxY) / 2,
            area
          });
        }
      }
    }
    return comps;
  }

  /**
   * Layer 1 (open/radiating/urchin bubbles): Temporarily dilate dark/gray ink (luma < 232) by r = 2..3px
   * to seal narrow gaps between radiating flash rays or black spikes, collect & merge sealed white pockets
   * overlapping seedBox, reverse-dilate back to inner ray tips, reverse-BFS hole-fill enclosed English letters,
   * and run a 3-hop text-ink completeness pass so zero edge letters bleed through.
   */
  function detectSealedRayBubbleMask(srcData, imgW, imgH, seedBox) {
    const padX = Math.max(Math.round(seedBox.w * 1.15), 110);
    const padY = Math.max(Math.round(seedBox.h * 1.15), 130);
    const winX1 = Math.max(0, Math.floor(seedBox.x - padX));
    const winY1 = Math.max(0, Math.floor(seedBox.y - padY));
    const winX2 = Math.min(imgW - 1, Math.ceil(seedBox.x + seedBox.w + padX));
    const winY2 = Math.min(imgH - 1, Math.ceil(seedBox.y + seedBox.h + padY));
    const winW = winX2 - winX1 + 1;
    const winH = winY2 - winY1 + 1;
    if (winW < 18 || winH < 18) return null;

    const totalImgArea = Math.max(1, imgW * imgH);
    const maxAllowedArea = Math.floor(totalImgArea * 0.10);

    const lumArr = new Uint8Array(winW * winH);
    const inkWall = new Uint8Array(winW * winH);
    for (let ly = 0; ly < winH; ly++) {
      const gy = winY1 + ly;
      const rowOff = ly * winW;
      for (let lx = 0; lx < winW; lx++) {
        const p = (gy * imgW + (winX1 + lx)) * 4;
        const l = 0.299 * srcData[p] + 0.587 * srcData[p + 1] + 0.114 * srcData[p + 2];
        lumArr[rowOff + lx] = l;
        if (l < 232) inkWall[rowOff + lx] = 1;
      }
    }

    const expX = seedBox.w * 0.10;
    const expY = seedBox.h * 0.10;
    const sx1 = Math.max(winX1 + 1, Math.floor(seedBox.x - expX));
    const sy1 = Math.max(winY1 + 1, Math.floor(seedBox.y - expY));
    const sx2 = Math.min(winX2 - 1, Math.ceil(seedBox.x + seedBox.w + expX));
    const sy2 = Math.min(winY2 - 1, Math.ceil(seedBox.y + seedBox.h + expY));

    const bfsQueue = new Int32Array(winW * winH);

    for (const r of [2, 3]) {
      const dilatedWall = dilateBinaryMask(inkWall, winW, winH, r);
      const visited = new Uint8Array(winW * winH);
      const unionMask = new Uint8Array(winW * winH);
      let unionArea = 0;
      let uMinX = winW;
      let uMaxX = -1;
      let uMinY = winH;
      let uMaxY = -1;

      // Sample 7x7 pure-white seeds inside seedBox and merge ALL valid sealed pockets belonging to this bubble
      // (keeps dark urchin spikes intact while uniting pockets split by English letters!)
      const trySeed = (gx, gy) => {
        const slx = gx - winX1;
        const sly = gy - winY1;
        if (slx < 0 || slx >= winW || sly < 0 || sly >= winH) return;
        const startIdx = sly * winW + slx;
        if (visited[startIdx] || dilatedWall[startIdx] || lumArr[startIdx] < 238) return;

        const compPixels = [];
        let head = 0;
        let tail = 0;
        bfsQueue[tail++] = startIdx;
        visited[startIdx] = 1;

        let minLx = slx;
        let maxLx = slx;
        let minLy = sly;
        let maxLy = sly;
        let hitL = 0;
        let hitR = 0;
        let hitT = 0;
        let hitB = 0;
        let seedOverlap = 0;
        let leaked = false;

        while (head < tail) {
          const cur = bfsQueue[head++];
          const lx = cur % winW;
          const ly = (cur - lx) / winW;
          const cgx = winX1 + lx;
          const cgy = winY1 + ly;
          compPixels.push(cur);

          if (lx < minLx) minLx = lx;
          if (lx > maxLx) maxLx = lx;
          if (ly < minLy) minLy = ly;
          if (ly > maxLy) maxLy = ly;
          if (lx === 0) hitL++;
          if (lx === winW - 1) hitR++;
          if (ly === 0) hitT++;
          if (ly === winH - 1) hitB++;

          if (cgx >= sx1 && cgx <= sx2 && cgy >= sy1 && cgy <= sy2) {
            seedOverlap++;
          }

          const winSidesTouched =
            (hitL > 12 ? 1 : 0) +
            (hitR > 12 ? 1 : 0) +
            (hitT > 12 ? 1 : 0) +
            (hitB > 12 ? 1 : 0);
          if (compPixels.length > maxAllowedArea || winSidesTouched >= 2) {
            leaked = true;
            break;
          }

          if (lx > 0) {
            const ni = cur - 1;
            if (!visited[ni] && !dilatedWall[ni]) {
              visited[ni] = 1;
              bfsQueue[tail++] = ni;
            }
          }
          if (lx + 1 < winW) {
            const ni = cur + 1;
            if (!visited[ni] && !dilatedWall[ni]) {
              visited[ni] = 1;
              bfsQueue[tail++] = ni;
            }
          }
          if (ly > 0) {
            const ni = cur - winW;
            if (!visited[ni] && !dilatedWall[ni]) {
              visited[ni] = 1;
              bfsQueue[tail++] = ni;
            }
          }
          if (ly + 1 < winH) {
            const ni = cur + winW;
            if (!visited[ni] && !dilatedWall[ni]) {
              visited[ni] = 1;
              bfsQueue[tail++] = ni;
            }
          }
        }

        if (leaked || compPixels.length < 40) return;
        // Require at least 25% of the pocket to sit inside seedBox so we never merge adjacent panel pockets
        if (seedOverlap / compPixels.length < 0.25) return;

        for (let i = 0; i < compPixels.length; i++) {
          const idx = compPixels[i];
          if (!unionMask[idx]) {
            unionMask[idx] = 1;
            unionArea++;
          }
        }
        if (minLx < uMinX) uMinX = minLx;
        if (maxLx > uMaxX) uMaxX = maxLx;
        if (minLy < uMinY) uMinY = minLy;
        if (maxLy > uMaxY) uMaxY = maxLy;
      };

      for (let gyi = 0; gyi < 7; gyi++) {
        const gy = Math.round(sy1 + ((sy2 - sy1) * (gyi + 0.5)) / 7);
        for (let gxi = 0; gxi < 7; gxi++) {
          const gx = Math.round(sx1 + ((sx2 - sx1) * (gxi + 0.5)) / 7);
          trySeed(gx, gy);
        }
      }

      if (unionArea < Math.max(120, Math.round(seedBox.w * seedBox.h * 0.14))) continue;
      if (uMaxX - uMinX + 1 < 16 || uMaxY - uMinY + 1 < 14) continue;

      // Undo wall dilation by expanding unionMask outward by r pixels (reaches flush to inner ray tips!)
      const expanded = dilateBinaryMask(unionMask, winW, winH, r);
      const exMinX = Math.max(0, uMinX - r);
      const exMaxX = Math.min(winW - 1, uMaxX + r);
      const exMinY = Math.max(0, uMinY - r);
      const exMaxY = Math.min(winH - 1, uMaxY + r);

      // Reverse-BFS from 1px perimeter around [exMinX..exMaxX, exMinY..exMaxY] to fill enclosed letters & holes
      const bw0 = exMaxX - exMinX + 1;
      const bh0 = exMaxY - exMinY + 1;
      const pw = bw0 + 2;
      const ph = bh0 + 2;
      const outside = new Uint8Array(pw * ph);
      const revQ = new Int32Array(pw * ph);
      let rHead = 0;
      let rTail = 0;
      const enq = (px, py) => {
        const pi = py * pw + px;
        if (!outside[pi]) {
          outside[pi] = 1;
          revQ[rTail++] = pi;
        }
      };
      for (let px = 0; px < pw; px++) {
        enq(px, 0);
        enq(px, ph - 1);
      }
      for (let py = 1; py < ph - 1; py++) {
        enq(0, py);
        enq(pw - 1, py);
      }
      while (rHead < rTail) {
        const cur = revQ[rHead++];
        const px = cur % pw;
        const py = (cur - px) / pw;
        const tryPush = (nx, ny) => {
          if (nx < 0 || nx >= pw || ny < 0 || ny >= ph) return;
          const npi = ny * pw + nx;
          if (outside[npi]) return;
          if (nx >= 1 && nx <= bw0 && ny >= 1 && ny <= bh0) {
            if (expanded[(exMinY + ny - 1) * winW + (exMinX + nx - 1)] === 1) return;
          }
          outside[npi] = 1;
          revQ[rTail++] = npi;
        };
        tryPush(px - 1, py);
        tryPush(px + 1, py);
        tryPush(px, py - 1);
        tryPush(px, py + 1);
      }

      // Full-window binary filled mask so text-ink completeness pass can grow freely up to +20px
      const winFilled = new Uint8Array(winW * winH);
      let fMinX = exMaxX;
      let fMaxX = exMinX;
      let fMinY = exMaxY;
      let fMaxY = exMinY;
      let darkInteriorPixels = 0;
      for (let ry = 0; ry < bh0; ry++) {
        const ly = exMinY + ry;
        for (let rx = 0; rx < bw0; rx++) {
          if (!outside[(ry + 1) * pw + (rx + 1)]) {
            const lx = exMinX + rx;
            const wi = ly * winW + lx;
            winFilled[wi] = 1;
            if (lx < fMinX) fMinX = lx;
            if (lx > fMaxX) fMaxX = lx;
            if (ly < fMinY) fMinY = ly;
            if (ly > fMaxY) fMaxY = ly;
            if (lumArr[wi] < 160) darkInteriorPixels++;
          }
        }
      }

      // Text-Ink Completeness Pass: grab letter-sized components strictly inside seedBox (pad 7px) or touching the mask (pad 2px),
      // capped at 2 hops so outer stars/detached spike tips are never eaten
      const mGx1 = Math.max(0, seedBox.x - 8);
      const mGy1 = Math.max(0, seedBox.y - 8);
      const mGx2 = Math.min(imgW - 1, seedBox.x + seedBox.w + 8);
      const mGy2 = Math.min(imgH - 1, seedBox.y + seedBox.h + 8);
      const letterComps = findLetterComponentsInWindow(srcData, imgW, imgH, mGx1, mGy1, mGx2, mGy2);
      const added = new Uint8Array(letterComps.length);

      const compNearFilled = (c, pad) => {
        const lx1 = Math.max(0, c.minX - pad - winX1);
        const ly1 = Math.max(0, c.minY - pad - winY1);
        const lx2 = Math.min(winW - 1, c.maxX + pad - winX1);
        const ly2 = Math.min(winH - 1, c.maxY + pad - winY1);
        for (let ly = ly1; ly <= ly2; ly++) {
          const rowOff = ly * winW;
          for (let lx = lx1; lx <= lx2; lx++) {
            if (winFilled[rowOff + lx] === 1) return true;
          }
        }
        return false;
      };

      for (let hop = 0; hop < 2; hop++) {
        let changed = false;
        for (let ci = 0; ci < letterComps.length; ci++) {
          if (added[ci]) continue;
          const c = letterComps[ci];
          const inSeed =
            c.minX >= seedBox.x - 4 &&
            c.maxX <= seedBox.x + seedBox.w + 4 &&
            c.minY >= seedBox.y - 4 &&
            c.maxY <= seedBox.y + seedBox.h + 4;
          if (!compNearFilled(c, inSeed ? 7 : 2)) continue;
          added[ci] = 1;
          changed = true;
          const px1 = Math.max(0, c.minX - 1 - winX1);
          const py1 = Math.max(0, c.minY - 1 - winY1);
          const px2 = Math.min(winW - 1, c.maxX + 1 - winX1);
          const py2 = Math.min(winH - 1, c.maxY + 1 - winY1);
          for (let ly = py1; ly <= py2; ly++) {
            const rowOff = ly * winW;
            for (let lx = px1; lx <= px2; lx++) {
              winFilled[rowOff + lx] = 1;
            }
          }
          if (px1 < fMinX) fMinX = px1;
          if (px2 > fMaxX) fMaxX = px2;
          if (py1 < fMinY) fMinY = py1;
          if (py2 > fMaxY) fMaxY = py2;
          darkInteriorPixels += c.area;
        }
        if (!changed) break;
      }

      const bw = fMaxX - fMinX + 1;
      const bh = fMaxY - fMinY + 1;
      if (bw < 16 || bh < 14) continue;

      const filledMask = new Uint8Array(bw * bh);
      for (let ry = 0; ry < bh; ry++) {
        const srcOff = (fMinY + ry) * winW + fMinX;
        const dstOff = ry * bw;
        for (let rx = 0; rx < bw; rx++) {
          filledMask[dstOff + rx] = winFilled[srcOff + rx];
        }
      }

      const geom = finalizeMaskGeometry(filledMask, winX1 + fMinX, winY1 + fMinY, bw, bh);
      return {
        ...geom,
        darkInteriorPixels,
        fillR: 255,
        fillG: 255,
        fillB: 255,
        fillLuma: 255,
        softEdge: true
      };
    }

    return null;
  }

  /**
   * Layer 2 (panel-edge open white bubbles & ultra-faint bursts):
   * Cluster connected letter-sized dark components starting from seedBox (never jumping across dark ink barriers),
   * pad up to 6..10px while stopping 2px before any dark panel border, and return crisp rect or soft oval metadata.
   */
  function detectOpenTextClusterBox(srcData, imgW, imgH, seedBox) {
    const padX = Math.max(Math.round(seedBox.w * 0.85), 80);
    const padY = Math.max(Math.round(seedBox.h * 0.85), 100);
    const winX1 = Math.max(0, Math.floor(seedBox.x - padX));
    const winY1 = Math.max(0, Math.floor(seedBox.y - padY));
    const winX2 = Math.min(imgW - 1, Math.ceil(seedBox.x + seedBox.w + padX));
    const winY2 = Math.min(imgH - 1, Math.ceil(seedBox.y + seedBox.h + padY));

    const comps = findLetterComponentsInWindow(srcData, imgW, imgH, winX1, winY1, winX2, winY2);
    if (!comps.length) return null;

    const lumaAt = (gx, gy) => {
      const ix = Math.max(0, Math.min(imgW - 1, Math.round(gx)));
      const iy = Math.max(0, Math.min(imgH - 1, Math.round(gy)));
      const p = (iy * imgW + ix) * 4;
      return 0.299 * srcData[p] + 0.587 * srcData[p + 1] + 0.114 * srcData[p + 2];
    };

    const sx1 = seedBox.x - seedBox.w * 0.12;
    const sy1 = seedBox.y - seedBox.h * 0.12;
    const sx2 = seedBox.x + seedBox.w * 1.12;
    const sy2 = seedBox.y + seedBox.h * 1.12;

    const inCluster = new Uint8Array(comps.length);
    const queue = [];
    let tx1 = Infinity;
    let ty1 = Infinity;
    let tx2 = -Infinity;
    let ty2 = -Infinity;

    for (let i = 0; i < comps.length; i++) {
      const c = comps[i];
      if (c.maxX >= sx1 && c.minX <= sx2 && c.maxY >= sy1 && c.minY <= sy2) {
        inCluster[i] = 1;
        queue.push(i);
        if (c.minX < tx1) tx1 = c.minX;
        if (c.minY < ty1) ty1 = c.minY;
        if (c.maxX > tx2) tx2 = c.maxX;
        if (c.maxY > ty2) ty2 = c.maxY;
      }
    }
    if (!queue.length) return null;

    const maxGapX = Math.max(18, Math.round(seedBox.w * 0.28));
    const maxGapY = Math.max(22, Math.round(seedBox.h * 0.22));
    const maxW = Math.max(seedBox.w * 2.5, 220);
    const maxH = Math.max(seedBox.h * 2.5, 340);

    let head = 0;
    while (head < queue.length) {
      const a = comps[queue[head++]];
      for (let j = 0; j < comps.length; j++) {
        if (inCluster[j]) continue;
        const c = comps[j];
        const gx = Math.max(0, Math.max(a.minX, c.minX) - Math.min(a.maxX, c.maxX));
        const gy = Math.max(0, Math.max(a.minY, c.minY) - Math.min(a.maxY, c.maxY));
        const closeEnough =
          (gx <= maxGapX && gy <= maxGapY) ||
          (gy === 0 && gx <= 24) ||
          (gx === 0 && gy <= 24);
        if (!closeEnough) continue;

        const nextMinX = Math.min(tx1, c.minX);
        const nextMaxX = Math.max(tx2, c.maxX);
        const nextMinY = Math.min(ty1, c.minY);
        const nextMaxY = Math.max(ty2, c.maxY);
        if (nextMaxX - nextMinX + 1 > maxW || nextMaxY - nextMinY + 1 > maxH) continue;

        // Require bright midpoint between components so clustering never jumps across a dark border or hair
        const mx = (Math.min(a.maxX, c.maxX) + Math.max(a.minX, c.minX)) / 2;
        const my = (Math.min(a.maxY, c.maxY) + Math.max(a.minY, c.minY)) / 2;
        if (lumaAt(mx, my) < 200) continue;

        inCluster[j] = 1;
        queue.push(j);
        tx1 = nextMinX;
        ty1 = nextMinY;
        tx2 = nextMaxX;
        ty2 = nextMaxY;
      }
    }

    // Add safe white padding (6..10px) stopping 2px before any dark non-letter barrier (luma < 150)
    const maxPad = 10;
    const isColClear = (x, yA, yB) => {
      if (x < 0 || x >= imgW) return false;
      for (let y = Math.max(0, yA); y <= Math.min(imgH - 1, yB); y += 2) {
        if (lumaAt(x, y) < 150) return false;
      }
      return true;
    };
    const isRowClear = (y, xA, xB) => {
      if (y < 0 || y >= imgH) return false;
      for (let x = Math.max(0, xA); x <= Math.min(imgW - 1, xB); x += 2) {
        if (lumaAt(x, y) < 150) return false;
      }
      return true;
    };

    let fx1 = tx1;
    let fx2 = tx2;
    let fy1 = ty1;
    let fy2 = ty2;
    for (let step = 1; step <= maxPad; step++) {
      if (fx1 - 2 > 0 && isColClear(fx1 - 3, fy1, fy2)) fx1--;
      else break;
    }
    for (let step = 1; step <= maxPad; step++) {
      if (fx2 + 2 < imgW - 1 && isColClear(fx2 + 3, fy1, fy2)) fx2++;
      else break;
    }
    for (let step = 1; step <= maxPad; step++) {
      if (fy1 - 2 > 0 && isRowClear(fy1 - 3, fx1, fx2)) fy1--;
      else break;
    }
    for (let step = 1; step <= maxPad; step++) {
      if (fy2 + 2 < imgH - 1 && isRowClear(fy2 + 3, fx1, fx2)) fy2++;
      else break;
    }

    // Detect whether box presses tightly against a straight dark panel border (>= 55% dark within 4px outside)
    const edgeDarkRatioVertical = (xFrom, xTo) => {
      let dark = 0;
      let total = 0;
      for (let y = fy1; y <= fy2; y++) {
        if (y < 0 || y >= imgH) continue;
        let hasDark = false;
        for (let x = xFrom; x <= xTo; x++) {
          if (x >= 0 && x < imgW && lumaAt(x, y) < 140) {
            hasDark = true;
            break;
          }
        }
        total++;
        if (hasDark) dark++;
      }
      return total ? dark / total : 0;
    };
    const edgeDarkRatioHorizontal = (yFrom, yTo) => {
      let dark = 0;
      let total = 0;
      for (let x = fx1; x <= fx2; x++) {
        if (x < 0 || x >= imgW) continue;
        let hasDark = false;
        for (let y = yFrom; y <= yTo; y++) {
          if (y >= 0 && y < imgH && lumaAt(x, y) < 140) {
            hasDark = true;
            break;
          }
        }
        total++;
        if (hasDark) dark++;
      }
      return total ? dark / total : 0;
    };

    const nearPanelBorder =
      edgeDarkRatioVertical(fx1 - 4, fx1 - 1) >= 0.55 ||
      edgeDarkRatioVertical(fx2 + 1, fx2 + 4) >= 0.55 ||
      edgeDarkRatioHorizontal(fy1 - 4, fy1 - 1) >= 0.55 ||
      edgeDarkRatioHorizontal(fy2 + 1, fy2 + 4) >= 0.55;

    return {
      x: fx1,
      y: fy1,
      w: Math.max(20, fx2 - fx1 + 1),
      h: Math.max(18, fy2 - fy1 + 1),
      useEllipse: !nearPanelBorder,
      softEdge: !nearPanelBorder
    };
  }

  /**
   * When AI shifts a spiky black-aura edge speech bubble slightly left/right onto the dark spikes,
   * probe the adjacent horizontal white cavity and snap ONLY into an unclaimed bright bubble mask
   * that encloses real dark text strokes (darkInteriorPixels >= 18).
   */
  function findAdjacentWhiteSpikyBubble(srcData, imgW, imgH, seedBox, allRawBoxes, selfIdx) {
    const seedCx = seedBox.x + seedBox.w / 2;
    const shift = Math.max(seedBox.w * 0.55, 24);
    const probeW = Math.max(seedBox.w, 44);
    const makeProbe = (rawStartX) => {
      const x = Math.max(0, Math.min(imgW - probeW, rawStartX));
      return {
        x,
        y: seedBox.y,
        w: Math.max(20, Math.min(probeW, imgW - x)),
        h: seedBox.h
      };
    };
    const probes = [
      makeProbe(seedBox.x + shift),
      makeProbe(seedBox.x - shift)
    ];

    const maxCenterDist = Math.max(seedBox.w * 1.35, 95);
    let bestMask = null;
    let bestDist = Infinity;

    for (const probe of probes) {
      if (whiteRatioInRect(srcData, imgW, imgH, probe.x, probe.y, probe.w, probe.h) < 0.35) {
        continue;
      }
      let candMask = detectFullWhiteBubbleMask(srcData, imgW, imgH, probe);
      if (!candMask) {
        candMask = detectSealedRayBubbleMask(srcData, imgW, imgH, probe);
      }
      if (!candMask) continue;
      if (Number(candMask.fillLuma || 0) < 225) continue;
      const minInk = Math.max(18, Math.round((candMask.filledArea || 0) * 0.012));
      if (Number(candMask.darkInteriorPixels || 0) < minInk) continue;
      if (candMask.w > Math.max(seedBox.w * 2.4, 130) || candMask.h > Math.max(seedBox.h * 2.4, 130)) continue;
      if (Number(candMask.fillRatio || 0) < 0.5) continue;

      const vOverlap =
        Math.min(seedBox.y + seedBox.h, candMask.y + candMask.h) -
        Math.max(seedBox.y, candMask.y);
      if (vOverlap < Math.min(seedBox.h, candMask.h) * 0.45) continue;

      const dx = Math.abs(candMask.centroidX - seedCx);
      if (dx > maxCenterDist) continue;

      // Unclaimed check: reject if another bubble's center already lies inside this white cavity
      let claimed = false;
      for (let k = 0; k < allRawBoxes.length; k++) {
        if (k === selfIdx) continue;
        const other = allRawBoxes[k];
        if (!other) continue;
        if (
          other.cx >= candMask.x &&
          other.cx <= candMask.x + candMask.w &&
          other.cy >= candMask.y &&
          other.cy <= candMask.y + candMask.h
        ) {
          claimed = true;
          break;
        }
      }
      if (claimed) continue;

      if (dx < bestDist) {
        bestDist = dx;
        bestMask = candMask;
      }
    }

    return bestMask;
  }

  function drawMaskSolidBubble(ctx, mask, r, g, b, luma) {
    const fr = luma >= 205 ? 255 : r;
    const fg = luma >= 205 ? 255 : g;
    const fb = luma >= 205 ? 255 : b;
    const off = document.createElement("canvas");
    off.width = mask.w;
    off.height = mask.h;
    const octx = off.getContext("2d");
    const imgData = octx.createImageData(mask.w, mask.h);
    const dst = imgData.data;
    const fm = mask.filledMask;
    for (let i = 0; i < fm.length; i++) {
      if (fm[i] === 1) {
        const p = i * 4;
        dst[p] = fr;
        dst[p + 1] = fg;
        dst[p + 2] = fb;
        dst[p + 3] = 255;
      }
    }
    octx.putImageData(imgData, 0, 0);
    if (mask.softEdge) {
      // Soft 2-3px feather into radiating lines, then opaque white core over original English letters
      ctx.save();
      ctx.filter = "blur(2.2px)";
      ctx.drawImage(off, mask.x, mask.y);
      ctx.filter = "none";
      ctx.drawImage(off, mask.x, mask.y);
      ctx.restore();
    } else {
      ctx.drawImage(off, mask.x, mask.y);
    }
  }

  function masksShareRegion(m1, m2) {
    if (!m1 || !m2) return false;
    const x1 = Math.max(m1.x, m2.x);
    const y1 = Math.max(m1.y, m2.y);
    const x2 = Math.min(m1.x + m1.w, m2.x + m2.w);
    const y2 = Math.min(m1.y + m1.h, m2.y + m2.h);
    if (x2 <= x1 || y2 <= y1) return false;
    let shared = 0;
    for (let gy = y1; gy < y2; gy += 2) {
      const r1 = (gy - m1.y) * m1.w;
      const r2 = (gy - m2.y) * m2.w;
      for (let gx = x1; gx < x2; gx += 2) {
        if (m1.filledMask[r1 + (gx - m1.x)] === 1 && m2.filledMask[r2 + (gx - m2.x)] === 1) {
          shared++;
        }
      }
    }
    return shared * 4 >= Math.min(m1.filledArea, m2.filledArea) * 0.15;
  }

  function buildSubMaskFromPixels(unionMask, memberTest) {
    const uw = unionMask.w;
    const uh = unionMask.h;
    const fm = unionMask.filledMask;
    let minRx = uw;
    let maxRx = -1;
    let minRy = uh;
    let maxRy = -1;

    for (let ry = 0; ry < uh; ry++) {
      const gy = unionMask.y + ry;
      const rowOff = ry * uw;
      for (let rx = 0; rx < uw; rx++) {
        if (fm[rowOff + rx] === 1 && memberTest(unionMask.x + rx, gy)) {
          if (rx < minRx) minRx = rx;
          if (rx > maxRx) maxRx = rx;
          if (ry < minRy) minRy = ry;
          if (ry > maxRy) maxRy = ry;
        }
      }
    }
    if (maxRx < minRx || maxRy < minRy) return null;

    const bw = maxRx - minRx + 1;
    const bh = maxRy - minRy + 1;
    const subMask = new Uint8Array(bw * bh);
    const rowLeft = new Int32Array(bh);
    const rowRight = new Int32Array(bh);
    let filledArea = 0;
    let sumX = 0;
    let sumY = 0;

    for (let sy = 0; sy < bh; sy++) {
      const ry = minRy + sy;
      const gy = unionMask.y + ry;
      const rowOff = ry * uw;
      let bestL = -1;
      let bestR = -1;
      let curL = -1;
      for (let sx = 0; sx < bw; sx++) {
        const rx = minRx + sx;
        const inside = fm[rowOff + rx] === 1 && memberTest(unionMask.x + rx, gy);
        if (inside) {
          subMask[sy * bw + sx] = 1;
          filledArea++;
          sumX += sx;
          sumY += sy;
          if (curL === -1) curL = sx;
        } else if (curL !== -1) {
          if (sx - 1 - curL > bestR - bestL) {
            bestL = curL;
            bestR = sx - 1;
          }
          curL = -1;
        }
      }
      if (curL !== -1 && bw - 1 - curL > bestR - bestL) {
        bestL = curL;
        bestR = bw - 1;
      }
      rowLeft[sy] = bestL;
      rowRight[sy] = bestR;
    }

    if (filledArea < 120) return null;
    const gx0 = unionMask.x + minRx;
    const gy0 = unionMask.y + minRy;
    return {
      x: gx0,
      y: gy0,
      w: bw,
      h: bh,
      filledMask: subMask,
      rowLeft,
      rowRight,
      filledArea,
      centroidX: gx0 + sumX / filledArea,
      centroidY: gy0 + sumY / filledArea
    };
  }

  /**
   * When 2+ dialogue boxes BFS into the SAME connected multi-lobe speech bubble,
   * keep the full union mask for Pass 1 erasure, but partition it into disjoint Voronoi
   * sub-masks (1 Lloyd refinement step + 3px gutter) so sibling texts NEVER collide!
   */
  function findUnclaimedCavityByShape(srcData, imgW, imgH, anchorBox, expectRect, claimedItems) {
    const cx = anchorBox.x + anchorBox.w / 2;
    const cy = anchorBox.y + anchorBox.h / 2;
    const stepX = Math.max(anchorBox.w * 0.95, imgW * 0.22);
    const stepY = Math.max(anchorBox.h * 0.95, imgH * 0.22);
    const probeW = Math.max(60, Math.round(anchorBox.w * 0.85));
    const probeH = Math.max(50, Math.round(anchorBox.h * 0.85));
    const dirs = [
      [1, 1],
      [0, 1],
      [-1, 1],
      [1, 0],
      [-1, 0],
      [1, -1],
      [0, -1],
      [-1, -1]
    ];
    let best = null;
    let bestDist = Infinity;
    for (const [dx, dy] of dirs) {
      const px = Math.max(0, Math.min(imgW - probeW, Math.round(cx + dx * stepX - probeW / 2)));
      const py = Math.max(0, Math.min(imgH - probeH, Math.round(cy + dy * stepY - probeH / 2)));
      if (whiteRatioInRect(srcData, imgW, imgH, px, py, probeW, probeH) < 0.35) continue;
      const cand = detectFullWhiteBubbleMask(
        srcData,
        imgW,
        imgH,
        { x: px, y: py, w: probeW, h: probeH },
        { maxAreaRatio: expectRect ? 0.42 : 0.18 }
      );
      if (!cand) continue;
      if (Number(cand.fillLuma || 0) < 200 || Number(cand.darkInteriorPixels || 0) < 18) continue;
      if (Boolean(cand.isRectangular) !== Boolean(expectRect)) continue;
      const overlapsClaimed = claimedItems.some((o) => o && !o.skipPass2 && o.mask && masksShareRegion(o.mask, cand));
      if (overlapsClaimed) continue;
      const dist = Math.hypot(cand.centroidX - cx, cand.centroidY - cy);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
    return best;
  }

  function resolveShapeAndDuplicateCollisions(items, srcData, imgW, imgH) {
    const normTxt = (t) => String(t || "").toLowerCase().replace(/[\s.,!?;:'"“”‘’…\-–—()\[\]]+/g, "");
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      if (!a || a.skipPass2) continue;
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j];
        if (!b || b.skipPass2) continue;

        const shareMask = a.mask && b.mask && masksShareRegion(a.mask, b.mask);
        const ox = Math.min(a.box.x + a.box.w, b.box.x + b.box.w) - Math.max(a.box.x, b.box.x);
        const oy = Math.min(a.box.y + a.box.h, b.box.y + b.box.h) - Math.max(a.box.y, b.box.y);
        const interArea = Math.max(0, ox) * Math.max(0, oy);
        const minBoxArea = Math.max(1, Math.min(a.box.w * a.box.h, b.box.w * b.box.h));
        const heavyOverlap = shareMask || interArea >= minBoxArea * 0.40;
        if (!heavyOverlap) continue;

        // 1. Suppress duplicate overlapping content with identical normalized text
        const na = normTxt(a.rawText);
        const nb = normTxt(b.rawText);
        if (na && nb && na === nb) {
          b.skipPass1 = true;
          b.skipPass2 = true;
          continue;
        }

        // 2. Shape mismatch colliding on the same cavity: keep the matching item and snap displaced item to its real cavity
        const isRectA = a.bgType === "narration_box";
        const isRectB = b.bgType === "narration_box";
        if (isRectA !== isRectB && (a.bgType === "solid_bubble" || b.bgType === "solid_bubble")) {
          const sharedMask = a.mask || b.mask;
          if (!sharedMask) continue;
          const cavityIsRect = Boolean(sharedMask.isRectangular);
          const keeper = isRectA === cavityIsRect ? a : b;
          const displaced = keeper === a ? b : a;
          const expectRect = displaced.bgType === "narration_box";
          const snap = findUnclaimedCavityByShape(
            srcData,
            imgW,
            imgH,
            keeper.box,
            expectRect,
            items.filter((it) => it !== displaced)
          );
          if (snap) {
            displaced.mask = snap;
            displaced.box = { x: snap.x, y: snap.y, w: snap.w, h: snap.h };
            displaced.bg = { r: snap.fillR, g: snap.fillG, b: snap.fillB, luma: snap.fillLuma };
            displaced.useEllipseOverride = !expectRect;
            displaced.softEdge = false;
          }
        }
      }
    }
  }

  /**
   * Snap displaced translations (whose AI box_2d missed the bubble and landed on hair/chin/open gap
   * with no mask or very few dark interior text pixels) onto the nearest unclaimed white speech bubble
   * that actually contains dark text strokes.
   */
  function snapDisplacedItemsToUnclaimedBubbles(items, srcData, imgW, imgH) {
    const inkDensity = (m) => {
      if (!m || !m.filledArea) return 0;
      return Number(m.darkInteriorPixels || 0) / Math.max(1, Number(m.filledArea));
    };
    const isValidBubbleMask = (it) => {
      if (!it || it.skipPass2 || !it.mask || it.bgType === "action_overlay") return false;
      const darkPx = Number(it.mask.darkInteriorPixels || 0);
      if (darkPx < 25) return false;
      const dens = inkDensity(it.mask);
      // Real speech bubbles have moderate ink density (text strokes on white).
      // Extremely sparse (<0.008) = blank face/white gap; extremely heavy (>0.34) = hair/screentone.
      if (dens < 0.008 || dens > 0.34) return false;
      return true;
    };

    const claimed = items.filter((it) => isValidBubbleMask(it));
    for (const it of items) {
      if (!it || it.skipPass2) continue;
      if (it.bgType === "narration_box") continue;
      if (isValidBubbleMask(it)) continue;

      const anchor = it.seedBox || it.box;
      if (!anchor || anchor.w < 12 || anchor.h < 12) continue;

      const snap = findUnclaimedCavityByShape(srcData, imgW, imgH, anchor, false, claimed);
      if (snap && Number(snap.darkInteriorPixels || 0) >= 28 && Number(snap.fillLuma || 0) >= 210) {
        const sdens = inkDensity(snap);
        if (sdens >= 0.01 && sdens <= 0.32) {
          // Ensure the snapped bubble isn't absurdly far away (> 42% of page dimension)
          const acx = anchor.x + anchor.w / 2;
          const acy = anchor.y + anchor.h / 2;
          const dist = Math.hypot(snap.centroidX - acx, snap.centroidY - acy);
          if (dist <= Math.max(imgW, imgH) * 0.42) {
            it.bgType = "solid_bubble";
            it.mask = snap;
            it.box = { x: snap.x, y: snap.y, w: snap.w, h: snap.h };
            it.useEllipseOverride = false;
            it.softEdge = false;
            claimed.push(it);
          }
        }
      }
    }
  }

  /**
   * Suppress hallucinated / duplicated open-text & monologue fragments across a page
   * (e.g. "TỚ CÓ THỂ KHIẾN MỌI NGƯỜI" appearing both on the chin and duplicated on the boy's shirt,
   * or "CHẮC CHẮN" duplicated under "CHẮC CHẮN LÀ...").
   * Skips very short natural exclamations (< 8 normalized chars like "Hả?", "Ừ.", "Này!").
   */
  function suppressDuplicateMonologueItems(items) {
    const norm = (t) =>
      String(t || "")
        .toLowerCase()
        .replace(/[.,!?;:'"“”‘’…\-–—()\[\]]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const tokenize = (t) => norm(t).split(" ").filter(Boolean);
    const candidateScore = (it) => {
      let s = 0;
      if (it.mask && it.bgType !== "action_overlay") {
        const dens = Number(it.mask.darkInteriorPixels || 0) / Math.max(1, Number(it.mask.filledArea || 1));
        if (dens >= 0.01 && dens <= 0.32) s += 100;
        else s += 40;
      }
      // Prefer the more complete sentence
      s += Math.min(80, norm(it.rawText).length);
      // Slight preference for tighter boxes over huge oversized boxes
      const area = Math.max(1, (it.box?.w || 1) * (it.box?.h || 1));
      s -= Math.min(20, area / 20000);
      return s;
    };

    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      if (!a || a.skipPass2) continue;
      const na = norm(a.rawText);
      const compactA = na.replace(/ /g, "");
      if (compactA.length < 8) continue;
      const wa = tokenize(a.rawText);
      if (wa.length < 2) continue;

      for (let j = i + 1; j < items.length; j++) {
        const b = items[j];
        if (!b || b.skipPass2) continue;
        const nb = norm(b.rawText);
        const compactB = nb.replace(/ /g, "");
        if (compactB.length < 8) continue;
        const wb = tokenize(b.rawText);
        if (wb.length < 2) continue;

        let isDup = false;
        if (compactA === compactB) {
          isDup = true;
        } else {
          const shortWords = wa.length <= wb.length ? wa : wb;
          const longSet = new Set(wa.length <= wb.length ? wb : wa);
          let overlap = 0;
          for (const w of shortWords) {
            if (longSet.has(w)) overlap++;
          }
          // Duplicate if >= 85% of the shorter text's words appear inside the longer text
          if (shortWords.length >= 2 && overlap / shortWords.length >= 0.85) {
            isDup = true;
          }
        }
        if (!isDup) continue;

        const scoreA = candidateScore(a);
        const scoreB = candidateScore(b);
        const loser = scoreA >= scoreB ? b : a;
        loser.skipPass1 = true;
        loser.skipPass2 = true;
        if (loser === a) break;
      }
    }
  }

  function partitionSharedMasks(items) {
    const maskItems = items.filter((it) => it.mask && !it.skipPass2);
    for (const it of maskItems) {
      it.textMask = it.mask;
      it.eraseMask = it.mask;
      it.skipPass1 = false;
      it.groupId = null;
      it.isColumnGroup = false;
    }
    if (maskItems.length < 2) return;

    const visited = new Set();
    let nextGroupId = 1;

    for (let i = 0; i < maskItems.length; i++) {
      if (visited.has(i)) continue;
      const cluster = [i];
      visited.add(i);
      let head = 0;
      while (head < cluster.length) {
        const cur = cluster[head++];
        for (let j = 0; j < maskItems.length; j++) {
          if (visited.has(j)) continue;
          if (masksShareRegion(maskItems[cur].mask, maskItems[j].mask)) {
            visited.add(j);
            cluster.push(j);
          }
        }
      }
      if (cluster.length < 2) continue;

      const groupId = nextGroupId++;
      const members = cluster.map((idx) => maskItems[idx]);
      // Pick the largest mask as the shared erasure mask (drawn once in Pass 1)
      let unionMask = members[0].mask;
      for (const m of members) {
        if (m.mask.filledArea > unionMask.filledArea) unionMask = m.mask;
      }
      members.forEach((m, mi) => {
        m.groupId = groupId;
        m.eraseMask = unionMask;
        m.skipPass1 = mi > 0;
      });

      // Initialize Voronoi anchors at each member's original AI seedBox center
      const seedCenters = members.map((m) => ({
        x: m.seedBox.x + m.seedBox.w / 2,
        y: m.seedBox.y + m.seedBox.h / 2
      }));
      const uw = unionMask.w;
      const uh = unionMask.h;
      const fm = unionMask.filledMask;
      const kCount = members.length;

      // Detect wide horizontal multi-column shout bubbles (e.g. 3 parallel vertical text columns)
      // and partition strictly along the X axis instead of 2D Voronoi (prevents 2x2 quadrant splits!).
      const xs = seedCenters.map((c) => c.x);
      const ys = seedCenters.map((c) => c.y);
      const spreadX = Math.max(...xs) - Math.min(...xs);
      const spreadY = Math.max(...ys) - Math.min(...ys);
      const sortedByX = Array.from({ length: kCount }, (_, idx) => idx).sort(
        (a, b) => seedCenters[a].x - seedCenters[b].x
      );
      let minGapX = Infinity;
      for (let s = 0; s < kCount - 1; s++) {
        const gap = seedCenters[sortedByX[s + 1]].x - seedCenters[sortedByX[s]].x;
        if (gap < minGapX) minGapX = gap;
      }
      const useVerticalColumns =
        ((uw >= uh * 1.05 && spreadX >= spreadY * 1.05) ||
          (kCount >= 3 && spreadX >= uw * 0.30 && spreadX >= spreadY * 0.9)) &&
        minGapX >= uw * 0.08;

      const owner = new Int16Array(uw * uh);
      owner.fill(-1);

      if (useVerticalColumns) {
        const minColW = Math.min(
          Math.floor(uw / kCount),
          Math.max(24, Math.floor((uw / kCount) * 0.65))
        );
        const splits = [];
        for (let s = 0; s < kCount - 1; s++) {
          const midSeed = (seedCenters[sortedByX[s]].x + seedCenters[sortedByX[s + 1]].x) / 2;
          const evenSplit = unionMask.x + ((s + 1) / kCount) * uw;
          let splitX = midSeed * 0.65 + evenSplit * 0.35;
          const lowBound = (s === 0 ? unionMask.x : splits[s - 1]) + minColW;
          const highBound = unionMask.x + uw - minColW * (kCount - 1 - s);
          if (splitX < lowBound) splitX = lowBound;
          if (splitX > highBound) splitX = highBound;
          splits.push(splitX);
        }
        const colLeft = [unionMask.x, ...splits];
        const colRight = [...splits, unionMask.x + uw];

        for (let ry = 0; ry < uh; ry++) {
          const rowOff = ry * uw;
          for (let rx = 0; rx < uw; rx++) {
            const fi = rowOff + rx;
            if (fm[fi] !== 1) continue;
            const gx = unionMask.x + rx;
            for (let c = 0; c < kCount; c++) {
              const lEdge = colLeft[c] + (c > 0 ? 2 : 0);
              const rEdge = colRight[c] - (c < kCount - 1 ? 2 : 0);
              if (gx >= lEdge && gx <= rEdge) {
                owner[fi] = sortedByX[c];
                break;
              }
            }
          }
        }
        for (let k = 0; k < kCount; k++) {
          members[k].isColumnGroup = true;
        }
      } else {
        // Initialize Voronoi anchors at each member's original AI seedBox center
        const anchors = seedCenters.map((c) => ({ x: c.x, y: c.y }));

        // If two seed centers collapsed nearly on top of each other, nudge them apart along the longer axis
        const useX = uw >= uh;
        for (let a = 0; a < anchors.length; a++) {
          for (let b = a + 1; b < anchors.length; b++) {
            if (Math.hypot(anchors[a].x - anchors[b].x, anchors[a].y - anchors[b].y) < 12) {
              const delta = (useX ? uw : uh) * 0.25;
              if (useX) {
                anchors[a].x -= delta;
                anchors[b].x += delta;
              } else {
                anchors[a].y -= delta;
                anchors[b].y += delta;
              }
            }
          }
        }

        // Pass A: Voronoi assignment + 1 Lloyd relaxation step (blend 70% centroid + 30% original seed)
        const sumX = new Float64Array(kCount);
        const sumY = new Float64Array(kCount);
        const counts = new Int32Array(kCount);
        for (let ry = 0; ry < uh; ry++) {
          const gy = unionMask.y + ry;
          const rowOff = ry * uw;
          for (let rx = 0; rx < uw; rx++) {
            if (fm[rowOff + rx] !== 1) continue;
            const gx = unionMask.x + rx;
            let bestK = 0;
            let bestD2 = Infinity;
            for (let k = 0; k < kCount; k++) {
              const dx = gx - anchors[k].x;
              const dy = gy - anchors[k].y;
              const d2 = dx * dx + dy * dy;
              if (d2 < bestD2) {
                bestD2 = d2;
                bestK = k;
              }
            }
            sumX[bestK] += gx;
            sumY[bestK] += gy;
            counts[bestK]++;
          }
        }
        for (let k = 0; k < kCount; k++) {
          if (counts[k] > 0) {
            const cx = sumX[k] / counts[k];
            const cy = sumY[k] / counts[k];
            anchors[k].x = cx * 0.7 + seedCenters[k].x * 0.3;
            anchors[k].y = cy * 0.7 + seedCenters[k].y * 0.3;
          }
        }

        // Pass B: Final disjoint sub-mask owner map with a 3px neutral gutter between sibling lobes
        for (let ry = 0; ry < uh; ry++) {
          const gy = unionMask.y + ry;
          const rowOff = ry * uw;
          for (let rx = 0; rx < uw; rx++) {
            const fi = rowOff + rx;
            if (fm[fi] !== 1) continue;
            const gx = unionMask.x + rx;
            let bestK = 0;
            let d1 = Infinity;
            let d2 = Infinity;
            for (let k = 0; k < kCount; k++) {
              const dx = gx - anchors[k].x;
              const dy = gy - anchors[k].y;
              const distSq = dx * dx + dy * dy;
              if (distSq < d1) {
                d2 = d1;
                d1 = distSq;
                bestK = k;
              } else if (distSq < d2) {
                d2 = distSq;
              }
            }
            if (Math.sqrt(d2) - Math.sqrt(d1) >= 3) {
              owner[fi] = bestK;
            }
          }
        }
      }

      for (let k = 0; k < kCount; k++) {
        const subMask = buildSubMaskFromPixels(unionMask, (gx, gy) => {
          const rx = gx - unionMask.x;
          const ry = gy - unionMask.y;
          return owner[ry * uw + rx] === k;
        });
        if (subMask) {
          members[k].textMask = subMask;
          members[k].box = { x: subMask.x, y: subMask.y, w: subMask.w, h: subMask.h };
        }
      }
    }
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

  function drawCleanSolidBubble(ctx, x, y, w, h, r, g, b, luma, useEllipse = false, softEdge = false) {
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
    if (softEdge) {
      ctx.shadowColor = `rgb(${fr},${fg},${fb})`;
      ctx.shadowBlur = 4;
    }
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
        lineHeightRatio: style === "action" ? 1.22 : 1.24,
        uppercase: style === "action" || style === "dialogue"
      };
    }

    if (style === "skill") {
      return {
        family: '"ComicSkill", "Georgia", serif',
        weight: "700",
        italic: true,
        lineHeightRatio: 1.24,
        uppercase: false
      };
    }
    if (style === "action") {
      return {
        family: '"ComicAction", "Impact", sans-serif',
        weight: "800",
        italic: true,
        lineHeightRatio: 1.22,
        uppercase: true
      };
    }
    if (style === "narration") {
      return {
        family: '"ComicDialogue", "Segoe UI", sans-serif',
        weight: "700",
        italic: false,
        lineHeightRatio: 1.26,
        uppercase: false
      };
    }
    // Generous Vietnamese line height (1.24) prevents stacked diacritics (Ệ, Ắ, Ở, Ứ, Ổ, ẵ, ữ, Đ) from colliding
    return {
      family: '"ComicDialogue", "Segoe UI", sans-serif',
      weight: "700",
      italic: false,
      lineHeightRatio: 1.24,
      uppercase: true
    };
  }

  function makeFontString(spec, sizePx) {
    return `${spec.italic ? "italic " : ""}${spec.weight} ${sizePx}px ${spec.family}`;
  }

  /**
   * Pack words into lines whose max width can vary per line (ellipse chords / mask spans).
   * Words longer than a whole line are broken character-by-character instead of overflowing the bubble.
   */
  function packWordsIntoLineWidths(ctx, paragraphs, availWidths, size) {
    const minLineW = Math.max(4, size * 0.8);
    const lines = [];
    for (const words of paragraphs) {
      let wi = 0;
      let carry = "";
      while (wi < words.length || carry) {
        if (lines.length >= availWidths.length) return null;
        const avail = availWidths[lines.length];
        if (avail <= minLineW) return null;
        const fits = (s) => ctx.measureText(s).width <= avail;
        let line = "";
        if (carry) {
          if (fits(carry)) {
            line = carry;
            carry = "";
          } else {
            let take = 0;
            for (let i = 1; i <= carry.length; i++) {
              if (fits(carry.slice(0, i))) take = i;
              else break;
            }
            if (take === 0) return null;
            lines.push(carry.slice(0, take));
            carry = carry.slice(take);
            continue;
          }
        }
        while (wi < words.length) {
          const w = words[wi];
          if (!line && !fits(w)) {
            // Prefer shrinking font slightly (return null) over chopping a word/honorific mid-syllable.
            // Only split a hyphenated token cleanly right AFTER the hyphen (e.g. "HOUJOU-" / "SAN,").
            const dashIdx = w.indexOf("-");
            if (dashIdx > 0 && dashIdx < w.length - 1) {
              const left = w.slice(0, dashIdx + 1);
              if (fits(left)) {
                line = left;
                carry = w.slice(dashIdx + 1);
                wi++;
                break;
              }
            }
            return null;
          }
          const cand = line ? `${line} ${w}` : w;
          if (fits(cand)) {
            line = cand;
            wi++;
          } else {
            break;
          }
        }
        if (!line) return null;
        lines.push(line);
      }
    }
    return lines;
  }

  function wrapLines(ctx, text, maxWidth) {
    const paragraphs = String(text || "")
      .split(/\r?\n/)
      .map((p) => p.trim().split(/\s+/).filter(Boolean))
      .filter((arr) => arr.length > 0);
    if (!paragraphs.length) return [String(text || "")];
    const lines = [];
    for (const words of paragraphs) {
      let wi = 0;
      let carry = "";
      while (wi < words.length || carry) {
        const fits = (s) => ctx.measureText(s).width <= maxWidth;
        let line = "";
        if (carry) {
          if (fits(carry)) {
            line = carry;
            carry = "";
          } else {
            let take = 0;
            for (let i = 1; i <= carry.length; i++) {
              if (fits(carry.slice(0, i))) take = i;
              else break;
            }
            if (take === 0) take = 1;
            lines.push(carry.slice(0, take));
            carry = carry.slice(take);
            continue;
          }
        }
        while (wi < words.length) {
          const w = words[wi];
          if (!line && !fits(w)) {
            let take = 0;
            for (let i = 1; i <= w.length; i++) {
              if (fits(w.slice(0, i))) take = i;
              else break;
            }
            if (take === 0) take = 1;
            line = w.slice(0, take);
            carry = w.slice(take);
            wi++;
            break;
          }
          const cand = line ? `${line} ${w}` : w;
          if (fits(cand)) {
            line = cand;
            wi++;
          } else {
            break;
          }
        }
        if (line) lines.push(line);
        else if (carry) {
          lines.push(carry);
          carry = "";
        }
      }
    }
    return lines.length ? lines : [String(text || "")];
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

  function boxUniformityRatio(srcData, imgW, imgH, x, y, w, h, refLuma, opts = {}) {
    const x1 = Math.max(0, Math.floor(x));
    const y1 = Math.max(0, Math.floor(y));
    const x2 = Math.min(imgW - 1, Math.ceil(x + w));
    const y2 = Math.min(imgH - 1, Math.ceil(y + h));
    if (x2 <= x1 || y2 <= y1) return 0;
    const stepX = Math.max(1, Math.floor((x2 - x1) / 12));
    const stepY = Math.max(1, Math.floor((y2 - y1) / 12));
    const tol = Number.isFinite(opts.tol) ? opts.tol : 30;
    const maxSpread = Number.isFinite(opts.maxSpread) ? opts.maxSpread : 60;
    let match = 0;
    let total = 0;
    for (let py = y1; py <= y2; py += stepY) {
      for (let px = x1; px <= x2; px += stepX) {
        const i = (py * imgW + px) * 4;
        const r = srcData[i];
        const g = srcData[i + 1];
        const b = srcData[i + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const spread = Math.max(r, g, b) - Math.min(r, g, b);
        total++;
        if (Math.abs(luma - refLuma) <= tol && spread <= maxSpread) match++;
      }
    }
    return total > 0 ? match / total : 0;
  }

  function darkRatioInRect(srcData, imgW, imgH, x, y, w, h, maxLuma = 110) {
    const x1 = Math.max(0, Math.floor(x));
    const y1 = Math.max(0, Math.floor(y));
    const x2 = Math.min(imgW - 1, Math.ceil(x + w));
    const y2 = Math.min(imgH - 1, Math.ceil(y + h));
    if (x2 <= x1 || y2 <= y1) return 0;
    const stepX = Math.max(1, Math.floor((x2 - x1) / 14));
    const stepY = Math.max(1, Math.floor((y2 - y1) / 14));
    let dark = 0;
    let total = 0;
    for (let py = y1; py <= y2; py += stepY) {
      for (let px = x1; px <= x2; px += stepX) {
        const i = (py * imgW + px) * 4;
        const luma = 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
        total++;
        if (luma <= maxLuma) dark++;
      }
    }
    return total > 0 ? dark / total : 0;
  }

  /**
   * Fallback detector for dark-filled bubbles with light text whose dark fill connects to
   * panel borders/black artwork (so BFS flood-fill would leak). Locates a cluster of light text
   * strokes surrounded by dark pixels INSIDE the AI seed box, then fits an ellipse around it.
   */
  function detectDarkBubbleBounds(srcData, imgW, imgH, seedBox) {
    const padX = Math.max(Math.round(seedBox.w * 0.12), 10);
    const padY = Math.max(Math.round(seedBox.h * 0.12), 10);
    const winX1 = Math.max(0, Math.floor(seedBox.x - padX));
    const winY1 = Math.max(0, Math.floor(seedBox.y - padY));
    const winX2 = Math.min(imgW - 1, Math.ceil(seedBox.x + seedBox.w + padX));
    const winY2 = Math.min(imgH - 1, Math.ceil(seedBox.y + seedBox.h + padY));
    const winW = winX2 - winX1 + 1;
    const winH = winY2 - winY1 + 1;
    if (winW < 16 || winH < 16) return null;

    const lumaAt = (lx, ly) => {
      const i = ((winY1 + ly) * imgW + (winX1 + lx)) * 4;
      return 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
    };
    const r = Math.max(2, Math.min(5, Math.round(Math.min(seedBox.w, seedBox.h) * 0.045)));
    const dirs = [
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
      [-1, -1],
      [0, -1],
      [1, -1]
    ];
    // Candidates must lie inside the AI seed box (allow small tolerance) so adjacent dark artwork is ignored
    const boxLx1 = Math.max(0, Math.floor(seedBox.x - winX1) - 2);
    const boxLy1 = Math.max(0, Math.floor(seedBox.y - winY1) - 2);
    const boxLx2 = Math.min(winW - 1, Math.ceil(seedBox.x + seedBox.w - winX1) + 2);
    const boxLy2 = Math.min(winH - 1, Math.ceil(seedBox.y + seedBox.h - winY1) + 2);

    const candIdx = [];
    const candGrid = new Uint8Array(winW * winH);
    for (let ly = boxLy1; ly <= boxLy2; ly++) {
      for (let lx = boxLx1; lx <= boxLx2; lx++) {
        if (lumaAt(lx, ly) < 165) continue;
        let dark = 0;
        let total = 0;
        for (const [dx, dy] of dirs) {
          for (let k = 1; k <= 2; k++) {
            const ix = Math.min(winW - 1, Math.max(0, Math.round(lx + (dx * r * k) / 2)));
            const iy = Math.min(winH - 1, Math.max(0, Math.round(ly + (dy * r * k) / 2)));
            total++;
            if (lumaAt(ix, iy) <= 118) dark++;
          }
        }
        if (total && dark / total >= 0.6) {
          const gi = ly * winW + lx;
          candGrid[gi] = 1;
          candIdx.push(gi);
        }
      }
    }
    if (candIdx.length < 24) return null;

    // Cluster candidate text pixels (tolerant to letter/line spacing), pick largest cluster
    const gap = Math.max(7, Math.min(12, Math.round(Math.min(seedBox.w, seedBox.h) * 0.11)));
    const visited = new Uint8Array(winW * winH);
    let bestCluster = null;
    const stack = [];
    for (const start of candIdx) {
      if (visited[start]) continue;
      visited[start] = 1;
      stack.length = 0;
      stack.push(start);
      const cluster = [];
      while (stack.length) {
        const cur = stack.pop();
        cluster.push(cur);
        const cx = cur % winW;
        const cy = (cur - cx) / winW;
        const x1 = Math.max(0, cx - gap);
        const x2 = Math.min(winW - 1, cx + gap);
        const y1 = Math.max(0, cy - gap);
        const y2 = Math.min(winH - 1, cy + gap);
        for (let yy = y1; yy <= y2; yy++) {
          const row = yy * winW;
          for (let xx = x1; xx <= x2; xx++) {
            const ni = row + xx;
            if (candGrid[ni] && !visited[ni]) {
              visited[ni] = 1;
              stack.push(ni);
            }
          }
        }
      }
      if (!bestCluster || cluster.length > bestCluster.length) bestCluster = cluster;
    }
    if (!bestCluster || bestCluster.length < 24) return null;

    let tx1 = winW;
    let tx2 = -1;
    let ty1 = winH;
    let ty2 = -1;
    for (const gi of bestCluster) {
      const lx = gi % winW;
      const ly = (gi - lx) / winW;
      if (lx < tx1) tx1 = lx;
      if (lx > tx2) tx2 = lx;
      if (ly < ty1) ty1 = ly;
      if (ly > ty2) ty2 = ly;
    }
    const textW = tx2 - tx1 + 1;
    const textH = ty2 - ty1 + 1;
    if (textW < 8 || textH < 5) return null;
    if (bestCluster.length < textW * textH * 0.05) return null;

    // Estimate bubble oval around text block: ~46% of text block size margin on all sides
    const padOutX = Math.max(10, Math.round(textW * 0.46));
    const padOutY = Math.max(8, Math.round(textH * 0.46));
    const bx1 = Math.max(0, winX1 + tx1 - padOutX);
    const by1 = Math.max(0, winY1 + ty1 - padOutY);
    const bx2 = Math.min(imgW - 1, winX1 + tx2 + padOutX);
    const by2 = Math.min(imgH - 1, winY1 + ty2 + padOutY);
    const bw = bx2 - bx1 + 1;
    const bh = by2 - by1 + 1;
    if (bw < 18 || bh < 16) return null;
    if (bw * bh > imgW * imgH * 0.12) return null;

    // Estimate dark fill color from dark pixels inside detected bounds
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let sl = 0;
    let sn = 0;
    const stepX = Math.max(1, Math.floor(bw / 12));
    const stepY = Math.max(1, Math.floor(bh / 12));
    for (let py = Math.floor(by1); py <= by2; py += stepY) {
      for (let px = Math.floor(bx1); px <= bx2; px += stepX) {
        const i = (py * imgW + px) * 4;
        const R = srcData[i];
        const G = srcData[i + 1];
        const B = srcData[i + 2];
        const luma = 0.299 * R + 0.587 * G + 0.114 * B;
        if (luma <= 115) {
          sr += R;
          sg += G;
          sb += B;
          sl += luma;
          sn++;
        }
      }
    }
    if (sn < 8) return null;
    const fillLuma = sl / sn;
    if (fillLuma > 115) return null;

    return {
      x: bx1,
      y: by1,
      w: bw,
      h: bh,
      fillR: Math.round(sr / sn),
      fillG: Math.round(sg / sn),
      fillB: Math.round(sb / sn),
      fillLuma
    };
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

    // Fallback expansion when BFS mask wasn't found (bounded by dark bubble outlines, no 1.18x cap)
    if (bestScore >= 0.52) {
      const bg = { r: 255, g: 255, b: 255, luma: 255 };
      const expanded = expandBubbleBounds(srcData, imgW, imgH, bestX, bestY, rawW, rawH, bg);
      if (whiteRatioInRect(srcData, imgW, imgH, expanded.x, expanded.y, expanded.w, expanded.h) >= 0.62) {
        return expanded;
      }
    }
    return { x: bestX, y: bestY, w: rawW, h: rawH, forceOverlay: false };
  }

  function expandBoxByPercent(box, pct, imgW, imgH, srcData = null) {
    const clampedPct = Math.min(0.06, Math.max(0, pct));
    const padX = box.w * (clampedPct / 2);
    const padY = box.h * (clampedPct / 2);
    const x1 = Math.max(0, box.x - padX);
    const y1 = Math.max(0, box.y - padY);
    const x2 = Math.min(imgW, box.x + box.w + padX);
    const y2 = Math.min(imgH, box.y + box.h + padY);
    const candidate = { x: x1, y: y1, w: Math.max(20, x2 - x1), h: Math.max(18, y2 - y1) };
    if (srcData) {
      const beforeWhite = whiteRatioInRect(srcData, imgW, imgH, box.x, box.y, box.w, box.h);
      const afterWhite = whiteRatioInRect(srcData, imgW, imgH, candidate.x, candidate.y, candidate.w, candidate.h);
      // Do not expand if doing so pulls dark line-art / open-bubble background into the white fill zone
      if (afterWhite < 0.66 || afterWhite < beforeWhite - 0.08) {
        return box;
      }
    }
    return candidate;
  }

  /**
   * Detect whether a very wide box actually contains a vertical divider / pinch bridge between two lobes.
   * Prevents splitting normal wide single speech bubbles in half!
   */
  function findVerticalBubbleDividerX(srcData, imgW, imgH, box) {
    if (!srcData) return null;
    const xStart = Math.max(0, Math.floor(box.x + box.w * 0.36));
    const xEnd = Math.min(imgW - 1, Math.ceil(box.x + box.w * 0.64));
    const yTop = Math.max(0, Math.floor(box.y + box.h * 0.12));
    const yBot = Math.min(imgH - 1, Math.ceil(box.y + box.h * 0.88));
    if (xEnd <= xStart || yBot <= yTop) return null;

    let bestX = null;
    let bestDarkScore = 0;
    const stepY = Math.max(1, Math.floor((yBot - yTop) / 20));
    for (let px = xStart; px <= xEnd; px += 2) {
      let dark = 0;
      let samples = 0;
      for (let py = yTop; py <= yBot; py += stepY) {
        samples++;
        const i = (py * imgW + px) * 4;
        const luma = 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
        if (luma < 115) dark++;
      }
      // Look for an explicit vertical outline/pinch (top/bottom border indent or vertical divider >= 48% dark)
      const ratio = samples > 0 ? dark / samples : 0;
      if (ratio >= 0.48 && ratio > bestDarkScore) {
        bestDarkScore = ratio;
        bestX = px;
      }
    }
    return bestX;
  }

  /**
   * Conservative safety net: ONLY split an ultra-wide box (w > h * 2.1) when original pixels confirm
   * a vertical divider/pinch between 2 connected lobes. Otherwise keep intact as 1 bubble.
   */
  function splitMergedBubbleIfNeeded(box, text, bgType, readingOrder = "RTL", srcData = null, imgW = 0, imgH = 0) {
    if (bgType !== "solid_bubble") return [{ box, text }];
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    if (box.w <= box.h * 2.1 || words.length < 10) return [{ box, text }];

    const dividerX = findVerticalBubbleDividerX(srcData, imgW, imgH, box);
    if (dividerX === null) {
      return [{ box, text }];
    }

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
    const leftBox = { x: box.x, y: box.y, w: Math.max(24, dividerX - halfGap - box.x), h: box.h };
    const rightBox = { x: dividerX + halfGap, y: box.y, w: Math.max(24, box.x + box.w - (dividerX + halfGap)), h: box.h };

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
  function deoverlapBoxes(items, imgW = Infinity, imgH = Infinity) {
    const gap = 3;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < items.length; i++) {
        if (items[i].skipPass2) continue;
        for (let j = i + 1; j < items.length; j++) {
          if (items[j].skipPass2) continue;
          // Independent BFS masks have exact non-rectangular shapes -> never clip their bounding boxes unless they share mask pixels
          const hasMaskI = Boolean(items[i].mask);
          const hasMaskJ = Boolean(items[j].mask);
          if (hasMaskI && hasMaskJ) continue;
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

          // When ONLY ONE item has a BFS mask, never mutate the masked item's box (Pass 2C draws using textMask!)
          // -> place movable cleanly outside fixed (picks closest valid side even when movable starts completely inside fixed).
          if (hasMaskI !== hasMaskJ) {
            const fixed = hasMaskI ? a : b;
            const movable = hasMaskI ? b : a;
            const mcx = hasMaskI ? bcx : acx;
            const mcy = hasMaskI ? bcy : acy;
            const maxW = Number.isFinite(imgW) ? imgW : Infinity;
            const maxH = Number.isFinite(imgH) ? imgH : Infinity;
            const candPlacements = [
              { x: fixed.x - gap - movable.w, y: movable.y, w: movable.w, h: movable.h },
              { x: fixed.x + fixed.w + gap, y: movable.y, w: movable.w, h: movable.h },
              { x: movable.x, y: fixed.y - gap - movable.h, w: movable.w, h: movable.h },
              { x: movable.x, y: fixed.y + fixed.h + gap, w: movable.w, h: movable.h }
            ].filter(
              (c) => c.x >= 0 && c.y >= 0 && c.x + c.w <= maxW && c.y + c.h <= maxH
            );
            if (candPlacements.length > 0) {
              let bestP = candPlacements[0];
              let bestD = Infinity;
              for (const c of candPlacements) {
                const d = Math.hypot(c.x + c.w / 2 - mcx, c.y + c.h / 2 - mcy);
                if (d < bestD) {
                  bestD = d;
                  bestP = c;
                }
              }
              movable.x = bestP.x;
              movable.y = bestP.y;
            } else if (fracX <= fracY) {
              const fcx = hasMaskI ? acx : bcx;
              if (mcx < fcx) {
                movable.w = Math.max(24, fixed.x - gap - movable.x);
              } else {
                const newX = Math.min(movable.x + movable.w - 24, fixed.x + fixed.w + gap);
                movable.w = Math.max(24, movable.x + movable.w - newX);
                movable.x = newX;
              }
            } else {
              const fcy = hasMaskI ? acy : bcy;
              if (mcy < fcy) {
                movable.h = Math.max(20, fixed.y - gap - movable.y);
              } else {
                const newY = Math.min(movable.y + movable.h - 20, fixed.y + fixed.h + gap);
                movable.h = Math.max(20, movable.y + movable.h - newY);
                movable.y = newY;
              }
            }
            continue;
          }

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
  }

  function measureVerticalGlyphSpan(ctx, size) {
    const m = ctx.measureText("ĐẮỆỞỨỔẴỮAgp");
    const ascent = Number(m.actualBoundingBoxAscent) > 0 ? m.actualBoundingBoxAscent : size * 0.84;
    const descent = Number(m.actualBoundingBoxDescent) > 0 ? m.actualBoundingBoxDescent : size * 0.26;
    return { ascent, descent };
  }

  /**
   * Wrap words inside an elliptical speech bubble using exact ellipse chord widths per line,
   * so top & bottom lines automatically narrow and NEVER get corner-clipped by ctx.clip().
   */
  function tryWrapInEllipse(ctx, text, size, lineH, maxW, maxH, relaxed = false) {
    const rx = maxW / 2;
    const ry = maxH / 2;
    if (rx <= 4 || ry <= 4) return { fits: false, lines: [text] };

    const { ascent, descent } = measureVerticalGlyphSpan(ctx, size);
    const paragraphs = String(text || "")
      .split(/\r?\n/)
      .map((p) => p.trim().split(/\s+/).filter(Boolean))
      .filter((arr) => arr.length > 0);
    if (!paragraphs.length) return { fits: true, lines: [""] };

    const inset = relaxed ? 1.0 : 0.97;
    const maxLinesPossible = Math.max(1, Math.floor((maxH - (ascent + descent) + lineH) / lineH));
    const chordAtLine = (lineIdx, totalLines) => {
      const yCenter = (lineIdx - (totalLines - 1) / 2) * lineH;
      const yTop = Math.abs(yCenter - ascent * 0.52);
      const yBot = Math.abs(yCenter + descent * 0.55);
      const yExt = Math.max(yTop, yBot);
      const normY = yExt / Math.max(1, ry);
      if (normY >= 0.985) return 0;
      return 2 * rx * Math.sqrt(Math.max(0, 1 - normY * normY)) * inset;
    };

    for (let targetN = 1; targetN <= maxLinesPossible; targetN++) {
      const blockH = (targetN - 1) * lineH + ascent + descent;
      if (blockH > maxH) break;
      const availWidths = [];
      for (let i = 0; i < targetN; i++) availWidths.push(chordAtLine(i, targetN));
      const packed = packWordsIntoLineWidths(ctx, paragraphs, availWidths, size);
      if (!packed || packed.length > targetN) continue;

      // Re-verify against actual packed.length chords (fewer lines sit closer to center = wider chords)
      const actualN = packed.length;
      const actualH = (actualN - 1) * lineH + ascent + descent;
      let allValid = actualH <= maxH;
      for (let i = 0; i < actualN && allValid; i++) {
        if (ctx.measureText(packed[i]).width > chordAtLine(i, actualN) + 0.5) {
          allValid = false;
        }
      }
      if (allValid) return { fits: true, lines: packed };
    }

    // Fallback layout when size is too big to fit inside ellipse
    const fallbackLines = wrapLinesBalanced(ctx, text, maxW * 0.82);
    return { fits: false, lines: fallbackLines };
  }

  /**
   * Wrap words directly inside the exact BFS filledMask horizontal spans [rowLeft[y]..rowRight[y]],
   * centering vertically around the mask's true centroid and horizontally per line!
   */
  function tryWrapInMask(ctx, text, size, lineH, mask, relaxed = false) {
    const { ascent, descent } = measureVerticalGlyphSpan(ctx, size);
    const paragraphs = String(text || "")
      .split(/\r?\n/)
      .map((p) => p.trim().split(/\s+/).filter(Boolean))
      .filter((arr) => arr.length > 0);
    if (!paragraphs.length) return { fits: true, lines: [""], lineCxs: [mask.centroidX], startY: mask.centroidY };

    const padY = Math.max(relaxed ? 1 : 3, Math.round(mask.h * (relaxed ? 0.02 : 0.06)));
    const usableH = Math.max(8, mask.h - padY * 2);
    const maxLinesPossible = Math.max(1, Math.floor((usableH - (ascent + descent) + lineH) / lineH));

    // Sample the narrowest horizontal span [minL, maxR] across the vertical glyph band of a line at local yCenter
    const spanAtLocalY = (lyCenter) => {
      const y1 = Math.max(0, Math.floor(lyCenter - ascent * (relaxed ? 0.5 : 0.56)));
      const y2 = Math.min(mask.h - 1, Math.ceil(lyCenter + descent * (relaxed ? 0.55 : 0.62)));
      if (y2 < y1) return { width: 0, cx: mask.centroidX };
      let minL = 0;
      let maxR = mask.w - 1;
      let validRows = 0;
      for (let ry = y1; ry <= y2; ry++) {
        const rl = mask.rowLeft[ry];
        const rr = mask.rowRight[ry];
        if (rl < 0 || rr <= rl) return { width: 0, cx: mask.centroidX };
        if (validRows === 0 || rl > minL) minL = rl;
        if (validRows === 0 || rr < maxR) maxR = rr;
        validRows++;
      }
      if (!validRows || maxR <= minL) return { width: 0, cx: mask.centroidX };
      const rawSpan = maxR - minL + 1;
      // Safety margin keeps letters cleanly inside black ink outline (relaxed only as last resort)
      const safeW = Math.max(0, rawSpan * (relaxed ? 0.96 : 0.86));
      const cx = mask.x + (minL + maxR) / 2;
      return { width: safeW, cx };
    };

    const localCentroidY = mask.centroidY - mask.y;

    for (let targetN = 1; targetN <= maxLinesPossible; targetN++) {
      const blockH = (targetN - 1) * lineH + ascent + descent;
      if (blockH > usableH) break;

      const minCenterY = padY + blockH / 2;
      const maxCenterY = mask.h - padY - blockH / 2;
      const centerY = Math.max(minCenterY, Math.min(maxCenterY, localCentroidY));
      const firstLineLocalY = centerY - ((targetN - 1) * lineH) / 2;

      const availWidths = [];
      for (let i = 0; i < targetN; i++) availWidths.push(spanAtLocalY(firstLineLocalY + i * lineH).width);
      const packed = packWordsIntoLineWidths(ctx, paragraphs, availWidths, size);
      if (!packed || packed.length > targetN) continue;

      const actualN = packed.length;
      const actualBlockH = (actualN - 1) * lineH + ascent + descent;
      const aCenterY = Math.max(
        padY + actualBlockH / 2,
        Math.min(mask.h - padY - actualBlockH / 2, localCentroidY)
      );
      const aFirstLocalY = aCenterY - ((actualN - 1) * lineH) / 2;
      const finalCxs = [];
      let allValid = actualBlockH <= usableH;
      for (let i = 0; i < actualN && allValid; i++) {
        const sp = spanAtLocalY(aFirstLocalY + i * lineH);
        if (ctx.measureText(packed[i]).width > sp.width + 0.5) {
          allValid = false;
        } else {
          finalCxs.push(sp.cx);
        }
      }
      if (allValid) {
        return {
          fits: true,
          lines: packed,
          lineCxs: finalCxs,
          startY: mask.y + aFirstLocalY
        };
      }
    }

    const fallbackLines = wrapLinesBalanced(ctx, text, Math.max(20, mask.w * 0.78));
    return {
      fits: false,
      lines: fallbackLines,
      lineCxs: fallbackLines.map(() => mask.centroidX),
      startY: mask.centroidY - ((fallbackLines.length - 1) * lineH) / 2
    };
  }

  function fitTextToBox(
    ctx,
    text,
    spec,
    maxW,
    maxH,
    globalScale = 1.0,
    bubbleScale = 1.0,
    imgW = 900,
    isEmphasis = false,
    isOval = false,
    mask = null,
    maxSizeCap = null,
    minSizeOverride = null
  ) {
    // Generous caps (0.045 dialogue / 0.056 action; boosted slightly on 4-koma) so lettering is bold & PC-readable
    const isBoosted = Boolean(minSizeOverride && Number.isFinite(minSizeOverride));
    const capRatio = isEmphasis ? (isBoosted ? 0.058 : 0.056) : (isBoosted ? 0.048 : 0.045);
    const capMax = isEmphasis ? 54 : 44;
    const pageCap = Math.max(20, Math.min(capMax, Math.round(imgW * capRatio)));
    const effArea = mask ? mask.filledArea : maxW * maxH;
    const areaFactor = isEmphasis ? 1.06 : 0.98;
    const areaEstimate = Math.round(Math.sqrt(effArea / Math.max(6, text.length * 0.74)) * areaFactor);
    // Legibility floor scaled to source image width so text stays readable when the image is downscaled on screen
    // (e.g. 1114px source shown at ~723px -> 0.65x; old fixed 10px floor became ~6.5px on screen).
    const requestedMin = isBoosted ? Math.round(minSizeOverride) : Math.round(imgW * (isEmphasis ? 0.019 : 0.0155));
    const preferredMin = Math.max(10, Math.min(isEmphasis ? 24 : 20, requestedMin));
    // Last-resort floor (only for extreme cases like tiny bubbles with long text) to guarantee zero clipping
    const hardMin = Math.max(6, Math.min(preferredMin, Math.round(imgW * 0.0075)));
    const lineHeightSoft = spec.lineHeightRatio;
    const lineHeightTight = Math.min(spec.lineHeightRatio, 1.12);

    const startSize = Math.max(
      Math.max(14, hardMin),
      Math.max(Math.min(pageCap, areaEstimate * 1.18), Math.min(pageCap, areaEstimate)) * globalScale * bubbleScale
    );
    const roundedStart = Math.min(capMax, Math.max(hardMin, Math.round(startSize)));

    const evalAtSize = (size, relaxed) => {
      ctx.font = makeFontString(spec, size);
      const lineH = size * (relaxed ? lineHeightTight : lineHeightSoft);
      if (mask) {
        const res = tryWrapInMask(ctx, text, size, lineH, mask, relaxed);
        return { fits: res.fits, size, lines: res.lines, lineH, lineCxs: res.lineCxs, startY: res.startY };
      }
      if (isOval) {
        const res = tryWrapInEllipse(ctx, text, size, lineH, maxW, maxH, relaxed);
        return { fits: res.fits, size, lines: res.lines, lineH };
      }
      const lines = wrapLinesBalanced(ctx, text, maxW);
      const { ascent, descent } = measureVerticalGlyphSpan(ctx, size);
      const totalH = (lines.length - 1) * lineH + ascent + descent;
      const widest = lines.reduce((m, ln) => Math.max(m, ctx.measureText(ln).width), 0);
      return {
        fits: totalH <= maxH && widest <= maxW,
        size,
        lines,
        lineH
      };
    };

    // Binary search largest font size in [hardMin, hi] that cleanly fits (respecting optional sibling maxSizeCap).
    // Sizes below preferredMin use relaxed line-height/insets so text shrinks to fit instead of overflowing.
    let lo = hardMin;
    let hi = Math.max(hardMin, roundedStart);
    if (maxSizeCap && Number.isFinite(maxSizeCap)) {
      hi = Math.max(hardMin, Math.min(hi, Math.round(maxSizeCap)));
    }
    let bestFit = null;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidate = evalAtSize(mid, mid < preferredMin);
      if (candidate.fits) {
        bestFit = {
          size: candidate.size,
          lines: candidate.lines,
          lineH: candidate.lineH,
          lineCxs: candidate.lineCxs || null,
          startY: candidate.startY ?? null,
          overflow: false
        };
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    // Safety fallback: if a mask squeezed text into a tiny 1-line string or failed near hardMin inside a roomy bubble,
    // re-evaluate with a smooth ellipse over the full box and pick whichever fit is more readable.
    const maskLooksCollapsed =
      mask &&
      maxW >= 65 &&
      maxH >= 50 &&
      text.length >= 10 &&
      (!bestFit || bestFit.size <= preferredMin * 0.72 || (bestFit.lines.length === 1 && bestFit.size <= 13));
    if (maskLooksCollapsed) {
      let elo = hardMin;
      let ehi = Math.max(hardMin, roundedStart);
      if (maxSizeCap && Number.isFinite(maxSizeCap)) {
        ehi = Math.max(hardMin, Math.min(ehi, Math.round(maxSizeCap)));
      }
      let bestEllipse = null;
      while (elo <= ehi) {
        const emid = (elo + ehi) >> 1;
        ctx.font = makeFontString(spec, emid);
        const elineH = emid * (emid < preferredMin ? lineHeightTight : lineHeightSoft);
        const eres = tryWrapInEllipse(ctx, text, emid, elineH, maxW * 0.9, maxH * 0.88, emid < preferredMin);
        if (eres.fits) {
          bestEllipse = { size: emid, lines: eres.lines, lineH: elineH, lineCxs: null, startY: null, overflow: false };
          elo = emid + 1;
        } else {
          ehi = emid - 1;
        }
      }
      if (bestEllipse && (!bestFit || bestEllipse.size > bestFit.size + 1)) {
        return bestEllipse;
      }
    }

    if (bestFit) {
      return bestFit;
    }

    const minEval = evalAtSize(hardMin, true);
    return {
      size: hardMin,
      lines: minEval.lines,
      lineH: minEval.lineH,
      lineCxs: minEval.lineCxs || null,
      startY: minEval.startY ?? null,
      overflow: !minEval.fits
    };
  }

  async function renderOverlayForPage({ canvas, sourceDataUrl, bubbles, settings, compositeSource = false }) {
    try {
      const de = document.documentElement;
      de.dataset.cthRv = "v4";
      de.dataset.cthRc = String((Number(de.dataset.cthRc) || 0) + 1);
    } catch {}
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

    // HiDPI crisp canvas scaling for floating overlay; keep exact 1:1 native dimensions when baking directly into <img>
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const renderScale = imgW < 900 ? Math.min(2.2, Math.max(1.5, dpr)) : Math.min(1.5, dpr);
    const maxDim = 8192;
    const safeScale = compositeSource ? 1 : Math.min(renderScale, maxDim / Math.max(imgW, imgH));

    canvas.width = Math.round(imgW * safeScale);
    canvas.height = Math.round(imgH * safeScale);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(safeScale, 0, 0, safeScale, 0, 0);
    ctx.clearRect(0, 0, imgW, imgH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (compositeSource) {
      ctx.drawImage(img, 0, 0, imgW, imgH);
    }

    const globalScale = Number(settings.fontScale || 1.0);
    const is4KomaExplicit = (settings.comicType || "manga") === "4koma";
    const isManga = (settings.comicType || "manga") === "manga" || is4KomaExplicit;
    const readingOrder = settings.readingOrder || "RTL";
    const items = [];

    const bubbleList = Array.isArray(bubbles) ? bubbles : [];
    const allRawBoxes = bubbleList.map((b) => {
      if (!b || !Array.isArray(b.box_2d)) return null;
      const [ymin, xmin, ymax, xmax] = b.box_2d;
      const x = (xmin / 1000) * imgW;
      const y = (ymin / 1000) * imgH;
      const w = Math.max(20, ((xmax - xmin) / 1000) * imgW);
      const h = Math.max(18, ((ymax - ymin) / 1000) * imgH);
      return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
    });

    for (let bIdx = 0; bIdx < bubbleList.length; bIdx++) {
      const b = bubbleList[bIdx];
      const rawText = String(b.text_vi || "").trim();
      if (!rawText || !Array.isArray(b.box_2d)) continue;
      try {
        const de = document.documentElement;
        const arr = de.dataset.cthTexts ? JSON.parse(de.dataset.cthTexts) : [];
        if (arr.length < 500) {
          arr.push(rawText.slice(0, 40));
          de.dataset.cthTexts = JSON.stringify(arr);
        }
      } catch {}

      const [ymin, xmin, ymax, xmax] = b.box_2d;
      const rawX = (xmin / 1000) * imgW;
      const rawY = (ymin / 1000) * imgH;
      const rawW = Math.max(20, ((xmax - xmin) / 1000) * imgW);
      const rawH = Math.max(18, ((ymax - ymin) / 1000) * imgH);

      let bgType = b.bg_type || "solid_bubble";
      const seedBox = { x: rawX, y: rawY, w: rawW, h: rawH };
      let box = { x: rawX, y: rawY, w: rawW, h: rawH };
      let mask = null;
      let useEllipseOverride = null;
      let softEdge = false;
      let skipSplit = false;
      let darkFillOverride = null;
      const __dbg = /Dù vậy|không thể không nghĩ|Trông chẳng vui vẻ|Phù\.\.\.|Thú thật|chuyện với Youta|khi cô ấy ở cạnh|Hôm nay tớ đã tiết kiệm|Không sao đâu|Nhưng\.\.\.|lấy lòng mình|vui vẻ bên mình|KHÔNG PHẢI VẬY/i.test(rawText)
        ? { t: rawText.slice(0, 30), raw: [rawX, rawY, rawW, rawH].map(Math.round), steps: [] }
        : null;
      const __ds = (label, v) => {
        if (__dbg) __dbg.steps.push([label, v]);
      };

      if (bgType === "solid_bubble") {
        const roughBg = sampleBorderColor(srcCtx, rawX, rawY, rawW, rawH, imgW, imgH);
        const seedWhiteRatio = whiteRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
        const seedDarkRatio = darkRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH, 110);
        const darkCandidate =
          (roughBg.luma < 125 && seedWhiteRatio < 0.20) ||
          (seedDarkRatio >= 0.52 && seedDarkRatio > seedWhiteRatio * 1.4 && roughBg.luma < 145);
        __ds("seed", {
          luma: Math.round(roughBg.luma),
          sw: +seedWhiteRatio.toFixed(2),
          sd: +seedDarkRatio.toFixed(2),
          darkCandidate,
          bgType0: bgType,
          text: rawText.slice(0, 24)
        });
        let resolvedDark = false;

        // Dark-filled bubble with light text (black speech/thought bubble):
        // detect its dark fill so English text is erased & Vietnamese stays IN PLACE (never relocated)
        if (darkCandidate) {
          const darkMask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox, {
            dark: true,
            maxAreaRatio: 0.10
          });
          const darkBounds = darkMask ? null : detectDarkBubbleBounds(srcImgData, imgW, imgH, seedBox);
          if (darkMask) {
            mask = darkMask;
            box = { x: darkMask.x, y: darkMask.y, w: darkMask.w, h: darkMask.h };
            resolvedDark = true;
          } else if (darkBounds) {
            // Dark bubble merged with panel border/artwork: fitted ellipse over detected dark fill
            box = { x: darkBounds.x, y: darkBounds.y, w: darkBounds.w, h: darkBounds.h };
            useEllipseOverride = true;
            darkFillOverride = {
              r: darkBounds.fillR,
              g: darkBounds.fillG,
              b: darkBounds.fillB,
              luma: darkBounds.fillLuma
            };
            resolvedDark = true;
          } else if (
            roughBg.luma < 125 &&
            boxUniformityRatio(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH, roughBg.luma, {
              tol: 30,
              maxSpread: 60
            }) >= 0.62
          ) {
            // Uniform dark fill without a separable outline -> simple in-place solid fill
            box = { x: rawX, y: rawY, w: rawW, h: rawH };
            resolvedDark = true;
          }
        }

        if (resolvedDark) {
          // done
        } else if (roughBg.luma < 125 && seedWhiteRatio < 0.18) {
          bgType = "action_overlay";
        } else if (roughBg.luma >= 135 || seedWhiteRatio >= 0.25) {
          // Primary path: BFS flood-fill + reverse-BFS hole fill (supports white AND uniform grey/tinted solid bubbles!)
          mask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox);
          __ds("full", mask ? { b: [mask.x, mask.y, mask.w, mask.h].map(Math.round), area: Math.round(mask.filledArea), luma: mask.fillLuma && Math.round(mask.fillLuma) } : null);
          if (mask) {
            box = { x: mask.x, y: mask.y, w: mask.w, h: mask.h };
          } else if (seedWhiteRatio >= 0.45) {
            // Layer 1 fallback: seal narrow gaps between radiating flash rays / black spikes temporarily
            mask = detectSealedRayBubbleMask(srcImgData, imgW, imgH, seedBox);
            __ds("sealed", mask ? [mask.x, mask.y, mask.w, mask.h].map(Math.round) : null);
            if (mask) {
              box = { x: mask.x, y: mask.y, w: mask.w, h: mask.h };
              softEdge = true;
            } else {
              // Layer 2 fallback: cluster letter-sized dark components for panel-edge open white bubbles
              const openBox = detectOpenTextClusterBox(srcImgData, imgW, imgH, seedBox);
              __ds("open", openBox ? [openBox.x, openBox.y, openBox.w, openBox.h].map(Math.round) : null);
              if (openBox) {
                box = { x: openBox.x, y: openBox.y, w: openBox.w, h: openBox.h };
                useEllipseOverride = openBox.useEllipse;
                softEdge = openBox.softEdge;
                skipSplit = true;
              } else {
                const snapped = snapBoxToWhiteBubble(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
                __ds("snap", [snapped.x, snapped.y, snapped.w, snapped.h].map(Math.round));
                box = snapped;
                if (snapped.forceOverlay) {
                  bgType = "action_overlay";
                } else if (isManga) {
                  box = expandBoxByPercent(box, 0.05, imgW, imgH, srcImgData);
                }
              }
            }
          } else {
            const snapped = snapBoxToWhiteBubble(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
            __ds("snap2", [snapped.x, snapped.y, snapped.w, snapped.h].map(Math.round));
            box = snapped;
            if (snapped.forceOverlay) {
              bgType = "action_overlay";
            } else if (isManga) {
              box = expandBoxByPercent(box, 0.05, imgW, imgH, srcImgData);
            }
          }
        }
      } else if (bgType === "action_overlay") {
        // Fix spiky/burst/radiating white shout bubbles misclassified by AI as action_overlay
        const seedWhiteRatio = whiteRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
        if (seedWhiteRatio >= 0.42) {
          let shoutMask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox);
          if (!shoutMask) {
            shoutMask = detectSealedRayBubbleMask(srcImgData, imgW, imgH, seedBox);
          }
          if (shoutMask) {
            bgType = "solid_bubble";
            mask = shoutMask;
            box = { x: shoutMask.x, y: shoutMask.y, w: shoutMask.w, h: shoutMask.h };
            softEdge = Boolean(shoutMask.softEdge);
          }
        } else {
          // Dark uniform bubble with white text mislabeled as action_overlay: keep it in place as a solid dark bubble
          const roughBg = sampleBorderColor(srcCtx, rawX, rawY, rawW, rawH, imgW, imgH);
          const seedWhiteRatio = whiteRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
          const seedDarkRatio = darkRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH, 110);
          if (
            (roughBg.luma < 130 && seedWhiteRatio < 0.22) ||
            (seedDarkRatio >= 0.52 && seedDarkRatio > seedWhiteRatio * 1.4 && roughBg.luma < 145)
          ) {
            const darkMask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox, {
              dark: true,
              maxAreaRatio: 0.10
            });
            const darkBounds = darkMask ? null : detectDarkBubbleBounds(srcImgData, imgW, imgH, seedBox);
            if (darkMask) {
              bgType = "solid_bubble";
              mask = darkMask;
              box = { x: darkMask.x, y: darkMask.y, w: darkMask.w, h: darkMask.h };
            } else if (darkBounds) {
              bgType = "solid_bubble";
              box = { x: darkBounds.x, y: darkBounds.y, w: darkBounds.w, h: darkBounds.h };
              useEllipseOverride = true;
              darkFillOverride = {
                r: darkBounds.fillR,
                g: darkBounds.fillG,
                b: darkBounds.fillB,
                luma: darkBounds.fillLuma
              };
            } else if (
              boxUniformityRatio(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH, roughBg.luma, {
                tol: 30,
                maxSpread: 60
              }) >= 0.62
            ) {
              bgType = "solid_bubble";
              box = { x: rawX, y: rawY, w: rawW, h: rawH };
            }
          }
        }
      } else if (bgType === "narration_box") {
        // Expand white narration boxes via full BFS (higher 42% area cap for large webtoon boxes!)
        useEllipseOverride = false;
        const roughBg = sampleBorderColor(srcCtx, rawX, rawY, rawW, rawH, imgW, imgH);
        const seedWhiteRatio = whiteRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
        if (roughBg.luma >= 135 || seedWhiteRatio >= 0.25) {
          mask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox, { maxAreaRatio: 0.42 });
          if (mask) {
            box = { x: mask.x, y: mask.y, w: mask.w, h: mask.h };
          } else if (seedWhiteRatio >= 0.45) {
            const openBox = detectOpenTextClusterBox(srcImgData, imgW, imgH, seedBox);
            if (openBox) {
              box = { x: openBox.x, y: openBox.y, w: openBox.w, h: openBox.h };
              useEllipseOverride = false;
              softEdge = false;
              skipSplit = true;
            }
          }
        }
      }

      // Snap left/right-shifted spiky black-aura edge bubbles into their adjacent unclaimed white cavity.
      // NEVER do this for an in-place dark bubble that already contains light text on dark fill (would move text off-bubble).
      if (!mask && bgType === "action_overlay") {
        const seedWhiteRatio = whiteRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
        const seedDarkRatio = darkRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH, 110);
        const looksLikeDarkTextBubble = seedDarkRatio >= 0.45 && seedWhiteRatio >= 0.035;
        if (!looksLikeDarkTextBubble) {
          const adjMask = findAdjacentWhiteSpikyBubble(srcImgData, imgW, imgH, seedBox, allRawBoxes, bIdx);
          if (adjMask) {
            bgType = "solid_bubble";
            mask = adjMask;
            box = { x: adjMask.x, y: adjMask.y, w: adjMask.w, h: adjMask.h };
            softEdge = Boolean(adjMask.softEdge);
          }
        }
      }

      const bg =
        darkFillOverride ||
        (mask && typeof mask.fillLuma === "number"
          ? { r: mask.fillR, g: mask.fillG, b: mask.fillB, luma: mask.fillLuma }
          : sampleBorderColor(srcCtx, box.x, box.y, box.w, box.h, imgW, imgH));
      // Never split a bubble that already resolved to 1 clean closed BFS mask or open text cluster
      const parts = mask || skipSplit
        ? [{ box, text: rawText, mask }]
        : splitMergedBubbleIfNeeded(box, rawText, bgType, readingOrder, srcImgData, imgW, imgH).map((part) => ({
            ...part,
            mask: null
          }));
      if (__dbg) {
        __dbg.final = {
          bgType,
          box: [box.x, box.y, box.w, box.h].map(Math.round),
          bgLuma: Math.round(bg.luma),
          hasMask: Boolean(mask),
          resolvedDark: typeof resolvedDark !== "undefined" ? resolvedDark : null,
          useEllipseOverride,
          softEdge
        };
        const prev = document.documentElement.dataset.cthDbg3 ? JSON.parse(document.documentElement.dataset.cthDbg3) : [];
        prev.push(__dbg);
        document.documentElement.dataset.cthDbg3 = JSON.stringify(prev);
      }
      for (const part of parts) {
        items.push({
          b,
          rawText: part.text,
          bgType,
          seedBox,
          box: part.box,
          bg,
          mask: part.mask || null,
          useEllipseOverride,
          softEdge,
          __dbg
        });
      }
    }

    // Resolve shape mismatches (narration_box vs oval solid_bubble) & suppress duplicate overlapping text
    resolveShapeAndDuplicateCollisions(items, srcImgData, imgW, imgH);

    // Auto-snap displaced translations (AI box_2d shifted off the bubble onto hair/chin/open gap) into the nearest unclaimed white bubble
    snapDisplacedItemsToUnclaimedBubbles(items, srcImgData, imgW, imgH);

    // Deduplicate hallucinated / repeated open-text & monologue fragments across the same page
    suppressDuplicateMonologueItems(items);

    // Split any connected multi-lobe masks into disjoint Voronoi text sub-masks (3px gutter, Lloyd-centered)
    partitionSharedMasks(items);

    // Resolve overlapping/touching non-mask boxes before drawing so bubbles never eat into each other
    deoverlapBoxes(items, imgW, imgH);

    // PASS 1: Draw ALL bubble cleanup backgrounds/masks first (skip duplicate union-mask redraws)
    for (const item of items) {
      if (item.skipPass1) continue;
      const { bgType, box, bg, mask, eraseMask } = item;
      if (bgType === "action_overlay") {
        cleanActionOverlay(ctx, srcCanvas, box.x, box.y, box.w, box.h, bg);
      } else if (eraseMask || mask) {
        drawMaskSolidBubble(ctx, eraseMask || mask, bg.r, bg.g, bg.b, bg.luma);
      } else if (bgType === "narration_box") {
        ctx.save();
        drawRoundedRect(ctx, box.x, box.y, box.w, box.h, 3);
        ctx.fillStyle = `rgb(${bg.r},${bg.g},${bg.b})`;
        ctx.fill();
        ctx.restore();
      } else {
        const useEllipse =
          typeof item.useEllipseOverride === "boolean" ? item.useEllipseOverride : isManga;
        drawCleanSolidBubble(ctx, box.x, box.y, box.w, box.h, bg.r, bg.g, bg.b, bg.luma, useEllipse, Boolean(item.softEdge));
      }
    }

    // Auto-detect dense narrow-bubble 4-koma (Yonkoma) pages even when comicType is still set to "manga"
    const narrowBubbleCount = items.filter((it) => it.box.w <= imgW * 0.16 && it.box.h >= it.box.w * 1.15).length;
    const is4KomaPage = is4KomaExplicit || (isManga && items.length >= 10 && narrowBubbleCount >= 4);
    // Keep text crisp & legible while STRICTLY staying inside each speech bubble (no oversized pills covering faces!)
    const pcMinSize = is4KomaPage ? Math.max(12, Math.min(16, Math.round(imgW * 0.0135))) : null;

    // PASS 2A: Compute initial text fit for every item using its disjoint textMask (if partitioned)
    for (const item of items) {
      if (item.skipPass2) continue;
      const { b, rawText, bgType, box } = item;
      const activeMask = item.textMask || item.mask || null;
      const spec = { ...pickFontSpec(b, settings) };
      if (is4KomaPage) {
        spec.lineHeightRatio = Math.min(spec.lineHeightRatio, 1.15);
      }
      const displayText = spec.uppercase || b.uppercase ? rawText.toLocaleUpperCase("vi-VN") : rawText;
      const isEmphasis = b.style === "skill" || b.style === "action" || bgType === "action_overlay";
      const isOvalManga =
        typeof item.useEllipseOverride === "boolean"
          ? item.useEllipseOverride && !activeMask
          : isManga && bgType === "solid_bubble" && !activeMask;
      const basePadX = is4KomaPage
        ? Math.max(2, box.w * 0.025)
        : isOvalManga
          ? Math.max(3, box.w * 0.07)
          : bgType === "solid_bubble"
            ? Math.max(2, box.w * 0.04)
            : Math.max(2, box.w * 0.025);
      const basePadY = is4KomaPage
        ? Math.max(2, box.h * 0.025)
        : isOvalManga
          ? Math.max(3, box.h * 0.08)
          : bgType === "solid_bubble"
            ? Math.max(2, box.h * 0.04)
            : Math.max(2, box.h * 0.025);

      // Readability target scaled to image width (same formula as fitTextToBox preferredMin)
      const targetMin = is4KomaPage && pcMinSize
        ? Math.max(10, Math.round(pcMinSize))
        : Math.max(10, Math.min(isEmphasis ? 24 : 20, Math.round(imgW * (isEmphasis ? 0.019 : 0.0155))));

      // Try progressively tighter padding before letting the font drop below the readable floor
      const padFactors = activeMask ? [1] : [1, 0.55, 0.25];
      let chosenFit = null;
      let chosenMaxW = Math.max(20, box.w - basePadX * 2);
      let chosenMaxH = Math.max(18, box.h - basePadY * 2);
      for (const pf of padFactors) {
        const padX = Math.max(1, basePadX * pf);
        const padY = Math.max(1, basePadY * pf);
        const maxW = Math.max(16, box.w - padX * 2);
        const maxH = Math.max(14, box.h - padY * 2);
        const overlaySizeCap =
          bgType === "action_overlay" && !isEmphasis && box.w > imgW * 0.28
            ? Math.max(16, Math.round(imgW * 0.032))
            : null;
        const fitted = fitTextToBox(
          ctx,
          displayText,
          spec,
          maxW,
          maxH,
          globalScale,
          Number(b.font_scale || 1.0),
          imgW,
          isEmphasis,
          isOvalManga,
          activeMask,
          overlaySizeCap,
          pcMinSize
        );
        if (!chosenFit || fitted.size > chosenFit.size) {
          chosenFit = fitted;
          chosenMaxW = maxW;
          chosenMaxH = maxH;
        }
        if (fitted.size >= targetMin && !fitted.overflow) break;
      }
      const maxW = chosenMaxW;
      const maxH = chosenMaxH;

      item._renderMeta = { spec, displayText, isEmphasis, isOvalManga, maxW, maxH, activeMask };
      item.fitted = chosenFit;
    }

    // PASS 2B: Harmonize font sizes across sibling lobes inside each multi-lobe group (max 1.20x ratio)
    const groups = new Map();
    for (const item of items) {
      if (item.groupId !== null && item.groupId !== undefined) {
        const key = `${item.groupId}::${item.b.style || "dialogue"}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const minSize = Math.min(...group.map((it) => it.fitted.size));
      const ratio = group.some((it) => it.isColumnGroup) ? 1.12 : 1.20;
      const capSize = Math.max(minSize, Math.round(minSize * ratio));
      for (const item of group) {
        if (item.fitted.size > capSize) {
          const m = item._renderMeta;
          item.fitted = fitTextToBox(
            ctx,
            m.displayText,
            m.spec,
            m.maxW,
            m.maxH,
            globalScale,
            Number(item.b.font_scale || 1.0),
            imgW,
            m.isEmphasis,
            m.isOvalManga,
            m.activeMask,
            capSize,
            pcMinSize
          );
        }
      }
    }

    const overflowBubbles = [];

    // PASS 2C: Render ALL Vietnamese text on top
    for (const item of items) {
      if (item.skipPass2) continue;
      const { b, rawText, bgType, box, bg, fitted } = item;
      const { spec, isOvalManga, activeMask } = item._renderMeta;

      if (item.__dbg) {
        item.__dbg.render = {
          fit: fitted.size,
          ovf: fitted.overflow,
          lines: fitted.lines.length,
          finalBox: [box.x, box.y, box.w, box.h].map(Math.round),
          finalBgLuma: Math.round(bg.luma),
          mask: Boolean(activeMask),
          text: rawText.slice(0, 20),
          fill: bg.luma >= 120 ? "dark" : "light"
        };
      }
      if (fitted.overflow) {
        overflowBubbles.push({
          id: b.id,
          order: b.order,
          text_vi: rawText,
          box_2d: b.box_2d,
          fittedSize: fitted.size,
          lineCount: fitted.lines.length
        });
      }

      ctx.save();
      if (isOvalManga) {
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
      const isCleanUniformSolid = bgType === "solid_bubble" && bg.luma >= 165;
      const fillColor = isLightBg ? "#0A0A0A" : "#FFFFFF";
      const strokeColor = isLightBg ? "#FFFFFF" : "#0A0D14";

      const totalH = fitted.lines.length * fitted.lineH;
      let curY =
        fitted.startY !== null && fitted.startY !== undefined
          ? fitted.startY
          : box.y + (box.h - totalH) / 2 + fitted.lineH / 2;
      const defaultCx = Math.round(activeMask ? activeMask.centroidX : box.x + box.w / 2);

      for (let li = 0; li < fitted.lines.length; li++) {
        const line = fitted.lines[li];
        const ly = Math.round(curY);
        const cx = Math.round(fitted.lineCxs?.[li] ?? defaultCx);

        if (isCleanUniformSolid) {
          // On clean white/grey solid bubbles, skip heavy stroke so Vietnamese diacritics stay crisp & unblurred
          if (b.style === "action" || b.style === "skill") {
            ctx.lineWidth = Math.max(1.2, fitted.size * 0.06);
            ctx.strokeStyle = strokeColor;
            ctx.strokeText(line, cx, ly);
          }
        } else if (b.style === "action" || bgType === "action_overlay" || b.style === "skill") {
          ctx.lineWidth = Math.max(2.6, fitted.size * 0.17);
          ctx.strokeStyle = strokeColor;
          ctx.strokeText(line, cx, ly);
        } else {
          ctx.lineWidth = Math.max(1.6, fitted.size * 0.09);
          ctx.strokeStyle = strokeColor;
          ctx.strokeText(line, cx, ly);
        }

        ctx.fillStyle = fillColor;
        ctx.fillText(line, cx, ly);
        curY += fitted.lineH;
      }
      ctx.restore();
    }

    return { overflowBubbles };
  }

  async function bakeTranslatedImage({ sourceDataUrl, bubbles, settings }) {
    const offscreen = document.createElement("canvas");
    const renderRes = await renderOverlayForPage({
      canvas: offscreen,
      sourceDataUrl,
      bubbles,
      settings,
      compositeSource: true
    });
    const blob = await new Promise((resolve) => {
      try {
        offscreen.toBlob((b) => resolve(b), "image/jpeg", 0.92);
      } catch {
        resolve(null);
      }
    });
    const bakedUrl = blob ? URL.createObjectURL(blob) : offscreen.toDataURL("image/jpeg", 0.92);
    return { overflowBubbles: renderRes?.overflowBubbles || [], bakedUrl };
  }

  window.CTHRenderer = {
    ensureFontsLoaded,
    renderOverlayForPage,
    bakeTranslatedImage
  };
})();
