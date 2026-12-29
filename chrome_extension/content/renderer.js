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
    const capSeed = opts.areaSeedBox || seedBox;
    const seedArea = Math.max(1, capSeed.w * capSeed.h);
    const darkMode = Boolean(opts.dark);
    const pageCapRatio = darkMode
      ? Math.min(0.08, Number(opts.maxAreaRatio) || 0.08)
      : Math.min(0.28, Number(opts.maxAreaRatio) || 0.09);
    // Hard area cap relative to BOTH page area AND seedBox (or sibling-cluster union) so flood-fill NEVER wipes a sky/panel/forehead!
    const seedAreaCap = darkMode
      ? Math.round(seedArea * 2.4)
      : Math.max(Math.round(seedArea * 6.5), 52000);
    const maxAllowedArea = Math.min(Math.floor(totalImgArea * pageCapRatio), seedAreaCap);
    const maxMaskW = darkMode
      ? Math.max(capSeed.w * 1.4, 48)
      : Math.max(capSeed.w * 2.55, Math.min(imgW * 0.46, capSeed.w + 200));
    const maxMaskH = darkMode
      ? Math.max(capSeed.h * 1.4, 48)
      : Math.max(capSeed.h * 2.85, Math.min(imgH * 0.44, capSeed.h + 220));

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
          ? px.luma <= 98 && px.spread <= 52
          : px.luma >= 195 && px.spread <= 26;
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

      const isWhiteMode = !darkMode && cand.l >= 218;
      const matchesTone = (gx, gy) => {
        const px = rgbAt(gx, gy);
        if (darkMode) {
          return px.luma <= 118 && Math.abs(px.luma - cand.l) <= 24 && px.spread <= 54;
        }
        if (isWhiteMode) {
          // Bright-white threshold (>= 206) catches anti-aliased letter fringes while excluding screentones/skies
          return px.luma >= 206 && px.spread <= 26;
        }
        return px.luma >= 190 && Math.abs(px.luma - cand.l) <= 16 && px.spread <= 26;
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

        const nonImgWinSidesTouched =
          (hitL > 12 && winX1 > 0 ? 1 : 0) +
          (hitR > 12 && winX2 < imgW - 1 ? 1 : 0) +
          (hitT > 12 && winY1 > 0 ? 1 : 0) +
          (hitB > 12 && winY2 < imgH - 1 ? 1 : 0);
        const imgSidesTouched =
          (imgHitL > 12 ? 1 : 0) +
          (imgHitR > 12 ? 1 : 0) +
          (imgHitT > 12 ? 1 : 0) +
          (imgHitB > 12 ? 1 : 0);
        // Allow corner speech bubbles cleanly clipped at 2 actual image edges (top+right, etc.)
        // while still rejecting any leak across 2 internal window borders or 3+ image edges!
        const leakedSides =
          nonImgWinSidesTouched >= 2 ||
          (nonImgWinSidesTouched >= 1 && imgSidesTouched >= 2) ||
          imgSidesTouched >= 3;

        if (
          area > maxAllowedArea ||
          leakedSides ||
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
      if (bw > maxMaskW || bh > maxMaskH) continue;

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
      } else if (overlapRatio < 0.22) {
        // Reject side-adjacent white regions (e.g. bright margin right next to a dark signboard!)
        continue;
      }
      const candIdx = (cand.gy * imgW + cand.gx) * 4;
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
    // Keep probe radius local (up to 16% of width) so a slightly drifted bubble snaps in without ever teleporting across panels
    const stepX = Math.min(imgW * 0.15, Math.max(anchorBox.w * 0.95, 48));
    const stepY = Math.min(imgH * 0.10, Math.max(anchorBox.h * 0.85, 40));
    const probeW = Math.max(48, Math.round(anchorBox.w * 0.85));
    const probeH = Math.max(42, Math.round(anchorBox.h * 0.85));
    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
      [1.45, 0],
      [-1.45, 0]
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

  const PURE_SFX_NOISE_RE =
    /^(?:[*~•·\-–—\s]*(?:z{2,}|crack|cracks|br{2,}|slam|ka-?slam|bam|tap|vrr+|pshu+|shh+|rattling|plap|shake|thump|clack|click|beep|drip|swish|whoosh|thud|bonk|smack|snap|pop|creak|rustle|ding|ring|buzz|hum+|sizzle|splash|boom|bang|pow|wham|clank|clang|tug|twitch|shiver|tremble|gulp|sigh|huff|puff|pant|gasp|sniff|cough|yawn|snore|munch|chomp|slurp|sip|glug|pat|poke|rub|scratch|flinch|jolt|ba-?dump|doki|fwip|fwoosh|shing|zoom|skid|screech|crunch|squish|squelch|plop|bloop|boing|boop|honk|step|stomp|shuffle|knock|ding-?dong|tick|tock|beep-?beep|tap\s+tap|pat\s+pat|knock\s+knock|doki\s+doki)[!?.,…*~]*\s*)+$/i;

  function isPureSfxNoise(text) {
    const clean = String(text || "").trim();
    if (!clean) return true;
    if (/^[\s.…!?؟¡¿,\-~—–·•★☆♪♫♡♥*]+$/.test(clean)) return true;
    // Short ASCII-only sound effects (<= 24 chars, no Vietnamese diacritics)
    if (clean.length <= 24 && !/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(clean)) {
      if (/^\*[a-z\s\-!?.,…]{1,18}\*?$/i.test(clean)) return true;
      if (PURE_SFX_NOISE_RE.test(clean)) return true;
    }
    return false;
  }

  /**
   * Fast full-page CV speech bubble scanner (used for Set-of-Mark numbering, global 1-to-1 matching,
   * and post-render missed-bubble verification). Returns full-res masks & reading-order sorted slots.
   */
  function detectPageSpeechBubblesFromData(srcData, imgW, imgH, readingOrder = "RTL") {
    if (!srcData || imgW < 80 || imgH < 80) return [];
    const maxDim = Math.max(imgW, imgH);
    const scale = Math.min(1, 520 / maxDim);
    const sw = Math.max(40, Math.round(imgW * scale));
    const sh = Math.max(40, Math.round(imgH * scale));
    const invScale = 1 / scale;

    // 1. Downsampled bright-white binary map
    const whiteMap = new Uint8Array(sw * sh);
    for (let sy = 0; sy < sh; sy++) {
      const gy = Math.min(imgH - 1, Math.round(sy * invScale));
      const rowOff = sy * sw;
      for (let sx = 0; sx < sw; sx++) {
        const gx = Math.min(imgW - 1, Math.round(sx * invScale));
        const p = (gy * imgW + gx) * 4;
        const r = srcData[p];
        const g = srcData[p + 1];
        const b = srcData[p + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const spread = Math.max(r, g, b) - Math.min(r, g, b);
        if (luma >= 214 && spread <= 26) {
          whiteMap[rowOff + sx] = 1;
        }
      }
    }

    const visited = new Uint8Array(sw * sh);
    const queue = new Int32Array(sw * sh);
    const totalSmallArea = sw * sh;
    const minSmallArea = Math.max(95, Math.round(totalSmallArea * 0.0018));
    const maxSmallArea = Math.round(totalSmallArea * 0.19);
    const rawCands = [];

    for (let sy = 0; sy < sh; sy++) {
      const rowOff = sy * sw;
      for (let sx = 0; sx < sw; sx++) {
        const start = rowOff + sx;
        if (!whiteMap[start] || visited[start]) continue;
        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;
        let area = 0;
        let minX = sx, maxX = sx, minY = sy, maxY = sy;
        let hitL = 0, hitR = 0, hitT = 0, hitB = 0;

        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % sw;
          const cy = (cur - cx) / sw;
          area++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          if (cx === 0) hitL++;
          if (cx === sw - 1) hitR++;
          if (cy === 0) hitT++;
          if (cy === sh - 1) hitB++;

          if (cx > 0 && whiteMap[cur - 1] && !visited[cur - 1]) {
            visited[cur - 1] = 1;
            queue[tail++] = cur - 1;
          }
          if (cx + 1 < sw && whiteMap[cur + 1] && !visited[cur + 1]) {
            visited[cur + 1] = 1;
            queue[tail++] = cur + 1;
          }
          if (cy > 0 && whiteMap[cur - sw] && !visited[cur - sw]) {
            visited[cur - sw] = 1;
            queue[tail++] = cur - sw;
          }
          if (cy + 1 < sh && whiteMap[cur + sw] && !visited[cur + sw]) {
            visited[cur + sw] = 1;
            queue[tail++] = cur + sw;
          }
        }

        if (area < minSmallArea || area > maxSmallArea) continue;
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        if (bw < 13 || bh < 13) continue;
        if (bw > sw * 0.65 || bh > sh * 0.55) continue;
        const aspect = Math.max(bw / Math.max(1, bh), bh / Math.max(1, bw));
        if (aspect > 7.5) continue;
        const bordersTouched =
          (hitL > 5 ? 1 : 0) + (hitR > 5 ? 1 : 0) + (hitT > 5 ? 1 : 0) + (hitB > 5 ? 1 : 0);
        if (bordersTouched >= 3) continue;
        if (hitL > sh * 0.35 || hitR > sh * 0.35 || hitT > sw * 0.40 || hitB > sw * 0.40) continue;

        const fullBox = {
          x: Math.max(0, Math.floor(minX * invScale)),
          y: Math.max(0, Math.floor(minY * invScale)),
          w: Math.min(imgW, Math.ceil(bw * invScale)),
          h: Math.min(imgH, Math.ceil(bh * invScale))
        };
        if (fullBox.w < 28 || fullBox.h < 26) continue;
        rawCands.push(fullBox);
      }
    }

    // 2. Verify each candidate at full resolution with detectFullWhiteBubbleMask (exact enclosed text ink)
    const verified = [];
    for (const fb of rawCands) {
      const m = detectFullWhiteBubbleMask(srcData, imgW, imgH, fb, {
        areaSeedBox: fb,
        maxAreaRatio: 0.19
      });
      if (!m || Number(m.fillLuma || 0) < 208) continue;
      const darkPx = Number(m.darkInteriorPixels || 0);
      const area = Math.max(1, Number(m.filledArea || 0));
      const dens = darkPx / area;
      if (darkPx < 30 || dens < 0.015 || dens > 0.38) continue;
      if (Number(m.fillRatio || 0) < 0.34) continue;
      // Face-guard: reject white character faces/skin/blank panels that have no compact letter/glyph strokes!
      if (!countTextGlyphComponents(srcData, imgW, imgH, m).hasRealText) continue;
      // Deduplicate against already-found masks
      if (verified.some((v) => masksShareRegion(v.mask, m))) continue;

      // Check if this white mask is a clear figure-8 double bubble with text ink in BOTH lobes
      const div = findBubbleDivider2D(srcData, imgW, imgH, { x: m.x, y: m.y, w: m.w, h: m.h }, m);
      if (div && div.axis === "x" && m.w >= m.h * 1.15) {
        const halfGap = 3;
        const lx = m.x;
        const lw = Math.max(30, Math.round(div.splitVal - halfGap - m.x));
        const rx = Math.round(div.splitVal + halfGap);
        const rw = Math.max(30, Math.round(m.x + m.w - rx));
        if (lw >= 32 && rw >= 32) {
          verified.push({
            mask: m,
            box: { x: lx, y: m.y, w: lw, h: m.h },
            centroidX: lx + lw / 2,
            centroidY: m.y + m.h / 2,
            darkInteriorPixels: Math.round(darkPx / 2),
            isSplitLobe: true
          });
          verified.push({
            mask: m,
            box: { x: rx, y: m.y, w: rw, h: m.h },
            centroidX: rx + rw / 2,
            centroidY: m.y + m.h / 2,
            darkInteriorPixels: Math.round(darkPx / 2),
            isSplitLobe: true
          });
          continue;
        }
      } else if (div && div.boxA && div.boxB && div.boxA.w >= 32 && div.boxA.h >= 28 && div.boxB.w >= 32 && div.boxB.h >= 28) {
        verified.push({
          mask: m,
          box: div.boxA,
          centroidX: div.boxA.x + div.boxA.w / 2,
          centroidY: div.boxA.y + div.boxA.h / 2,
          darkInteriorPixels: Math.round(darkPx / 2),
          isSplitLobe: true
        });
        verified.push({
          mask: m,
          box: div.boxB,
          centroidX: div.boxB.x + div.boxB.w / 2,
          centroidY: div.boxB.y + div.boxB.h / 2,
          darkInteriorPixels: Math.round(darkPx / 2),
          isSplitLobe: true
        });
        continue;
      }

      verified.push({
        mask: m,
        box: { x: m.x, y: m.y, w: m.w, h: m.h },
        centroidX: m.centroidX,
        centroidY: m.centroidY,
        darkInteriorPixels: darkPx,
        isSplitLobe: false
      });
    }

    // 3. Sort in reading order (band by vertical panel position, then RTL or LTR within band)
    const isRtl = String(readingOrder || "RTL").toUpperCase() === "RTL";
    const bandH = Math.max(80, Math.round(imgH * 0.14));
    verified.sort((a, b) => {
      const bandA = Math.floor(a.centroidY / bandH);
      const bandB = Math.floor(b.centroidY / bandH);
      if (bandA !== bandB) return bandA - bandB;
      return isRtl ? b.centroidX - a.centroidX : a.centroidX - b.centroidX;
    });

    return verified.slice(0, 28).map((v, idx) => {
      const bx = v.box;
      const y1 = Math.max(0, Math.min(1000, Math.round((bx.y / Math.max(1, imgH)) * 1000)));
      const x1 = Math.max(0, Math.min(1000, Math.round((bx.x / Math.max(1, imgW)) * 1000)));
      const y2 = Math.max(0, Math.min(1000, Math.round(((bx.y + bx.h) / Math.max(1, imgH)) * 1000)));
      const x2 = Math.max(0, Math.min(1000, Math.round(((bx.x + bx.w) / Math.max(1, imgW)) * 1000)));
      // Place badge right on the top-outer rim of the bubble so it never covers inner lettering
      const badgeX = Math.max(14, Math.min(imgW - 14, Math.round(bx.x + bx.w * 0.18)));
      const badgeY = Math.max(14, Math.min(imgH - 14, Math.round(bx.y + 4)));
      return {
        id: idx + 1,
        box_2d: [y1, x1, y2, x2],
        box: bx,
        mask: v.mask,
        centroidX: v.centroidX,
        centroidY: v.centroidY,
        darkInteriorPixels: v.darkInteriorPixels,
        isSplitLobe: v.isSplitLobe,
        badgePos: { x: badgeX, y: badgeY }
      };
    });
  }

  function detectPageSpeechBubbles(imgOrCanvas, readingOrder = "RTL") {
    if (!imgOrCanvas) return { imgW: 0, imgH: 0, slots: [] };
    const imgW = imgOrCanvas.naturalWidth || imgOrCanvas.width || 0;
    const imgH = imgOrCanvas.naturalHeight || imgOrCanvas.height || 0;
    if (imgW < 80 || imgH < 80) return { imgW, imgH, slots: [] };
    const c = document.createElement("canvas");
    c.width = imgW;
    c.height = imgH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(imgOrCanvas, 0, 0, imgW, imgH);
    const srcData = ctx.getImageData(0, 0, imgW, imgH).data;
    const detected = detectPageSpeechBubblesFromData(srcData, imgW, imgH, readingOrder);
    return {
      imgW,
      imgH,
      slots: detected.map((d) => ({
        id: d.id,
        box_2d: d.box_2d,
        box: d.box,
        badgePos: d.badgePos,
        darkInteriorPixels: d.darkInteriorPixels,
        isSplitLobe: d.isSplitLobe
      }))
    };
  }

  /**
   * Resolve single-lobe same-mask collisions AND globally assign displaced unmasked translations
   * 1-to-1 onto unclaimed real white speech bubbles on the page (min-cost matching respecting RTL order).
   */
  function matchDisplacedBubblesGlobally(items, pageBubbles, srcData, imgW, imgH, readingOrder = "RTL") {
    if (!Array.isArray(pageBubbles) || !pageBubbles.length) return;
    const inkDensity = (m) => {
      if (!m || !m.filledArea) return 0;
      return Number(m.darkInteriorPixels || 0) / Math.max(1, Number(m.filledArea));
    };
    const isValidMask = (it) => {
      if (!it || it.skipPass2 || !it.mask || it.bgType === "action_overlay") return false;
      const darkPx = Number(it.mask.darkInteriorPixels || 0);
      if (darkPx < 25) return false;
      const dens = inkDensity(it.mask);
      if (dens < 0.01 || dens > 0.36) return false;
      if (Number(it.mask.fillLuma || 255) >= 175) {
        if (!countTextGlyphComponents(srcData, imgW, imgH, it.mask, it.rawText).hasRealText) return false;
      }
      return true;
    };
    const slotCoveredByItem = (slot, it) => {
      if (!it || it.skipPass2) return false;
      const sb = slot.box;
      if (it.mask && !slot.isSplitLobe && masksShareRegion(it.mask, slot.mask)) return true;
      const b = it.mask && !slot.isSplitLobe ? it.mask : it.box;
      const ox = Math.max(0, Math.min(sb.x + sb.w, b.x + b.w) - Math.max(sb.x, b.x));
      const oy = Math.max(0, Math.min(sb.y + sb.h, b.y + b.h) - Math.max(sb.y, b.y));
      const inter = ox * oy;
      const slotArea = Math.max(1, sb.w * sb.h);
      return inter / slotArea >= 0.38;
    };

    // Pass 1: If 2 items landed on the SAME single-lobe white mask while an adjacent white speech bubble is unclaimed,
    // peel the more drifted sibling off and move it to the unclaimed bubble!
    const validItems = items.filter((it) => isValidMask(it));
    for (let i = 0; i < validItems.length; i++) {
      const a = validItems[i];
      if (!a || a.skipPass2) continue;
      for (let j = i + 1; j < validItems.length; j++) {
        const b = validItems[j];
        if (!b || b.skipPass2) continue;
        if (!a.mask || !b.mask || !masksShareRegion(a.mask, b.mask)) continue;
        // Skip genuine figure-8 / wide double bubbles (partitionSharedMasks handles those cleanly)
        const m = a.mask;
        if (m.w >= m.h * 1.45 || m.filledArea >= imgW * imgH * 0.055) continue;
        if (findBubbleDivider2D(srcData, imgW, imgH, { x: m.x, y: m.y, w: m.w, h: m.h }, m)) continue;

        const unclaimedNow = pageBubbles.filter(
          (slot) => !items.some((it) => isValidMask(it) && slotCoveredByItem(slot, it))
        );
        if (!unclaimedNow.length) continue;

        const acx = a.seedBox.x + a.seedBox.w / 2;
        const acy = a.seedBox.y + a.seedBox.h / 2;
        const bcx = b.seedBox.x + b.seedBox.w / 2;
        const bcy = b.seedBox.y + b.seedBox.h / 2;
        const distAtoM = Math.hypot(acx - m.centroidX, acy - m.centroidY);
        const distBtoM = Math.hypot(bcx - m.centroidX, bcy - m.centroidY);
        const mover = distBtoM >= distAtoM ? b : a;
        const mcx = mover.seedBox.x + mover.seedBox.w / 2;
        const mcy = mover.seedBox.y + mover.seedBox.h / 2;
        // If BOTH siblings' seed centers lie strictly inside the SAME mask (e.g. "YEEES." + "(Normal voice)" stacked
        // in one speech bubble), do NOT peel the subtitle out onto a character's face!
        const moverInsideMask =
          mcx >= m.x + 4 &&
          mcx <= m.x + m.w - 4 &&
          mcy >= m.y + 4 &&
          mcy <= m.y + m.h - 4;
        if (moverInsideMask) continue;

        const maxPeelDist = Math.min(imgW * 0.28, Math.max(mover.seedBox.w, mover.seedBox.h) * 1.85);

        let bestSlot = null;
        let bestDist = Infinity;
        for (const slot of unclaimedNow) {
          const d = Math.hypot(slot.centroidX - mcx, slot.centroidY - mcy);
          if (d > maxPeelDist || d >= bestDist) continue;
          if (crossesPanelGutter(srcData, imgW, imgH, mcx, mcy, slot.centroidX, slot.centroidY)) continue;
          if (!countTextGlyphComponents(srcData, imgW, imgH, slot.mask, mover.rawText).hasRealText) continue;
          bestDist = d;
          bestSlot = slot;
        }
        if (bestSlot) {
          mover.mask = bestSlot.mask;
          mover.bgType = "solid_bubble";
          mover.box = { ...bestSlot.box };
          mover.seedBox = { ...bestSlot.box };
          mover.bg = {
            r: bestSlot.mask.fillR,
            g: bestSlot.mask.fillG,
            b: bestSlot.mask.fillB,
            luma: bestSlot.mask.fillLuma
          };
          mover.useEllipseOverride = false;
          mover.softEdge = false;
          mover._snapped = true;
          mover._maskType = "collision_peel_match";
        }
      }
    }

    // Pass 2: Global 1-to-1 min-cost assignment of all displaced unmasked items onto unclaimed white speech bubbles
    const displaced = items.filter((it) => {
      if (!it || it.skipPass2) return false;
      if (it.bgType === "narration_box") return false;
      if (it.b?._somSlotId && isValidMask(it)) return false;
      return !isValidMask(it);
    });
    const unclaimed = pageBubbles.filter(
      (slot) => !items.some((it) => isValidMask(it) && slotCoveredByItem(slot, it))
    );
    if (!displaced.length || !unclaimed.length) return;

    const pairs = [];
    for (let di = 0; di < displaced.length; di++) {
      const it = displaced[di];
      const anchor = it.seedBox || it.box;
      if (!anchor || anchor.w < 12 || anchor.h < 12) continue;
      const acx = anchor.x + anchor.w / 2;
      const acy = anchor.y + anchor.h / 2;
      const anchorArea = Math.max(1, anchor.w * anchor.h);
      const maxDist = Math.min(imgW * 0.34, Math.max(anchor.w, anchor.h) * 2.25);

      for (let ui = 0; ui < unclaimed.length; ui++) {
        const slot = unclaimed[ui];
        const dist = Math.hypot(slot.centroidX - acx, slot.centroidY - acy);
        if (dist > maxDist) continue;
        // Never jump across a dark panel border (e.g. bottom margin "To be continued." jumping into a panel)
        if (crossesPanelGutter(srcData, imgW, imgH, acx, acy, slot.centroidX, slot.centroidY)) continue;
        if (!countTextGlyphComponents(srcData, imgW, imgH, slot.mask, it.rawText).hasRealText) continue;
        const slotArea = Math.max(1, slot.box.w * slot.box.h);
        const areaRatio = slotArea / anchorArea;
        if (areaRatio < 0.22 || areaRatio > 6.0) continue;
        const sizePenalty = Math.abs(Math.log(Math.max(0.2, areaRatio))) * 0.18;
        const normDist = dist / Math.max(1, maxDist);
        const cost = normDist + sizePenalty;
        pairs.push({ di, ui, cost });
      }
    }
    if (!pairs.length) return;

    // Sort by ascending cost and greedily assign 1-to-1 (for small sets, also refine with pairwise swap)
    pairs.sort((a, b) => a.cost - b.cost);
    const usedD = new Set();
    const usedU = new Set();
    const assigned = [];
    for (const p of pairs) {
      if (usedD.has(p.di) || usedU.has(p.ui)) continue;
      usedD.add(p.di);
      usedU.add(p.ui);
      assigned.push(p);
    }

    for (const { di, ui } of assigned) {
      const it = displaced[di];
      const slot = unclaimed[ui];
      it.bgType = "solid_bubble";
      it.mask = slot.mask;
      it.box = { ...slot.box };
      if (slot.isSplitLobe) {
        it.seedBox = { ...slot.box };
      }
      it.bg = {
        r: slot.mask.fillR,
        g: slot.mask.fillG,
        b: slot.mask.fillB,
        luma: slot.mask.fillLuma
      };
      it.useEllipseOverride = false;
      it.softEdge = false;
      it._snapped = true;
      it._maskType = "global_match";
    }
  }

  /**
   * Detect prominent white speech bubbles on the page that STILL have original text untouched
   * (no rendered Vietnamese item covers them) so overlay_ui can trigger a 1-shot targeted patch!
   */
  function computeMissedSpeechBubbles(pageBubbles, items, imgW, imgH) {
    if (!Array.isArray(pageBubbles) || !pageBubbles.length) return [];
    const activeItems = items.filter((it) => it && !it.skipPass2);
    const missed = [];
    for (const slot of pageBubbles) {
      if (Number(slot.darkInteriorPixels || 0) < 42) continue;
      if (slot.box.w < 34 || slot.box.h < 32) continue;
      const sb = slot.box;
      const slotArea = Math.max(1, sb.w * sb.h);
      let covered = false;
      for (const it of activeItems) {
        if (it.mask && !slot.isSplitLobe && masksShareRegion(it.mask, slot.mask)) {
          covered = true;
          break;
        }
        const b = it.textMask || it.mask || it.box;
        if (!b) continue;
        const ox = Math.max(0, Math.min(sb.x + sb.w, b.x + b.w) - Math.max(sb.x, b.x));
        const oy = Math.max(0, Math.min(sb.y + sb.h, b.y + b.h) - Math.max(sb.y, b.y));
        if ((ox * oy) / slotArea >= 0.22) {
          covered = true;
          break;
        }
      }
      if (!covered) {
        missed.push({
          id: slot.id,
          box_2d: slot.box_2d,
          box: slot.box,
          badgePos: slot.badgePos,
          darkInteriorPixels: slot.darkInteriorPixels
        });
      }
    }
    return missed.slice(0, 8);
  }

  /**
   * Count compact letter/glyph-sized dark connected components inside a candidate white mask or box.
   * Distinguishes real speech bubbles (many small compact ink letters) from white character faces/skin
   * (sparse thin eyes/nose/mouth curves or blank areas) so BFS never erases a character's face!
   */
  function countTextGlyphComponents(srcData, imgW, imgH, maskOrBox, textHint = "") {
    if (!maskOrBox || !srcData) return { glyphCount: 0, hasRealText: false };
    const x0 = Math.max(0, Math.floor(maskOrBox.x || 0));
    const y0 = Math.max(0, Math.floor(maskOrBox.y || 0));
    const w = Math.max(1, Math.min(imgW - x0, Math.ceil(maskOrBox.w || 0)));
    const h = Math.max(1, Math.min(imgH - y0, Math.ceil(maskOrBox.h || 0)));
    if (w < 14 || h < 12) return { glyphCount: 0, hasRealText: false };

    const hasMaskArr = Boolean(maskOrBox.mask && maskOrBox.mask.length >= w * h);
    const step = Math.max(1, Math.floor(Math.max(w, h) / 200));
    const gw = Math.max(1, Math.ceil(w / step));
    const gh = Math.max(1, Math.ceil(h / step));
    const grid = new Uint8Array(gw * gh);
    const rimPx = Math.max(2, Math.round(3 / step));

    for (let gy = rimPx; gy < gh - rimPx; gy++) {
      const ly = Math.min(h - 1, gy * step);
      const py = y0 + ly;
      for (let gx = rimPx; gx < gw - rimPx; gx++) {
        const lx = Math.min(w - 1, gx * step);
        if (hasMaskArr) {
          // Ensure pixel is strictly inside the bubble mask (not touching the ink outline rim)
          const mIdx = ly * w + lx;
          if (
            maskOrBox.mask[mIdx] !== 1 ||
            maskOrBox.mask[Math.max(0, ly - 2) * w + lx] !== 1 ||
            maskOrBox.mask[Math.min(h - 1, ly + 2) * w + lx] !== 1 ||
            maskOrBox.mask[ly * w + Math.max(0, lx - 2)] !== 1 ||
            maskOrBox.mask[ly * w + Math.min(w - 1, lx + 2)] !== 1
          ) {
            continue;
          }
        }
        const px = x0 + lx;
        const off = (py * imgW + px) * 4;
        const luma = 0.299 * srcData[off] + 0.587 * srcData[off + 1] + 0.114 * srcData[off + 2];
        if (luma < 148) {
          grid[gy * gw + gx] = 1;
        }
      }
    }

    const visited = new Uint8Array(gw * gh);
    const q = new Int32Array(gw * gh);
    const maxGlyphFull = Math.max(40, Math.round(imgW * 0.055));
    let glyphCount = 0;

    for (let i = 0; i < grid.length; i++) {
      if (grid[i] !== 1 || visited[i]) continue;
      let head = 0;
      let tail = 0;
      q[tail++] = i;
      visited[i] = 1;
      let minX = gw, maxX = 0, minY = gh, maxY = 0;
      let count = 0;
      while (head < tail) {
        const cur = q[head++];
        const cx = cur % gw;
        const cy = (cur / gw) | 0;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        count++;
        if (cx > 0 && grid[cur - 1] === 1 && !visited[cur - 1]) { visited[cur - 1] = 1; q[tail++] = cur - 1; }
        if (cx + 1 < gw && grid[cur + 1] === 1 && !visited[cur + 1]) { visited[cur + 1] = 1; q[tail++] = cur + 1; }
        if (cy > 0 && grid[cur - gw] === 1 && !visited[cur - gw]) { visited[cur - gw] = 1; q[tail++] = cur - gw; }
        if (cy + 1 < gh && grid[cur + gw] === 1 && !visited[cur + gw]) { visited[cur + gw] = 1; q[tail++] = cur + gw; }
      }
      const bwFull = (maxX - minX + 1) * step;
      const bhFull = (maxY - minY + 1) * step;
      const maxDim = Math.max(bwFull, bhFull);
      const minDim = Math.min(bwFull, bhFull);
      const aspect = maxDim / Math.max(1, minDim);
      const bboxCells = Math.max(1, (maxX - minX + 1) * (maxY - minY + 1));
      const fillRatio = count / bboxCells;
      // Compact letter-sized stroke: excludes huge black eyes/hair, single-px dust, and long thin facial curves
      if (
        count >= 3 &&
        maxDim >= 5 &&
        maxDim <= maxGlyphFull &&
        aspect <= 4.8 &&
        fillRatio >= 0.14
      ) {
        glyphCount++;
      }
    }

    const cleanHintLen = String(textHint || "").replace(/\s+/g, "").length;
    const minNeeded = cleanHintLen > 0 && cleanHintLen <= 6 ? 2 : 3;
    return { glyphCount, hasRealText: glyphCount >= minNeeded };
  }

  /**
   * Detect whether the straight line from (x1,y1) to (x2,y2) crosses a solid manga panel border/gutter.
   * Prevents displaced boxes from jumping across panels into an unrelated panel!
   */
  function crossesPanelGutter(srcData, imgW, imgH, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    if (dist < 16) return false;
    const steps = Math.min(180, Math.max(12, Math.round(dist / 3)));
    const isMostlyHorizontal = Math.abs(dx) >= Math.abs(dy);
    const probeHalf = Math.max(24, Math.round(Math.min(imgW, imgH) * 0.032));

    for (let s = 2; s < steps - 2; s++) {
      const t = s / steps;
      const px = Math.round(x1 + dx * t);
      const py = Math.round(y1 + dy * t);
      if (px < 1 || px >= imgW - 1 || py < 1 || py >= imgH - 1) continue;
      const off = (py * imgW + px) * 4;
      const luma = 0.299 * srcData[off] + 0.587 * srcData[off + 1] + 0.114 * srcData[off + 2];
      if (luma >= 85) continue;

      // Check if this dark pixel belongs to a long straight panel border perpendicular to travel direction
      let darkSpan = 1;
      for (const dir of [-1, 1]) {
        for (let k = 1; k <= probeHalf; k++) {
          const nx = isMostlyHorizontal ? px : px + dir * k;
          const ny = isMostlyHorizontal ? py + dir * k : py;
          if (nx < 0 || nx >= imgW || ny < 0 || ny >= imgH) break;
          const noff = (ny * imgW + nx) * 4;
          const nluma = 0.299 * srcData[noff] + 0.587 * srcData[noff + 1] + 0.114 * srcData[noff + 2];
          if (nluma < 105) darkSpan++;
          else break;
        }
      }
      if (darkSpan >= probeHalf * 1.45) {
        return true;
      }
    }
    return false;
  }

  /**
   * Snap displaced translations (whose AI box_2d missed the bubble and landed on hair/chin/open gap
   * with no mask or very few dark interior text pixels) onto the nearest unclaimed white speech bubble
   * that actually contains dark text strokes (strictly within the same panel, never erasing faces).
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
      // Face-guard: white/light regions must contain actual compact letter/glyph strokes, not facial outlines!
      if (Number(it.mask.fillLuma || 255) >= 175) {
        const glyphInfo = countTextGlyphComponents(srcData, imgW, imgH, it.mask, it.rawText);
        if (!glyphInfo.hasRealText) return false;
      }
      return true;
    };

    const claimed = items.filter((it) => isValidBubbleMask(it));
    for (const it of items) {
      if (!it || it.skipPass2) continue;
      if (it.bgType === "narration_box") continue;
      if (isValidBubbleMask(it)) continue;

      const anchor = it.seedBox || it.box;
      if (!anchor || anchor.w < 12 || anchor.h < 12) continue;

      // 1. Check for a nearby unclaimed uniform dark signboard/bubble with crisp light text (e.g. handheld dark sign)
      if (it.bgType === "action_overlay" && !it.mask) {
        const darkOffsets = [
          [0, 0.55],
          [0, 0.85],
          [0, -0.55],
          [0.55, 0],
          [-0.55, 0]
        ];
        let snappedDark = false;
        for (const [ox, oy] of darkOffsets) {
          const px = Math.max(0, Math.min(imgW - anchor.w, Math.round(anchor.x + ox * anchor.w)));
          const py = Math.max(0, Math.min(imgH - anchor.h, Math.round(anchor.y + oy * anchor.h)));
          if (!hasRealDarkBubbleText(srcData, imgW, imgH, px, py, anchor.w, anchor.h)) continue;
          const dMask = detectFullWhiteBubbleMask(
            srcData,
            imgW,
            imgH,
            { x: px, y: py, w: anchor.w, h: anchor.h },
            { dark: true, maxAreaRatio: 0.08 }
          );
          if (
            dMask &&
            Number(dMask.fillLuma || 255) <= 112 &&
            Number(dMask.darkInteriorPixels || 0) >= 18 &&
            Number(dMask.fillRatio || 0) >= 0.58 &&
            !claimed.some((o) => o && !o.skipPass2 && o.mask && masksShareRegion(o.mask, dMask))
          ) {
            it.bgType = "solid_bubble";
            it.mask = dMask;
            it.box = { x: dMask.x, y: dMask.y, w: dMask.w, h: dMask.h };
            it.bg = { r: dMask.fillR, g: dMask.fillG, b: dMask.fillB, luma: dMask.fillLuma };
            it.useEllipseOverride = false;
            it.softEdge = false;
            it._snapped = true;
            it._maskType = "dark_sign_snap";
            claimed.push(it);
            snappedDark = true;
            break;
          }
        }
        if (snappedDark) continue;
      }

      let snappedWhite = false;
      const snap = findUnclaimedCavityByShape(srcData, imgW, imgH, anchor, false, claimed);
      if (snap && Number(snap.darkInteriorPixels || 0) >= 28 && Number(snap.fillLuma || 0) >= 215) {
        const sdens = inkDensity(snap);
        const anchorArea = Math.max(1, anchor.w * anchor.h);
        const areaRatio = Number(snap.filledArea || 0) / anchorArea;
        if (sdens >= 0.012 && sdens <= 0.30 && areaRatio >= 0.35 && areaRatio <= 3.8) {
          // Strict same-panel local snap cap (<= 22% of width, <= 1.45x anchor size) & block crossing panel borders!
          const acx = anchor.x + anchor.w / 2;
          const acy = anchor.y + anchor.h / 2;
          const dist = Math.hypot(snap.centroidX - acx, snap.centroidY - acy);
          const maxSnapDist = Math.min(imgW * 0.22, Math.max(anchor.w, anchor.h) * 1.45);
          const snapGlyphs = countTextGlyphComponents(srcData, imgW, imgH, snap, it.rawText);
          if (
            dist <= maxSnapDist &&
            snapGlyphs.hasRealText &&
            !crossesPanelGutter(srcData, imgW, imgH, acx, acy, snap.centroidX, snap.centroidY)
          ) {
            it.bgType = "solid_bubble";
            it.mask = snap;
            it.box = { x: snap.x, y: snap.y, w: snap.w, h: snap.h };
            it.bg = { r: snap.fillR, g: snap.fillG, b: snap.fillB, luma: snap.fillLuma };
            it.useEllipseOverride = false;
            it.softEdge = false;
            it._snapped = true;
            claimed.push(it);
            snappedWhite = true;
          }
        }
      }

      // CRITICAL FACE GUARD: if a white mask failed glyph validation (landed on a face/forehead/blank area)
      // and no valid text-bearing bubble was found in the same panel, NEVER erase the face/background!
      if (!snappedWhite && it.mask && Number(it.mask.fillLuma || 255) >= 175) {
        it.mask = null;
        it.bgType = "action_overlay";
        it.useEllipseOverride = false;
        it.softEdge = false;
        it._maskType = "face_guard_no_erase";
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

  /**
   * Ensure sibling boxes inside the same closed white multi-lobe bubble share a single full erasure mask:
   * 1) Adopt any unmasked item whose seedBox center (or >=28% area) falls inside a sibling's bright mask.
   * 2) For nearby bright sibling clusters where 1+ item failed BFS due to single-lobe area/dimension caps,
   *    re-run BFS once with the union seedBox as areaSeedBox (still bounded by strict pageCapRatio) so 100%
   *    of original English ink is erased and all siblings enter 2D mask partitioning instead of colliding!
   */
  function adoptAndRecoverSharedBubbleMasks(items, srcData, imgW, imgH) {
    const isBrightMask = (m) => Boolean(m && m.filledMask && Number(m.fillLuma || 0) >= 195);
    const pointInMask = (m, gx, gy) => {
      const rx = Math.round(gx - m.x);
      const ry = Math.round(gy - m.y);
      if (rx < 0 || ry < 0 || rx >= m.w || ry >= m.h) return false;
      return m.filledMask[ry * m.w + rx] === 1;
    };
    const seedOverlapWithMask = (seed, m) => {
      const x1 = Math.max(m.x, Math.floor(seed.x));
      const y1 = Math.max(m.y, Math.floor(seed.y));
      const x2 = Math.min(m.x + m.w, Math.ceil(seed.x + seed.w));
      const y2 = Math.min(m.y + m.h, Math.ceil(seed.y + seed.h));
      if (x2 <= x1 || y2 <= y1) return 0;
      let hit = 0;
      let total = 0;
      const stepX = Math.max(1, Math.floor((x2 - x1) / 12));
      const stepY = Math.max(1, Math.floor((y2 - y1) / 12));
      for (let gy = y1; gy < y2; gy += stepY) {
        const rowOff = (gy - m.y) * m.w;
        for (let gx = x1; gx < x2; gx += stepX) {
          total++;
          if (m.filledMask[rowOff + (gx - m.x)] === 1) hit++;
        }
      }
      const boxCoverage = ((x2 - x1) * (y2 - y1)) / Math.max(1, seed.w * seed.h);
      return total > 0 ? (hit / total) * boxCoverage : 0;
    };

    // Pass A: Adopt unmasked solid_bubble items whose seedBox genuinely sits inside a sibling's bright mask
    // (NEVER steal free-floating action_overlay text into an adjacent white/SFX cavity!)
    for (const u of items) {
      if (!u || u.skipPass2 || u.mask) continue;
      if (u.bgType !== "solid_bubble") continue;
      const seed = u.seedBox || u.box;
      if (!seed) continue;
      // Do not adopt confirmed dark bubbles/signboards into bright masks
      if (hasRealDarkBubbleText(srcData, imgW, imgH, seed.x, seed.y, seed.w, seed.h)) continue;
      const scx = seed.x + seed.w / 2;
      const scy = seed.y + seed.h / 2;
      let bestOwner = null;
      let bestOv = 0;
      for (const owner of items) {
        if (!owner || owner === u || owner.skipPass2 || !isBrightMask(owner.mask)) continue;
        const centerInside = pointInMask(owner.mask, scx, scy);
        const ov = seedOverlapWithMask(seed, owner.mask);
        if ((centerInside && ov >= 0.30) || ov >= 0.50) {
          const score = ov + (centerInside ? 0.5 : 0);
          if (score > bestOv) {
            bestOv = score;
            bestOwner = owner;
          }
        }
      }
      if (bestOwner) {
        u.mask = bestOwner.mask;
        u.bgType = "solid_bubble";
        u.bg = bestOwner.bg;
        u.useEllipseOverride = false;
        u.softEdge = Boolean(bestOwner.softEdge);
      }
    }

    // Pass B: Union-seed BFS recovery for adjacent bright solid_bubble sibling boxes that missed full connected mask
    const candidates = items.filter((it) => {
      if (!it || it.skipPass2 || it.bgType !== "solid_bubble") return false;
      const s = it.seedBox || it.box;
      if (!s) return false;
      return whiteRatioInRect(srcData, imgW, imgH, s.x, s.y, s.w, s.h) >= 0.35;
    });
    const visited = new Set();
    for (let i = 0; i < candidates.length; i++) {
      if (visited.has(i)) continue;
      const cluster = [i];
      visited.add(i);
      let head = 0;
      while (head < cluster.length) {
        const cur = candidates[cluster[head++]];
        const a = cur.seedBox || cur.box;
        for (let j = 0; j < candidates.length; j++) {
          if (visited.has(j)) continue;
          const b = candidates[j].seedBox || candidates[j].box;
          const gapX = Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)));
          const gapY = Math.max(0, Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h)));
          if (gapX <= 26 && gapY <= 26) {
            visited.add(j);
            cluster.push(j);
          }
        }
      }
      if (cluster.length < 2) continue;
      const members = cluster.map((idx) => candidates[idx]);
      const anyMissing = members.some((m) => !isBrightMask(m.mask));
      if (!anyMissing) continue;

      let ux1 = Infinity;
      let uy1 = Infinity;
      let ux2 = -Infinity;
      let uy2 = -Infinity;
      for (const m of members) {
        const s = m.seedBox || m.box;
        if (s.x < ux1) ux1 = s.x;
        if (s.y < uy1) uy1 = s.y;
        if (s.x + s.w > ux2) ux2 = s.x + s.w;
        if (s.y + s.h > uy2) uy2 = s.y + s.h;
      }
      const unionBox = { x: ux1, y: uy1, w: Math.max(20, ux2 - ux1), h: Math.max(20, uy2 - uy1) };
      if (unionBox.w * unionBox.h > imgW * imgH * 0.26) continue;

      for (const m of members) {
        const s = m.seedBox || m.box;
        const recovered = detectFullWhiteBubbleMask(srcData, imgW, imgH, s, {
          areaSeedBox: unionBox,
          maxAreaRatio: 0.22
        });
        if (!recovered || Number(recovered.fillLuma || 0) < 200 || Number(recovered.darkInteriorPixels || 0) < 20) {
          continue;
        }
        // Only adopt if this single closed bubble actually covers >= 2 members in the cluster
        const covered = members.filter((o) => {
          const os = o.seedBox || o.box;
          return (
            pointInMask(recovered, os.x + os.w / 2, os.y + os.h / 2) ||
            seedOverlapWithMask(os, recovered) >= 0.28
          );
        });
        if (covered.length >= 2) {
          for (const o of covered) {
            o.mask = recovered;
            o.bgType = "solid_bubble";
            o.bg = { r: recovered.fillR, g: recovered.fillG, b: recovered.fillB, luma: recovered.fillLuma };
            o.useEllipseOverride = false;
            o.softEdge = false;
          }
          break;
        }
      }
    }
  }

  /**
   * 1D squared Euclidean distance transform in O(n) (Felzenszwalb & Huttenlocher).
   */
  function edt1d(f, n, v, z, out) {
    const INF = 1e12;
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const d = q - v[k];
      out[q] = d * d + f[v[k]];
    }
  }

  /**
   * 2D Euclidean squared distance transform from the exterior of filledMask (1px zero border).
   * Highest values sit at lobe centers; lowest interior values sit at narrow figure-8 waists!
   */
  function computeMaskDistanceSq(fm, uw, uh) {
    const INF = 1e12;
    const pw = uw + 2;
    const ph = uh + 2;
    const maxDim = Math.max(pw, ph);
    const f = new Float64Array(maxDim);
    const out = new Float64Array(maxDim);
    const v = new Int32Array(maxDim);
    const z = new Float64Array(maxDim + 1);
    const colPass = new Float64Array(pw * ph);

    // Pass 1: along columns
    for (let x = 0; x < pw; x++) {
      for (let y = 0; y < ph; y++) {
        const inside = x > 0 && x <= uw && y > 0 && y <= uh && fm[(y - 1) * uw + (x - 1)] === 1;
        f[y] = inside ? INF : 0;
      }
      edt1d(f, ph, v, z, out);
      for (let y = 0; y < ph; y++) {
        colPass[y * pw + x] = out[y];
      }
    }

    // Pass 2: along rows
    const distSq = new Float32Array(uw * uh);
    for (let y = 1; y <= uh; y++) {
      const rowOff = y * pw;
      for (let x = 0; x < pw; x++) f[x] = colPass[rowOff + x];
      edt1d(f, pw, v, z, out);
      const dstOff = (y - 1) * uw;
      for (let x = 1; x <= uw; x++) {
        distSq[dstOff + (x - 1)] = out[x];
      }
    }
    return distSq;
  }

  /**
   * Seeded Watershed on Euclidean Distance Transform (inspired by Koharu rooms.rs):
   * Floods outward from lobe peaks in descending distance order so sibling rooms meet
   * precisely at the narrowest waist of horizontal/vertical/diagonal figure-8 bubbles,
   * even when AI seedBoxes are slightly drifted!
   */
  function watershedPartitionMask(unionMask, seedCenters, owner) {
    const uw = unionMask.w;
    const uh = unionMask.h;
    const fm = unionMask.filledMask;
    const kCount = seedCenters.length;
    if (kCount < 2 || uw < 16 || uh < 16) return false;

    const distSq = computeMaskDistanceSq(fm, uw, uh);
    let maxDistSq = 0;
    for (let i = 0; i < distSq.length; i++) {
      if (fm[i] === 1 && distSq[i] > maxDistSq) maxDistSq = distSq[i];
    }
    if (maxDistSq < 16) return false;

    // 1. Snap each seedCenter to the highest distance-transform peak in its local lobe neighborhood
    const searchRad = Math.max(18, Math.round(Math.min(uw, uh) * 0.34));
    const searchRadSq = searchRad * searchRad;
    const peaks = [];
    for (let k = 0; k < kCount; k++) {
      const lx0 = Math.max(0, Math.min(uw - 1, Math.round(seedCenters[k].x - unionMask.x)));
      const ly0 = Math.max(0, Math.min(uh - 1, Math.round(seedCenters[k].y - unionMask.y)));
      let bestIdx = -1;
      let bestScore = -Infinity;
      const y1 = Math.max(0, ly0 - searchRad);
      const y2 = Math.min(uh - 1, ly0 + searchRad);
      const x1 = Math.max(0, lx0 - searchRad);
      const x2 = Math.min(uw - 1, lx0 + searchRad);
      for (let ry = y1; ry <= y2; ry++) {
        const dy = ry - ly0;
        const rowOff = ry * uw;
        for (let rx = x1; rx <= x2; rx++) {
          const fi = rowOff + rx;
          if (fm[fi] !== 1) continue;
          const dx = rx - lx0;
          const dSeedSq = dx * dx + dy * dy;
          if (dSeedSq > searchRadSq) continue;
          // Ensure candidate pixel is closer to seed k than to other seeds (with slight tolerance)
          const gx = unionMask.x + rx;
          const gy = unionMask.y + ry;
          let closerToOther = false;
          for (let j = 0; j < kCount; j++) {
            if (j === k) continue;
            const odx = gx - seedCenters[j].x;
            const ody = gy - seedCenters[j].y;
            if (odx * odx + ody * ody < dSeedSq * 0.85) {
              closerToOther = true;
              break;
            }
          }
          if (closerToOther) continue;
          // Favor deep interior peaks (high distSq) while staying near the AI seed
          const score = Math.sqrt(distSq[fi]) * 1.6 - Math.sqrt(dSeedSq) * 0.25;
          if (score > bestScore) {
            bestScore = score;
            bestIdx = fi;
          }
        }
      }
      if (bestIdx < 0) return false;
      peaks.push(bestIdx);
    }

    // Reject if two peaks collapsed onto almost the same spot
    for (let a = 0; a < kCount; a++) {
      const ax = peaks[a] % uw;
      const ay = (peaks[a] - ax) / uw;
      for (let b = a + 1; b < kCount; b++) {
        const bx = peaks[b] % uw;
        const by = (peaks[b] - bx) / uw;
        if (Math.hypot(ax - bx, ay - by) < 12) return false;
      }
    }

    // 2. Bucketed descending-distance watershed (0.5px depth resolution)
    const maxLevel = Math.min(512, Math.max(1, Math.ceil(Math.sqrt(maxDistSq) * 2)));
    const levelOf = (fi) => Math.min(maxLevel, Math.max(0, Math.floor(Math.sqrt(distSq[fi]) * 2)));
    const buckets = Array.from({ length: maxLevel + 1 }, () => []);
    const labels = new Int16Array(uw * uh);
    labels.fill(-1);
    const inQueue = new Uint8Array(uw * uh);

    const pushNeighbors = (fi) => {
      const rx = fi % uw;
      const ry = (fi - rx) / uw;
      const nbs = [];
      if (rx > 0) nbs.push(fi - 1);
      if (rx + 1 < uw) nbs.push(fi + 1);
      if (ry > 0) nbs.push(fi - uw);
      if (ry + 1 < uh) nbs.push(fi + uw);
      for (const ni of nbs) {
        if (fm[ni] === 1 && labels[ni] === -1 && !inQueue[ni]) {
          inQueue[ni] = 1;
          buckets[levelOf(ni)].push(ni);
        }
      }
    };

    for (let k = 0; k < kCount; k++) {
      const pi = peaks[k];
      labels[pi] = k;
      inQueue[pi] = 1;
    }
    for (let k = 0; k < kCount; k++) {
      pushNeighbors(peaks[k]);
    }

    // Expand from deepest interior levels downward -> fronts meet right at the narrowest neck!
    let curLevel = maxLevel;
    while (curLevel >= 0) {
      const b = buckets[curLevel];
      if (!b.length) {
        curLevel--;
        continue;
      }
      const fi = b.pop();
      if (labels[fi] !== -1) continue;
      const rx = fi % uw;
      const ry = (fi - rx) / uw;
      let chosen = -1;
      let bestNbDist = -1;
      const checkNb = (ni) => {
        const lbl = labels[ni];
        if (lbl >= 0 && distSq[ni] > bestNbDist) {
          bestNbDist = distSq[ni];
          chosen = lbl;
        }
      };
      if (rx > 0) checkNb(fi - 1);
      if (rx + 1 < uw) checkNb(fi + 1);
      if (ry > 0) checkNb(fi - uw);
      if (ry + 1 < uh) checkNb(fi + uw);
      if (chosen >= 0) {
        labels[fi] = chosen;
        // Push newly exposed neighbors; if a neighbor has higher depth than curLevel (crossing into another bulge),
        // process it immediately by raising curLevel so flood stays monotonic.
        const nbs = [];
        if (rx > 0) nbs.push(fi - 1);
        if (rx + 1 < uw) nbs.push(fi + 1);
        if (ry > 0) nbs.push(fi - uw);
        if (ry + 1 < uh) nbs.push(fi + uw);
        for (const ni of nbs) {
          if (fm[ni] === 1 && labels[ni] === -1 && !inQueue[ni]) {
            inQueue[ni] = 1;
            const nl = levelOf(ni);
            buckets[nl].push(ni);
            if (nl > curLevel) curLevel = nl;
          }
        }
      }
    }

    // 3. Apply a clean 4px neutral gutter (2px erosion on each side of inter-room boundary)
    const counts = new Int32Array(kCount);
    const gutter = 2;
    for (let ry = 0; ry < uh; ry++) {
      const rowOff = ry * uw;
      for (let rx = 0; rx < uw; rx++) {
        const fi = rowOff + rx;
        const lbl = labels[fi];
        if (lbl < 0) continue;
        let touchesOther = false;
        const y1 = Math.max(0, ry - gutter);
        const y2 = Math.min(uh - 1, ry + gutter);
        const x1 = Math.max(0, rx - gutter);
        const x2 = Math.min(uw - 1, rx + gutter);
        for (let ny = y1; ny <= y2 && !touchesOther; ny++) {
          const nOff = ny * uw;
          for (let nx = x1; nx <= x2; nx++) {
            const ol = labels[nOff + nx];
            if (ol >= 0 && ol !== lbl) {
              touchesOther = true;
              break;
            }
          }
        }
        if (!touchesOther) {
          owner[fi] = lbl;
          counts[lbl]++;
        }
      }
    }

    // Verify every sibling lobe received a meaningful room (>= 120px & >= 5% of union area)
    const minRoomArea = Math.max(120, Math.round(unionMask.filledArea * 0.05));
    for (let k = 0; k < kCount; k++) {
      if (counts[k] < minRoomArea) {
        owner.fill(-1);
        return false;
      }
    }
    return true;
  }

  /**
   * True when the translated text is purely punctuation/symbols OR identical to the original
   * source text (no translation change) -> pass-through preserves the artist's original lettering!
   */
  function isPassThroughUnchanged(rawText, origText = "") {
    const clean = String(rawText || "").trim();
    if (!clean) return true;
    if (/^[\s.…!?؟¡¿,\-~—–·•★☆♪♫♡♥]+$/.test(clean)) return true;
    const orig = String(origText || "").trim();
    if (!orig) return false;
    const norm = (s) =>
      String(s || "")
        .toLowerCase()
        .replace(/[\s.,!?;:'"“”‘’…\-–—()\[\]~·•!?؟¡¿]+/g, "");
    const nOrig = norm(orig);
    const nVi = norm(clean);
    return Boolean(nOrig && nVi && nOrig === nVi);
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
        ((kCount >= 3 && spreadX >= uw * 0.30 && spreadX >= spreadY * 0.9) ||
          (kCount === 2 && uw >= uh * 1.18 && spreadX >= spreadY * 1.45 && spreadY <= uh * 0.24)) &&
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
        // Primary: Distance-Transform Seeded Watershed (locks partition boundary onto the narrowest figure-8 waist!)
        const watershedOk = watershedPartitionMask(unionMask, seedCenters, owner);

        if (!watershedOk) {
          // Fallback: 2D Voronoi with 2 Lloyd relaxation steps + strict 4px neutral gutter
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

          // Pass A: 2 Lloyd relaxation steps inside the 2D figure-8 mask so diagonal/vertical lobes settle cleanly on each lobe's true centroid
          for (let iter = 0; iter < 2; iter++) {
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
            const blendCentroid = iter === 0 ? 0.70 : 0.78;
            for (let k = 0; k < kCount; k++) {
              if (counts[k] > 0) {
                const cx = sumX[k] / counts[k];
                const cy = sumY[k] / counts[k];
                anchors[k].x = cx * blendCentroid + seedCenters[k].x * (1 - blendCentroid);
                anchors[k].y = cy * blendCentroid + seedCenters[k].y * (1 - blendCentroid);
              }
            }
          }

          // Pass B: Final disjoint sub-mask owner map with a strict 4px neutral gutter between sibling lobes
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
              if (Math.sqrt(d2) - Math.sqrt(d1) >= 4) {
                owner[fi] = bestK;
              }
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
          subMask.isPartitioned = true;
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
   * Smart hyphenation helper ONLY used as last resort when a single long word (e.g. "SANGOKUZAWA!" or "KHÔNGGGG!")
   * cannot fit inside a narrow bubble even near the readability floor (prevents overflowing outside bubble walls!).
   */
  function trySplitLongWordWithHyphen(word, fits) {
    const w = String(word || "");
    if (w.length < 7) return null;
    // 1. Prefer splitting inside >= 4 repeated characters (e.g. "KHÔNGGG!" -> "KHÔNGG-" + "G!")
    const repMatch = w.match(/(.)\1{3,}/);
    if (repMatch && typeof repMatch.index === "number") {
      const cut = repMatch.index + Math.ceil(repMatch[0].length / 2);
      if (cut >= 3 && w.length - cut >= 2) {
        const left = `${w.slice(0, cut)}-`;
        const right = w.slice(cut);
        if (fits(left)) return { left, right };
      }
    }
    // 2. Otherwise split a long unbroken word (>= 7 chars) at a natural syllable/vowel boundary
    const VOWEL_RE = /[aeiouyàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹ]/i;
    const minLeft = 3;
    const minRight = 3;
    let bestCut = -1;
    let bestScore = -Infinity;
    for (let i = minLeft; i <= w.length - minRight; i++) {
      const left = `${w.slice(0, i)}-`;
      if (!fits(left)) break;
      const prevCh = w[i - 1];
      const nextCh = w[i];
      // Prefer breaking right after a vowel followed by a consonant (Japanese romaji / Vietnamese syllables)
      const isVowelBreak = VOWEL_RE.test(prevCh) && !VOWEL_RE.test(nextCh);
      const balance = 1 - Math.abs(i / w.length - 0.55);
      const score = (isVowelBreak ? 2.0 : 0) + balance;
      if (score > bestScore) {
        bestScore = score;
        bestCut = i;
      }
    }
    if (bestCut >= minLeft) {
      return { left: `${w.slice(0, bestCut)}-`, right: w.slice(bestCut) };
    }
    return null;
  }

  /**
   * Pack words into lines whose max width can vary per line (ellipse chords / mask spans).
   * When allowHyphenate=true (near readability floor), long single words hyphenate cleanly to stay inside the bubble.
   */
  function packWordsIntoLineWidths(ctx, paragraphs, availWidths, size, allowHyphenate = false) {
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
            if (allowHyphenate) {
              const splitCarry = trySplitLongWordWithHyphen(carry, fits);
              if (splitCarry) {
                lines.push(splitCarry.left);
                carry = splitCarry.right;
                continue;
              }
            }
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
            // 1. Always allow splitting an already-hyphenated token right AFTER the hyphen (e.g. "HOUJOU-" / "SAN,").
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
            // 2. Near readability floor (relaxed), smart-hyphenate long words (e.g. "SANGOKUZAWA!") so text stays inside bubble
            if (allowHyphenate) {
              const splitW = trySplitLongWordWithHyphen(w, fits);
              if (splitW) {
                line = splitW.left;
                carry = splitW.right;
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
   * Strict verifier confirming a box genuinely encloses a uniform dark speech bubble / dark signboard
   * with crisp light text strokes (NEVER dark hair, turtleneck ribs, or shadow artwork!).
   */
  function hasRealDarkBubbleText(srcData, imgW, imgH, x, y, w, h) {
    const padFrac = Math.min(w, h) < 95 ? 0.08 : 0.12;
    const padX = Math.round(w * padFrac);
    const padY = Math.round(h * padFrac);
    const x1 = Math.max(0, Math.floor(x + padX));
    const y1 = Math.max(0, Math.floor(y + padY));
    const x2 = Math.min(imgW - 1, Math.ceil(x + w - padX));
    const y2 = Math.min(imgH - 1, Math.ceil(y + h - padY));
    if (x2 - x1 < 10 || y2 - y1 < 8) return false;

    const stepX = Math.max(1, Math.floor((x2 - x1) / 28));
    const stepY = Math.max(1, Math.floor((y2 - y1) / 22));
    let total = 0;
    let darkBg = 0;
    let brightText = 0;
    let brightCore = 0;
    let coreTotal = 0;
    let sharpEdgesH = 0;
    let rowsWithSharp = 0;
    const innerX1 = x1 + Math.round((x2 - x1) * 0.18);
    const innerX2 = x2 - Math.round((x2 - x1) * 0.18);
    const innerY1 = y1 + Math.round((y2 - y1) * 0.18);
    const innerY2 = y2 - Math.round((y2 - y1) * 0.18);

    for (let py = y1; py <= y2; py += stepY) {
      let prevL = -1;
      let rowSharp = 0;
      for (let px = x1; px <= x2; px += stepX) {
        const i = (py * imgW + px) * 4;
        const l = 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
        total++;
        if (l <= 95) darkBg++;
        else if (l >= 180) brightText++;
        if (px >= innerX1 && px <= innerX2 && py >= innerY1 && py <= innerY2) {
          coreTotal++;
          if (l >= 180) brightCore++;
        }
        if (prevL >= 0 && Math.abs(l - prevL) >= 85 && ((l <= 95 && prevL >= 175) || (prevL <= 95 && l >= 175))) {
          sharpEdgesH++;
          rowSharp++;
        }
        prevL = l;
      }
      if (rowSharp >= 2) rowsWithSharp++;
    }
    if (!total) return false;
    // Also count VERTICAL dark<->bright transitions: vertical black-hair highlight streaks have high sharpEdgesH
    // but near-zero sharpEdgesV, whereas real white lettering on a dark signboard has BOTH!
    let sharpEdgesV = 0;
    let colsWithSharp = 0;
    for (let px = x1; px <= x2; px += stepX) {
      let prevL = -1;
      let colSharp = 0;
      for (let py = y1; py <= y2; py += stepY) {
        const i = (py * imgW + px) * 4;
        const l = 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
        if (prevL >= 0 && Math.abs(l - prevL) >= 85 && ((l <= 95 && prevL >= 175) || (prevL <= 95 && l >= 175))) {
          sharpEdgesV++;
          colSharp++;
        }
        prevL = l;
      }
      if (colSharp >= 2) colsWithSharp++;
    }
    const darkRatio = darkBg / total;
    const brightRatio = brightText / total;
    const coreBrightRatio = coreTotal > 0 ? brightCore / coreTotal : 0;
    const minEdges = Math.min(w, h) < 95 ? 8 : 12;
    return (
      darkRatio >= 0.58 &&
      brightRatio >= 0.025 &&
      brightRatio <= 0.36 &&
      coreBrightRatio >= 0.02 &&
      sharpEdgesH >= minEdges &&
      rowsWithSharp >= 3 &&
      sharpEdgesV >= Math.max(6, Math.round(minEdges * 0.65)) &&
      colsWithSharp >= 2
    );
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
          // Reject pure blank white margins/walls: a real speech bubble must also contain text strokes
          const inkRatio = darkRatioInRect(srcData, imgW, imgH, cx, cy, rawW, rawH, 155);
          if (inkRatio < 0.015) continue;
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
   * Conservative detector for a true vertical divider / figure-8 waist pinch between TWO connected speech bubble lobes.
   * NEVER triggers on dark hair, clothing, or artwork outside a verified bright bubble!
   */
  function findVerticalBubbleDividerX(srcData, imgW, imgH, box, mask = null) {
    // 1. Mask-level figure-8 / peanut waist pinch (ONLY on verified bright solid bubble masks!)
    if (mask && mask.filledMask && Number(mask.fillLuma || 0) >= 195 && mask.w >= 48 && mask.h >= 24) {
      const mw = mask.w;
      const mh = mask.h;
      const fm = mask.filledMask;
      const colHeights = new Int32Array(mw);
      for (let rx = 0; rx < mw; rx++) {
        let filled = 0;
        for (let ry = 0; ry < mh; ry++) {
          if (fm[ry * mw + rx] === 1) filled++;
        }
        colHeights[rx] = filled;
      }
      const rxStart = Math.max(4, Math.floor(mw * 0.28));
      const rxEnd = Math.min(mw - 5, Math.ceil(mw * 0.72));
      let minVal = Infinity;
      let minRx = -1;
      for (let rx = rxStart; rx <= rxEnd; rx++) {
        if (colHeights[rx] < minVal) {
          minVal = colHeights[rx];
          minRx = rx;
        }
      }
      if (minRx > 0) {
        let leftMax = 0;
        for (let rx = 0; rx < minRx; rx++) {
          if (colHeights[rx] > leftMax) leftMax = colHeights[rx];
        }
        let rightMax = 0;
        for (let rx = minRx + 1; rx < mw; rx++) {
          if (colHeights[rx] > rightMax) rightMax = colHeights[rx];
        }
        const sideMin = Math.min(leftMax, rightMax);
        // Require a genuine deep waist pinch (<= 50% of both substantial lobes) AND text ink on BOTH sides!
        if (sideMin >= mh * 0.52 && minVal <= sideMin * 0.50 && srcData) {
          let leftInk = 0;
          let rightInk = 0;
          for (let ry = 0; ry < mh; ry += 2) {
            const gy = mask.y + ry;
            if (gy < 0 || gy >= imgH) continue;
            const rowOff = ry * mw;
            for (let rx = 0; rx < mw; rx += 2) {
              if (fm[rowOff + rx] !== 1) continue;
              const gx = mask.x + rx;
              if (gx < 0 || gx >= imgW) continue;
              const i = (gy * imgW + gx) * 4;
              const l = 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
              if (l < 155) {
                if (rx < minRx - 2) leftInk++;
                else if (rx > minRx + 2) rightInk++;
              }
            }
          }
          if (leftInk >= 18 && rightInk >= 18) {
            return mask.x + minRx;
          }
        }
      }
      return null;
    }

    // 2. Non-mask fallback: ONLY on confirmed bright white bubbles (NEVER on dark hair/collar/artwork!)
    if (!srcData) return null;
    if (whiteRatioInRect(srcData, imgW, imgH, box.x, box.y, box.w, box.h) < 0.58) return null;

    const xStart = Math.max(0, Math.floor(box.x + box.w * 0.34));
    const xEnd = Math.min(imgW - 1, Math.ceil(box.x + box.w * 0.66));
    const yTop = Math.max(0, Math.floor(box.y + box.h * 0.10));
    const yBot = Math.min(imgH - 1, Math.ceil(box.y + box.h * 0.90));
    if (xEnd <= xStart || yBot <= yTop) return null;

    let bestX = null;
    let bestDarkScore = 0;
    const stepY = Math.max(1, Math.floor((yBot - yTop) / 22));
    for (let px = xStart; px <= xEnd; px += 2) {
      let dark = 0;
      let samples = 0;
      for (let py = yTop; py <= yBot; py += stepY) {
        samples++;
        const i = (py * imgW + px) * 4;
        const luma = 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
        if (luma < 115) dark++;
      }
      const ratio = samples > 0 ? dark / samples : 0;
      if (ratio >= 0.48 && ratio > bestDarkScore) {
        bestDarkScore = ratio;
        bestX = px;
      }
    }
    return bestX;
  }

  /**
   * 2D figure-8 waist pinch detector for horizontal, vertical, AND diagonal connected double speech bubbles.
   * ONLY runs on verified bright masks (fillLuma >= 195) with deep waist pinch (<= 50% of both lobes)
   * AND confirmed dark text ink (>= 18 px) in BOTH lobes — single normal bubbles NEVER trigger!
   */
  function findBubbleDivider2D(srcData, imgW, imgH, box, mask = null) {
    const verticalX = findVerticalBubbleDividerX(srcData, imgW, imgH, box, mask);
    if (verticalX !== null) {
      return { axis: "x", splitVal: verticalX };
    }
    if (!mask || !mask.filledMask || Number(mask.fillLuma || 0) < 195 || !srcData) {
      return null;
    }
    const mw = mask.w;
    const mh = mask.h;
    const fm = mask.filledMask;

    // Helper: count enclosed text ink on both sides of a 2D predicate sideFn(rx, ry) => -1 | 0 | 1
    const countLobeInkAndBoxes = (sideFn) => {
      let inkA = 0;
      let inkB = 0;
      let aMinX = mw, aMaxX = -1, aMinY = mh, aMaxY = -1;
      let bMinX = mw, bMaxX = -1, bMinY = mh, bMaxY = -1;
      for (let ry = 0; ry < mh; ry += 2) {
        const gy = mask.y + ry;
        if (gy < 0 || gy >= imgH) continue;
        const rowOff = ry * mw;
        for (let rx = 0; rx < mw; rx += 2) {
          if (fm[rowOff + rx] !== 1) continue;
          const side = sideFn(rx, ry);
          if (side < 0) {
            if (rx < aMinX) aMinX = rx;
            if (rx > aMaxX) aMaxX = rx;
            if (ry < aMinY) aMinY = ry;
            if (ry > aMaxY) aMaxY = ry;
          } else if (side > 0) {
            if (rx < bMinX) bMinX = rx;
            if (rx > bMaxX) bMaxX = rx;
            if (ry < bMinY) bMinY = ry;
            if (ry > bMaxY) bMaxY = ry;
          } else {
            continue;
          }
          const gx = mask.x + rx;
          if (gx < 0 || gx >= imgW) continue;
          const i = (gy * imgW + gx) * 4;
          const l = 0.299 * srcData[i] + 0.587 * srcData[i + 1] + 0.114 * srcData[i + 2];
          if (l < 155) {
            if (side < 0) inkA++;
            else inkB++;
          }
        }
      }
      if (inkA < 18 || inkB < 18 || aMaxX <= aMinX || bMaxX <= bMinX || aMaxY <= aMinY || bMaxY <= bMinY) {
        return null;
      }
      return {
        boxA: { x: mask.x + aMinX, y: mask.y + aMinY, w: Math.max(36, aMaxX - aMinX + 1), h: Math.max(28, aMaxY - aMinY + 1) },
        boxB: { x: mask.x + bMinX, y: mask.y + bMinY, w: Math.max(36, bMaxX - bMinX + 1), h: Math.max(28, bMaxY - bMinY + 1) }
      };
    };

    // 1. Vertical figure-8 (top lobe + bottom lobe, Y-axis waist pinch)
    if (mh >= 56 && mw >= 28 && mh > mw * 1.25) {
      const rowWidths = new Int32Array(mh);
      for (let ry = 0; ry < mh; ry++) {
        const rowOff = ry * mw;
        let filled = 0;
        for (let rx = 0; rx < mw; rx++) {
          if (fm[rowOff + rx] === 1) filled++;
        }
        rowWidths[ry] = filled;
      }
      const ryStart = Math.max(4, Math.floor(mh * 0.28));
      const ryEnd = Math.min(mh - 5, Math.ceil(mh * 0.72));
      let minVal = Infinity;
      let minRy = -1;
      for (let ry = ryStart; ry <= ryEnd; ry++) {
        if (rowWidths[ry] < minVal) {
          minVal = rowWidths[ry];
          minRy = ry;
        }
      }
      if (minRy > 0) {
        let topMax = 0;
        for (let ry = 0; ry < minRy; ry++) if (rowWidths[ry] > topMax) topMax = rowWidths[ry];
        let botMax = 0;
        for (let ry = minRy + 1; ry < mh; ry++) if (rowWidths[ry] > botMax) botMax = rowWidths[ry];
        const sideMin = Math.min(topMax, botMax);
        if (sideMin >= mw * 0.52 && minVal <= sideMin * 0.50) {
          const res = countLobeInkAndBoxes((_, ry) => (ry < minRy - 2 ? -1 : ry > minRy + 2 ? 1 : 0));
          if (res) return { axis: "y", splitVal: mask.y + minRy, boxA: res.boxA, boxB: res.boxB };
        }
      }
    }

    // 2. Diagonal figure-8 (upper-right + lower-left, OR upper-left + lower-right)
    if (mw >= 56 && mh >= 56) {
      const diagAxes = [
        { name: "diag_main", nx: 1, ny: 1 }, // cuts along x + y = c (separates top-left vs bottom-right)
        { name: "diag_anti", nx: 1, ny: -1 } // cuts along x - y = c (separates top-right vs bottom-left)
      ];
      for (const da of diagAxes) {
        const minP = Math.min(0, da.nx * (mw - 1), da.ny * (mh - 1), da.nx * (mw - 1) + da.ny * (mh - 1));
        const maxP = Math.max(0, da.nx * (mw - 1), da.ny * (mh - 1), da.nx * (mw - 1) + da.ny * (mh - 1));
        const span = maxP - minP + 1;
        if (span < 48) continue;
        const proj = new Int32Array(span);
        for (let ry = 0; ry < mh; ry++) {
          const rowOff = ry * mw;
          for (let rx = 0; rx < mw; rx++) {
            if (fm[rowOff + rx] === 1) {
              proj[da.nx * rx + da.ny * ry - minP]++;
            }
          }
        }
        const pStart = Math.max(4, Math.floor(span * 0.30));
        const pEnd = Math.min(span - 5, Math.ceil(span * 0.70));
        let minVal = Infinity;
        let minPIdx = -1;
        for (let p = pStart; p <= pEnd; p++) {
          if (proj[p] < minVal) {
            minVal = proj[p];
            minPIdx = p;
          }
        }
        if (minPIdx <= 0) continue;
        let leftMax = 0;
        for (let p = 0; p < minPIdx; p++) if (proj[p] > leftMax) leftMax = proj[p];
        let rightMax = 0;
        for (let p = minPIdx + 1; p < span; p++) if (proj[p] > rightMax) rightMax = proj[p];
        const sideMin = Math.min(leftMax, rightMax);
        const crossRef = Math.min(mw, mh);
        if (sideMin >= crossRef * 0.48 && minVal <= sideMin * 0.48) {
          const cutC = minP + minPIdx;
          const res = countLobeInkAndBoxes((rx, ry) => {
            const v = da.nx * rx + da.ny * ry;
            return v < cutC - 3 ? -1 : v > cutC + 3 ? 1 : 0;
          });
          if (res) return { axis: da.name, boxA: res.boxA, boxB: res.boxB };
        }
      }
    }

    return null;
  }

  /**
   * Safe double-bubble splitter (horizontal, vertical, or diagonal figure-8):
   * - With a verified bright mask pinch (figure-8 bubble with ink in both lobes): split when >= 6 words.
   * - Without a mask: strictly conservative (w > h * 2.0, >= 10 words, confirmed white bubble with crisp black divider).
   * Never chops a single short clause or single oval bubble!
   */
  function splitMergedBubbleIfNeeded(box, text, bgType, readingOrder = "RTL", srcData = null, imgW = 0, imgH = 0, mask = null) {
    if (bgType !== "solid_bubble") return [{ box, text }];
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    const hasBrightMask = Boolean(mask && mask.filledMask && Number(mask.fillLuma || 0) >= 195);
    if (hasBrightMask) {
      if (words.length < 6) return [{ box, text }];
    } else {
      if (box.w <= box.h * 2.0 || words.length < 10) return [{ box, text }];
    }

    const divider = findBubbleDivider2D(srcData, imgW, imgH, box, hasBrightMask ? mask : null);
    if (!divider) {
      return [{ box, text }];
    }
    if (divider.axis === "x" && hasBrightMask && box.w <= box.h * 1.38) {
      return [{ box, text }];
    }

    const midIdx = Math.floor(words.length / 2);
    let splitAt = -1;
    let bestScore = Infinity;
    const maxOffset = Math.max(2, Math.floor(words.length * 0.28));
    for (let i = 1; i <= words.length - 2; i++) {
      const strong = /[.!?…]$/.test(words[i]);
      const weak = /[,;:]$/.test(words[i]);
      if (!strong && !weak) continue;
      const dist = Math.abs(i + 1 - midIdx);
      if (dist <= maxOffset) {
        const score = dist - (strong ? 1.5 : 0);
        if (score < bestScore) {
          bestScore = score;
          splitAt = i + 1;
        }
      }
    }
    // Without a punctuation boundary, only split at midpoint when the text is long enough (>= 8 words) to span 2 real lobes
    if (splitAt === -1) {
      if (words.length < 8) return [{ box, text }];
      splitAt = midIdx;
    }
    const firstText = words.slice(0, splitAt).join(" ").trim();
    const secondText = words.slice(splitAt).join(" ").trim();
    if (!firstText || !secondText) return [{ box, text }];

    const isRtl = String(readingOrder).toUpperCase() === "RTL";
    if (divider.axis === "x") {
      const halfGap = 3;
      const dividerX = divider.splitVal;
      const leftBox = { x: box.x, y: box.y, w: Math.max(40, dividerX - halfGap - box.x), h: box.h };
      const rightBox = { x: dividerX + halfGap, y: box.y, w: Math.max(40, box.x + box.w - (dividerX + halfGap)), h: box.h };
      return isRtl
        ? [
            { box: rightBox, text: firstText },
            { box: leftBox, text: secondText }
          ]
        : [
            { box: leftBox, text: firstText },
            { box: rightBox, text: secondText }
          ];
    }

    // Y-axis or diagonal 2D figure-8 lobes: order top-first (or right-first for RTL when nearly same height)
    const a = divider.boxA;
    const b = divider.boxB;
    const acx = a.x + a.w / 2;
    const acy = a.y + a.h / 2;
    const bcx = b.x + b.w / 2;
    const bcy = b.y + b.h / 2;
    const aFirst =
      divider.axis === "y"
        ? acy <= bcy
        : Math.abs(acy - bcy) > Math.min(a.h, b.h) * 0.35
          ? acy < bcy
          : isRtl
            ? acx > bcx
            : acx < bcx;
    return aFirst
      ? [
          { box: a, text: firstText },
          { box: b, text: secondText }
        ]
      : [
          { box: b, text: firstText },
          { box: a, text: secondText }
        ];
  }

  /**
   * Resolve overlapping/touching boxes before rendering so bubbles never eat into each other.
   */
  function boxOverlapsMaskPixels(box, mask) {
    if (!box || !mask || !mask.filledMask) return false;
    const x1 = Math.max(mask.x, Math.floor(box.x));
    const y1 = Math.max(mask.y, Math.floor(box.y));
    const x2 = Math.min(mask.x + mask.w, Math.ceil(box.x + box.w));
    const y2 = Math.min(mask.y + mask.h, Math.ceil(box.y + box.h));
    if (x2 <= x1 || y2 <= y1) return false;
    const stepX = Math.max(1, Math.floor((x2 - x1) / 14));
    const stepY = Math.max(1, Math.floor((y2 - y1) / 14));
    let hit = 0;
    let total = 0;
    for (let gy = y1; gy < y2; gy += stepY) {
      const rowOff = (gy - mask.y) * mask.w;
      for (let gx = x1; gx < x2; gx += stepX) {
        total++;
        if (mask.filledMask[rowOff + (gx - mask.x)] === 1) hit++;
      }
    }
    return total > 0 && hit / total >= 0.08;
  }

  function deoverlapBoxes(items, imgW = Infinity, imgH = Infinity, srcData = null) {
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
          // -> check actual mask pixel overlap first, then trim or apply a small background-safe nudge (<= 0.30x size)
          // so an unmasked bubble is NEVER teleported off its speech bubble onto dark artwork/cans/walls!
          if (hasMaskI !== hasMaskJ) {
            const fixedMask = hasMaskI ? (items[i].textMask || items[i].mask) : (items[j].textMask || items[j].mask);
            const movableItem = hasMaskI ? items[j] : items[i];
            const fixed = hasMaskI ? a : b;
            const movable = hasMaskI ? b : a;
            if (fixedMask && !boxOverlapsMaskPixels(movable, fixedMask)) {
              continue;
            }
            const mcx = hasMaskI ? bcx : acx;
            const mcy = hasMaskI ? bcy : acy;
            const maxW = Number.isFinite(imgW) ? imgW : Infinity;
            const maxH = Number.isFinite(imgH) ? imgH : Infinity;
            const minSafeW = Math.max(46, Math.round(movable.w * 0.58));
            const maxShiftDist = Math.max(movable.w, movable.h) * 0.30;
            const candPlacements = [
              { x: fixed.x - gap - movable.w, y: movable.y, w: movable.w, h: movable.h },
              { x: fixed.x + fixed.w + gap, y: movable.y, w: movable.w, h: movable.h },
              { x: movable.x, y: fixed.y - gap - movable.h, w: movable.w, h: movable.h },
              { x: movable.x, y: fixed.y + fixed.h + gap, w: movable.w, h: movable.h }
            ].filter((c) => {
              if (c.x < 0 || c.y < 0 || c.x + c.w > maxW || c.y + c.h > maxH) return false;
              // Never teleport a solid bubble onto dark artwork (e.g. cans, hair, walls)
              if (srcData && movableItem.bgType === "solid_bubble") {
                if (whiteRatioInRect(srcData, imgW, imgH, c.x, c.y, c.w, c.h) < 0.65) return false;
              }
              return true;
            });
            let moved = false;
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
              if (bestD <= maxShiftDist) {
                movable.x = bestP.x;
                movable.y = bestP.y;
                movableItem._deoverlapped = true;
                moved = true;
              }
            }
            if (!moved && fracX <= fracY) {
              const fcx = hasMaskI ? acx : bcx;
              if (mcx < fcx) {
                const trimmed = fixed.x - gap - movable.x;
                if (trimmed >= minSafeW) {
                  movable.w = trimmed;
                  movableItem._deoverlapped = true;
                }
              } else {
                const newX = fixed.x + fixed.w + gap;
                const trimmed = movable.x + movable.w - newX;
                if (trimmed >= minSafeW) {
                  movable.w = trimmed;
                  movable.x = newX;
                  movableItem._deoverlapped = true;
                }
              }
            } else if (!moved) {
              const fcy = hasMaskI ? acy : bcy;
              const minSafeH = Math.max(24, Math.round(movable.h * 0.58));
              if (mcy < fcy) {
                const trimmed = fixed.y - gap - movable.y;
                if (trimmed >= minSafeH) {
                  movable.h = trimmed;
                  movableItem._deoverlapped = true;
                }
              } else {
                const newY = fixed.y + fixed.h + gap;
                const trimmed = movable.y + movable.h - newY;
                if (trimmed >= minSafeH) {
                  movable.h = trimmed;
                  movable.y = newY;
                  movableItem._deoverlapped = true;
                }
              }
            }
            continue;
          }

          if (fracX <= fracY) {
            const left = acx <= bcx ? a : b;
            const right = acx <= bcx ? b : a;
            const mid = (left.x + left.w + right.x) / 2;
            const newLeftW = mid - gap - left.x;
            const newRightX = mid + gap;
            const newRightW = right.x + right.w - newRightX;
            if (newLeftW >= Math.max(46, left.w * 0.58) && newRightW >= Math.max(46, right.w * 0.58)) {
              left.w = newLeftW;
              right.w = newRightW;
              right.x = newRightX;
            }
          } else {
            const top = acy <= bcy ? a : b;
            const bot = acy <= bcy ? b : a;
            const mid = (top.y + top.h + bot.y) / 2;
            const newTopH = mid - gap - top.y;
            const newBotY = mid + gap;
            const newBotH = bot.y + bot.h - newBotY;
            if (newTopH >= Math.max(24, top.h * 0.58) && newBotH >= Math.max(24, bot.h * 0.58)) {
              top.h = newTopH;
              bot.h = newBotH;
              bot.y = newBotY;
            }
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
      const packed = packWordsIntoLineWidths(ctx, paragraphs, availWidths, size, relaxed);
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
      if (y2 < y1) return { width: 0, cx: mask.centroidX, minL: 0, maxR: 0 };
      let minL = 0;
      let maxR = mask.w - 1;
      let validRows = 0;
      for (let ry = y1; ry <= y2; ry++) {
        const rl = mask.rowLeft[ry];
        const rr = mask.rowRight[ry];
        if (rl < 0 || rr <= rl) return { width: 0, cx: mask.centroidX, minL: 0, maxR: 0 };
        if (validRows === 0 || rl > minL) minL = rl;
        if (validRows === 0 || rr < maxR) maxR = rr;
        validRows++;
      }
      if (!validRows || maxR <= minL) return { width: 0, cx: mask.centroidX, minL: 0, maxR: 0 };
      const rawSpan = maxR - minL + 1;
      // Safety margin keeps letters cleanly inside black ink outline (relaxed only as last resort)
      const safeW = Math.max(0, rawSpan * (relaxed ? 0.96 : 0.86));
      const cx = mask.x + (minL + maxR) / 2;
      return { width: safeW, cx, minL, maxR };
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
      const packed = packWordsIntoLineWidths(ctx, paragraphs, availWidths, size, relaxed);
      if (!packed || packed.length > targetN) continue;

      const actualN = packed.length;
      const actualBlockH = (actualN - 1) * lineH + ascent + descent;
      const aCenterY = Math.max(
        padY + actualBlockH / 2,
        Math.min(mask.h - padY - actualBlockH / 2, localCentroidY)
      );
      const aFirstLocalY = aCenterY - ((actualN - 1) * lineH) / 2;
      const lineSpans = [];
      let allValid = actualBlockH <= usableH;
      for (let i = 0; i < actualN && allValid; i++) {
        const sp = spanAtLocalY(aFirstLocalY + i * lineH);
        const lw = ctx.measureText(packed[i]).width;
        if (lw > sp.width + 0.5) {
          allValid = false;
        } else {
          lineSpans.push({ sp, lw });
        }
      }
      if (allValid) {
        // Align all lines onto ONE shared vertical axis (inspired by Koharu lettering) so text in lopsided
        // or tailed bubbles stays straight and balanced instead of zig-zagging per row!
        const insetFrac = relaxed ? 0.02 : 0.07;
        let commonLo = -Infinity;
        let commonHi = Infinity;
        let cxSum = 0;
        const perLineBounds = lineSpans.map(({ sp, lw }) => {
          const spanPx = Math.max(1, sp.maxR - sp.minL + 1);
          const margin = spanPx * insetFrac;
          const lo = mask.x + sp.minL + margin + lw / 2;
          const hi = mask.x + sp.maxR - margin - lw / 2;
          if (lo > commonLo) commonLo = lo;
          if (hi < commonHi) commonHi = hi;
          cxSum += sp.cx;
          return { lo, hi, cx: sp.cx };
        });
        const avgCx = cxSum / Math.max(1, lineSpans.length);
        const sharedCx =
          commonLo <= commonHi
            ? Math.max(commonLo, Math.min(commonHi, avgCx))
            : avgCx;
        const finalCxs = perLineBounds.map(({ lo, hi, cx }) => {
          if (lo <= hi) {
            return Math.max(lo, Math.min(hi, sharedCx));
          }
          return cx;
        });
        return {
          fits: true,
          lines: packed,
          lineCxs: finalCxs,
          startY: mask.y + aFirstLocalY
        };
      }
    }

    const fallbackLines = wrapLinesBalanced(ctx, text, Math.max(20, mask.w * 0.78));
    const fbStartLocalY = Math.max(
      padY + lineH / 2,
      Math.min(
        mask.h - padY - ((fallbackLines.length - 1) * lineH + lineH / 2),
        localCentroidY - ((fallbackLines.length - 1) * lineH) / 2
      )
    );
    const fbCxs = fallbackLines.map((_, idx) => {
      const sp = spanAtLocalY(fbStartLocalY + idx * lineH);
      return sp.width > 0 ? sp.cx : mask.centroidX;
    });
    return {
      fits: false,
      lines: fallbackLines,
      lineCxs: fbCxs,
      startY: mask.y + fbStartLocalY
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
    // NEVER apply this to a partitioned sub-mask (figure-8 lobe) because diagonal sub-mask bboxes overlap!
    const maskLooksCollapsed =
      mask &&
      !mask.isPartitioned &&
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

  async function renderOverlayForPage({ canvas, sourceDataUrl, cleanedSourceDataUrl = "", bubbles, settings, compositeSource = false, pageIndex = 0, usedModel = "" }) {
    try {
      const de = document.documentElement;
      de.dataset.cthRv = "v5";
      de.dataset.cthRc = String((Number(de.dataset.cthRc) || 0) + 1);
    } catch {}
    await ensureFontsLoaded(settings);
    const img = await loadHtmlImage(sourceDataUrl);
    const imgW = img.naturalWidth || img.width;
    const imgH = img.naturalHeight || img.height;
    const cleanedImg = cleanedSourceDataUrl ? await loadHtmlImage(cleanedSourceDataUrl).catch(() => null) : null;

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
      ctx.drawImage(cleanedImg || img, 0, 0, imgW, imgH);
    }

    const globalScale = Number(settings.fontScale || 1.0);
    const is4KomaExplicit = (settings.comicType || "manga") === "4koma";
    const isManga = (settings.comicType || "manga") === "manga" || is4KomaExplicit;
    const readingOrder = settings.readingOrder || "RTL";
    const items = [];
    const hasLocalCleanedItems = Array.isArray(bubbles) && bubbles.some((b) => b && b._localCleaned);
    // Pre-scan all real enclosed white speech bubbles on the page (only needed for Cloud Vision drift recovery)
    const pageBubbles = hasLocalCleanedItems ? [] : detectPageSpeechBubblesFromData(srcImgData, imgW, imgH, readingOrder);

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
      const rawText = String(b.text_vi || "")
        .replace(/\\r\\n/g, "\n")
        .replace(/\\n/g, "\n")
        .replace(/\r\n/g, "\n")
        .trim();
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

      const isLocalCleaned = Boolean(b._localCleaned);
      let bgType = b.bg_type || "solid_bubble";
      const seedBox = { x: rawX, y: rawY, w: rawW, h: rawH };
      let box = { x: rawX, y: rawY, w: rawW, h: rawH };
      let mask = null;
      let useEllipseOverride = null;
      let softEdge = false;
      let skipSplit = isLocalCleaned;
      let darkFillOverride = null;
      const __dbg = /Dù vậy|không thể không nghĩ|Trông chẳng vui vẻ|Phù\.\.\.|Thú thật|chuyện với Youta|khi cô ấy ở cạnh|Hôm nay tớ đã tiết kiệm|Không sao đâu|Nhưng\.\.\.|lấy lòng mình|vui vẻ bên mình|KHÔNG PHẢI VẬY/i.test(rawText)
        ? { t: rawText.slice(0, 30), raw: [rawX, rawY, rawW, rawH].map(Math.round), steps: [] }
        : null;
      const __ds = (label, v) => {
        if (__dbg) __dbg.steps.push([label, v]);
      };

      if (isLocalCleaned) {
        // Local AI already detected exact pixel bounds and surgically cleaned text strokes!
        // For solid white bubbles, optionally fetch the enclosed white mask for spacious oval text wrapping.
        if (bgType === "solid_bubble" && Number(b._localBgLuma ?? 255) >= 200) {
          const whiteMask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox);
          if (whiteMask && Number(whiteMask.fillLuma || 0) >= 205) {
            mask = whiteMask;
            box = { x: whiteMask.x, y: whiteMask.y, w: whiteMask.w, h: whiteMask.h };
          } else {
            // Keep tight verified box with slight breathing room inside white bubble
            box = expandBoxByPercent(seedBox, 0.06, imgW, imgH, srcImgData);
          }
        } else {
          box = { x: rawX, y: rawY, w: rawW, h: rawH };
          useEllipseOverride = false;
        }
      } else if (bgType === "solid_bubble") {
        const roughBg = sampleBorderColor(srcCtx, rawX, rawY, rawW, rawH, imgW, imgH);
        const seedWhiteRatio = whiteRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
        const seedDarkRatio = darkRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH, 110);
        const corePadX = rawW * 0.12;
        const corePadY = rawH * 0.12;
        const coreDarkRatio = darkRatioInRect(
          srcImgData,
          imgW,
          imgH,
          rawX + corePadX,
          rawY + corePadY,
          Math.max(8, rawW - corePadX * 2),
          Math.max(8, rawH - corePadY * 2),
          110
        );
        // Check core interior too so a handheld dark signboard whose edge touches white background is STILL caught!
        const hasDarkText = hasRealDarkBubbleText(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
        const darkCandidate =
          hasDarkText &&
          ((roughBg.luma < 115 && seedWhiteRatio < 0.25) ||
            (seedDarkRatio >= 0.50 && seedDarkRatio > seedWhiteRatio * 1.4 && coreDarkRatio >= 0.54));
        __ds("seed", {
          luma: Math.round(roughBg.luma),
          sw: +seedWhiteRatio.toFixed(2),
          sd: +seedDarkRatio.toFixed(2),
          cd: +coreDarkRatio.toFixed(2),
          darkCandidate,
          bgType0: bgType,
          text: rawText.slice(0, 24)
        });
        let resolvedDark = false;

        // Dark-filled bubble/signboard with verified light text (NEVER hair, collar, or shadow artwork!)
        // If a real white speech bubble sits right beside seedBox, seedBox almost certainly drifted off that bubble onto dark hair!
        const hasAdjacentWhiteBubble = pageBubbles.some((pb) => {
          const d = Math.hypot(pb.centroidX - (rawX + rawW / 2), pb.centroidY - (rawY + rawH / 2));
          return d <= Math.min(imgW * 0.24, Math.max(rawW, rawH) * 1.35);
        });
        if (darkCandidate && !hasAdjacentWhiteBubble) {
          const darkMask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox, {
            dark: true,
            maxAreaRatio: 0.08
          });
          const darkBounds = darkMask ? null : detectDarkBubbleBounds(srcImgData, imgW, imgH, seedBox);
          if (darkMask) {
            mask = darkMask;
            box = { x: darkMask.x, y: darkMask.y, w: darkMask.w, h: darkMask.h };
            resolvedDark = true;
          } else if (
            darkBounds &&
            boxUniformityRatio(srcImgData, imgW, imgH, darkBounds.x, darkBounds.y, darkBounds.w, darkBounds.h, darkBounds.fillLuma, {
              tol: 24,
              maxSpread: 44
            }) >= 0.70
          ) {
            box = { x: darkBounds.x, y: darkBounds.y, w: darkBounds.w, h: darkBounds.h };
            useEllipseOverride = true;
            darkFillOverride = {
              r: darkBounds.fillR,
              g: darkBounds.fillG,
              b: darkBounds.fillB,
              luma: darkBounds.fillLuma
            };
            resolvedDark = true;
          }
        }

        if (resolvedDark) {
          // done
        } else if (roughBg.luma < 165 && seedWhiteRatio < 0.25) {
          // Never paint a flat gray or black oval over dark/gray artwork, hair, or sleeves -> clean halo overlay!
          bgType = "action_overlay";
        } else if (roughBg.luma >= 190 || seedWhiteRatio >= 0.30) {
          // Primary path: BFS flood-fill + reverse-BFS hole fill (white / very-light solid bubbles only!)
          mask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox);
          __ds("full", mask ? { b: [mask.x, mask.y, mask.w, mask.h].map(Math.round), area: Math.round(mask.filledArea), luma: mask.fillLuma && Math.round(mask.fillLuma) } : null);
          if (mask) {
            box = { x: mask.x, y: mask.y, w: mask.w, h: mask.h };
          } else if (seedWhiteRatio >= 0.50) {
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
              const openW = openBox ? openBox.w : 0;
              const openH = openBox ? openBox.h : 0;
              const openLooksReasonable =
                openBox &&
                openW <= Math.max(seedBox.w * 1.9, 260) &&
                openH <= Math.max(seedBox.h * 1.9, 260) &&
                whiteRatioInRect(srcImgData, imgW, imgH, openBox.x, openBox.y, openBox.w, openBox.h) >= 0.65;
              if (openLooksReasonable) {
                box = { x: openBox.x, y: openBox.y, w: openBox.w, h: openBox.h };
                useEllipseOverride = openBox.useEllipse;
                softEdge = openBox.softEdge;
                skipSplit = true;
              } else {
                const snapped = snapBoxToWhiteBubble(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
                __ds("snap", [snapped.x, snapped.y, snapped.w, snapped.h].map(Math.round));
                box = snapped;
                if (
                  snapped.forceOverlay ||
                  whiteRatioInRect(srcImgData, imgW, imgH, box.x, box.y, box.w, box.h) < 0.62
                ) {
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
            if (
              snapped.forceOverlay ||
              whiteRatioInRect(srcImgData, imgW, imgH, box.x, box.y, box.w, box.h) < 0.62
            ) {
              bgType = "action_overlay";
            } else if (isManga) {
              box = expandBoxByPercent(box, 0.05, imgW, imgH, srcImgData);
            }
          }
        } else {
          bgType = "action_overlay";
        }
      } else if (bgType === "action_overlay") {
        // Fix spiky/burst/radiating white shout bubbles misclassified by AI as action_overlay
        const seedWhiteRatio = whiteRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
        if (seedWhiteRatio >= 0.48) {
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
          // Dark uniform bubble/signboard with verified white text mislabeled as action_overlay
          const roughBg = sampleBorderColor(srcCtx, rawX, rawY, rawW, rawH, imgW, imgH);
          const seedDarkRatio = darkRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH, 110);
          if (
            ((roughBg.luma < 115 && seedWhiteRatio < 0.22) ||
              (seedDarkRatio >= 0.56 && seedDarkRatio > seedWhiteRatio * 1.6 && roughBg.luma < 130)) &&
            hasRealDarkBubbleText(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH)
          ) {
            const darkMask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox, {
              dark: true,
              maxAreaRatio: 0.08
            });
            const darkBounds = darkMask ? null : detectDarkBubbleBounds(srcImgData, imgW, imgH, seedBox);
            if (darkMask) {
              bgType = "solid_bubble";
              mask = darkMask;
              box = { x: darkMask.x, y: darkMask.y, w: darkMask.w, h: darkMask.h };
            } else if (
              darkBounds &&
              boxUniformityRatio(srcImgData, imgW, imgH, darkBounds.x, darkBounds.y, darkBounds.w, darkBounds.h, darkBounds.fillLuma, {
                tol: 26,
                maxSpread: 50
              }) >= 0.58
            ) {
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
                tol: 26,
                maxSpread: 50
              }) >= 0.65
            ) {
              bgType = "solid_bubble";
              box = { x: rawX, y: rawY, w: rawW, h: rawH };
              useEllipseOverride = false;
            }
          }
        }
      } else if (bgType === "narration_box") {
        // Expand enclosed narration boxes via BFS (capped strictly to prevent wiping skies or character foreheads!)
        useEllipseOverride = false;
        const roughBg = sampleBorderColor(srcCtx, rawX, rawY, rawW, rawH, imgW, imgH);
        const seedWhiteRatio = whiteRatioInRect(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH);
        const seedUniform = boxUniformityRatio(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH, roughBg.luma, {
          tol: 22,
          maxSpread: 32
        });
        if (roughBg.luma >= 190 || seedWhiteRatio >= 0.35) {
          mask = detectFullWhiteBubbleMask(srcImgData, imgW, imgH, seedBox, {
            maxAreaRatio: isManga ? 0.14 : 0.26
          });
          if (mask) {
            box = { x: mask.x, y: mask.y, w: mask.w, h: mask.h };
          } else if (seedWhiteRatio >= 0.72 && seedUniform >= 0.68) {
            // Crisp uniform white narration rectangle (tight to seedBox)
            box = { x: rawX, y: rawY, w: rawW, h: rawH };
            skipSplit = true;
          } else {
            // Open text on light halftone/sky/face -> NEVER paint a giant solid white rectangle! Use clean halo overlay.
            bgType = "action_overlay";
            box = { x: rawX, y: rawY, w: rawW, h: rawH };
            skipSplit = true;
          }
        } else if (
          roughBg.luma < 115 &&
          hasRealDarkBubbleText(srcImgData, imgW, imgH, rawX, rawY, rawW, rawH) &&
          seedUniform >= 0.62
        ) {
          // Dark narration / handheld dark signboard rectangle
          box = { x: rawX, y: rawY, w: rawW, h: rawH };
          skipSplit = true;
        } else {
          bgType = "action_overlay";
          box = { x: rawX, y: rawY, w: rawW, h: rawH };
          skipSplit = true;
        }
      }

      // Snap left/right-shifted spiky black-aura edge bubbles into their adjacent unclaimed white cavity.
      // NEVER do this for Local AI verified blocks or in-place dark bubbles!
      if (!isLocalCleaned && !mask && bgType === "action_overlay") {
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
      // Check merged double-bubble split even when a connected BFS mask exists (partitionSharedMasks splits the shared mask via Voronoi!)
      const splitCandidates = skipSplit
        ? [{ box, text: rawText }]
        : splitMergedBubbleIfNeeded(box, rawText, bgType, readingOrder, srcImgData, imgW, imgH, mask);
      const didSplit = splitCandidates.length > 1;
      const parts = splitCandidates.map((part) => ({
        ...part,
        mask: mask || null,
        seedBox: didSplit ? part.box : seedBox
      }));
      if (__dbg) {
        __dbg.final = {
          bgType,
          box: [box.x, box.y, box.w, box.h].map(Math.round),
          bgLuma: Math.round(bg.luma),
          hasMask: Boolean(mask),
          didSplit,
          resolvedDark: typeof resolvedDark !== "undefined" ? resolvedDark : null,
          useEllipseOverride,
          softEdge
        };
        const prev = document.documentElement.dataset.cthDbg3 ? JSON.parse(document.documentElement.dataset.cthDbg3) : [];
        prev.push(__dbg);
        document.documentElement.dataset.cthDbg3 = JSON.stringify(prev);
      }
      const maskType = mask
        ? (mask.softEdge ? "sealed_ray" : mask.isRectangular ? "bfs_rect" : "bfs_bubble")
        : darkFillOverride
          ? "dark_oval"
          : bgType;
      for (const part of parts) {
        items.push({
          b,
          rawText: part.text,
          bgType,
          seedBox: part.seedBox || seedBox,
          box: part.box,
          bg,
          mask: part.mask || null,
          useEllipseOverride,
          softEdge,
          skipPass1: Boolean(isLocalCleaned && cleanedImg),
          _localCleaned: isLocalCleaned,
          _wasSplit: didSplit,
          _maskType: isLocalCleaned ? "local_neural" : maskType,
          _narrowGuard: false,
          _skippedReason: "",
          __dbg
        });
      }
    }

    // Pass-through & pure SFX guardrail: skip pure punctuation, unchanged source text, AND pure SFX noise (*crack, zzzz...)
    // so SFX noise NEVER gets drawn or snaps onto a real speech bubble!
    for (const item of items) {
      if (item.skipPass2) continue;
      if (isPureSfxNoise(item.rawText)) {
        item.skipPass1 = true;
        item.skipPass2 = true;
        item._skippedReason = "sfx_noise";
        continue;
      }
      if (isPassThroughUnchanged(item.rawText, item.b?.text_orig)) {
        item.skipPass1 = true;
        item.skipPass2 = true;
        item._skippedReason = "passthrough_unchanged";
      }
    }

    if (!hasLocalCleanedItems) {
      // Resolve shape mismatches (narration_box vs oval solid_bubble) & suppress duplicate overlapping text
      resolveShapeAndDuplicateCollisions(items, srcImgData, imgW, imgH);

      // Global 1-to-1 min-cost matching & single-lobe collision peel against all real white speech bubbles on the page
      matchDisplacedBubblesGlobally(items, pageBubbles, srcImgData, imgW, imgH, readingOrder);

      // Fallback local snap for any remaining drifted bubble / dark signboard
      snapDisplacedItemsToUnclaimedBubbles(items, srcImgData, imgW, imgH);

      // Deduplicate hallucinated / repeated open-text & monologue fragments across the same page
      suppressDuplicateMonologueItems(items);

      // Adopt unmasked sibling boxes inside shared bright masks & union-seed recover multi-lobe closed bubbles
      adoptAndRecoverSharedBubbleMasks(items, srcImgData, imgW, imgH);
    }

    // Split any connected multi-lobe masks into disjoint 2D Voronoi text sub-masks (4px gutter, 2-step Lloyd-centered)
    partitionSharedMasks(items);
    if (hasLocalCleanedItems && cleanedImg) {
      // Preserve skipPass1 = true for already-cleaned Local AI items even after partitionSharedMasks resets flags
      for (const it of items) {
        if (it._localCleaned) it.skipPass1 = true;
      }
    }

    // Resolve overlapping/touching non-mask boxes before drawing so bubbles never eat into each other
    if (!hasLocalCleanedItems) {
      deoverlapBoxes(items, imgW, imgH, srcImgData);
    }

    // Re-sample background luminance for any unmasked item whose box shifted or widened so text contrast stays accurate
    for (const item of items) {
      if (item.skipPass2 || item.mask) continue;
      if (item._deoverlapped) {
        item.bg = sampleBorderColor(srcCtx, item.box.x, item.box.y, item.box.w, item.box.h, imgW, imgH);
      }
    }

    // Guardrail 1: Suppress untranslated raw English echoes that drifted off the original bubble (prevents duplicate English under tail!)
    // Guardrail 2: Prevent ultra-narrow vertical text columns (1-2 words/line outside bubble edge)
    for (const item of items) {
      if (item.skipPass2) continue;
      if (item.b?._untranslatedEcho && !item.mask && !item.textMask) {
        item.skipPass1 = true;
        item.skipPass2 = true;
        item._skippedReason = "untranslated_echo_off_bubble";
        continue;
      }
      const words = String(item.rawText || "").trim().split(/\s+/).filter(Boolean);
      const activeMask = item.textMask || item.mask || null;
      const effW = activeMask ? activeMask.w : item.box.w;
      const effH = activeMask ? activeMask.h : item.box.h;
      const isUltraNarrowColumn =
        words.length >= 4 &&
        effH > 0 &&
        ((effW / effH < 0.34 && effW < Math.min(imgW * 0.14, 96)) || (effW < 52 && !is4KomaExplicit));
      if (isUltraNarrowColumn && !activeMask) {
        const targetW = Math.min(imgW - 8, Math.max(item.seedBox.w, Math.min(imgW * 0.24, 96)));
        const cx = item.seedBox.x + item.seedBox.w / 2;
        item.box = {
          x: Math.max(4, Math.min(imgW - targetW - 4, cx - targetW / 2)),
          y: item.box.y,
          w: targetW,
          h: item.box.h
        };
        if (whiteRatioInRect(srcImgData, imgW, imgH, item.box.x, item.box.y, item.box.w, item.box.h) < 0.62) {
          item.bgType = "action_overlay";
          item.bg = sampleBorderColor(srcCtx, item.box.x, item.box.y, item.box.w, item.box.h, imgW, imgH);
        }
        item._narrowGuard = true;
      }
    }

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

    // PASS 2B-1: Page-wide median font size harmonization (inspired by Koharu lettering)
    // Keeps regular dialogue bubbles visually uniform across a page (prevents overly huge letters in sparse bubbles)
    // while preserving loud shouts/action/skill bubbles and never forcing small bubbles to overflow!
    const regularDialogueItems = items.filter((it) => {
      if (!it || it.skipPass2 || !it.fitted || it.fitted.overflow) return false;
      if (it.bgType !== "solid_bubble") return false;
      const style = it.b?.style || "dialogue";
      if (style !== "dialogue" && style !== "narration") return false;
      if (it._renderMeta?.isEmphasis) return false;
      const clean = String(it.rawText || "").trim();
      if (clean.length < 4 || /[!?]{2,}/.test(clean)) return false;
      return true;
    });
    if (regularDialogueItems.length >= 3) {
      const sortedSizes = regularDialogueItems.map((it) => it.fitted.size).sort((a, b) => a - b);
      const mid = Math.floor(sortedSizes.length / 2);
      const pageMedianSize =
        sortedSizes.length % 2 === 1
          ? sortedSizes[mid]
          : Math.round((sortedSizes[mid - 1] + sortedSizes[mid]) / 2);
      const pageDialogueCap = Math.max(12, Math.round(pageMedianSize * 1.18));
      for (const item of regularDialogueItems) {
        const words = String(item.rawText || "").trim().split(/\s+/).filter(Boolean);
        // Let punchy 1-word exclamations (e.g. "HẢ!", "KHÔNG!") stay larger for comedic/dramatic punch
        if (words.length <= 1 && /[!?]$/.test(String(item.rawText || "").trim())) continue;
        if (item.fitted.size > pageDialogueCap) {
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
            pageDialogueCap,
            pcMinSize
          );
        }
      }
    }

    // PASS 2B-2: Harmonize font sizes across sibling lobes inside each multi-lobe group (max 1.20x ratio)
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
      if (activeMask && activeMask.isPartitioned && activeMask.rowLeft && activeMask.rowRight) {
        // Hard clip strictly to this lobe's disjoint sub-mask rows so sibling texts in a figure-8 bubble can NEVER overlap!
        ctx.beginPath();
        for (let ry = 0; ry < activeMask.h; ry++) {
          const rl = activeMask.rowLeft[ry];
          const rr = activeMask.rowRight[ry];
          if (rl >= 0 && rr >= rl) {
            ctx.rect(activeMask.x + rl, activeMask.y + ry, rr - rl + 1, 1.2);
          }
        }
      } else if (isOvalManga) {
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

    const toNormBox = (bx) =>
      bx
        ? [
            Math.round((bx.y / Math.max(1, imgH)) * 1000),
            Math.round((bx.x / Math.max(1, imgW)) * 1000),
            Math.round(((bx.y + bx.h) / Math.max(1, imgH)) * 1000),
            Math.round(((bx.x + bx.w) / Math.max(1, imgW)) * 1000)
          ]
        : null;
    const coordDebug = items.map((it) => ({
      id: it.b?.id || "",
      rawBox: it.b?._rawBox || it.b?.box_2d || null,
      normBox: it.b?.box_2d || null,
      finalBox: toNormBox(it.textMask || it.box),
      rawText: it.b?.text_orig || "",
      text_vi: it.rawText,
      wasSplit: Boolean(it._wasSplit),
      maskType: it.textMask ? `${it._maskType || "bfs"}_voronoi` : it._maskType || it.bgType,
      bgType: it.bgType,
      snapped: Boolean(it._snapped),
      deoverlapped: Boolean(it._deoverlapped),
      narrowGuard: Boolean(it._narrowGuard),
      skippedReason: it._skippedReason || (it.skipPass2 ? "suppressed_dup" : "")
    }));
    const missedBubbles = computeMissedSpeechBubbles(pageBubbles, items, imgW, imgH);
    console.log("[DEBUG_BUBBLE_COORDS]", {
      stage: "renderer",
      pageIdx: pageIndex,
      model: usedModel,
      imgW,
      imgH,
      detectedPageBubbles: pageBubbles.length,
      missedCount: missedBubbles.length,
      bubbles: coordDebug
    });

    return { overflowBubbles, coordDebug, missedBubbles, imgW, imgH };
  }

  async function bakeTranslatedImage({ sourceDataUrl, cleanedSourceDataUrl = "", bubbles, settings, pageIndex = 0, usedModel = "" }) {
    const offscreen = document.createElement("canvas");
    const renderRes = await renderOverlayForPage({
      canvas: offscreen,
      sourceDataUrl,
      cleanedSourceDataUrl,
      bubbles,
      settings,
      compositeSource: true,
      pageIndex,
      usedModel
    });
    const blob = await new Promise((resolve) => {
      try {
        offscreen.toBlob((b) => resolve(b), "image/jpeg", 0.92);
      } catch {
        resolve(null);
      }
    });
    const bakedUrl = blob ? URL.createObjectURL(blob) : offscreen.toDataURL("image/jpeg", 0.92);
    return {
      overflowBubbles: renderRes?.overflowBubbles || [],
      coordDebug: renderRes?.coordDebug || [],
      missedBubbles: renderRes?.missedBubbles || [],
      imgW: renderRes?.imgW || offscreen.width || 0,
      imgH: renderRes?.imgH || offscreen.height || 0,
      bakedUrl
    };
  }

  window.CTHRenderer = {
    ensureFontsLoaded,
    detectPageSpeechBubbles,
    isPureSfxNoise,
    renderOverlayForPage,
    bakeTranslatedImage
  };
})();
