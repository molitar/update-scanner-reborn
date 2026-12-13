/*
 * URS_VIDEO_STILLS_V1: a saved snapshot cannot play the page's videos (the
 * stored page is shown without the site's player, and many video files refuse
 * to load outside the site), so the browser showed its own "No video with
 * supported format and MIME type found" box in place of every video.
 *
 * Before the snapshot is stored, each <video> of the live scan tab is drawn to
 * a still picture (its current frame, else its poster). In the stored copy the
 * <video> is replaced by that picture, or by a plain "Video" box of the same
 * size when no picture could be taken (a cross-site video that may not be
 * copied). The original address is kept in data-updatescan-video-src only;
 * the picture is a data: address, so image change detection ignores it and a
 * moving video never reports a change.
 */

const LIVE_CAPTURE = async function() {
  const out = [];
  const toDataUrl = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  const videos = [...document.querySelectorAll("video")];
  for (let i = 0; i < videos.length && i < 200; i++) {
    const v = videos[i];
    const r = v.getBoundingClientRect();
    const item = {i, w: Math.round(r.width), h: Math.round(r.height),
      px: Math.round(r.left + scrollX), py: Math.round(r.top + scrollY),
      src: v.currentSrc || v.getAttribute("src") || "", data: null, how: "none"};
    // URS_VIDEO_STILLS_KEEP_HIDDEN_V1: a video the live page does not show (hidden by the site or
    // by the user's own scripts/filters, e.g. a Tampermonkey blacklist) stays hidden in the copy.
    let hidden = !v.getClientRects().length || r.width < 2 || r.height < 2;
    try { if (!hidden && typeof v.checkVisibility === "function") hidden = !v.checkVisibility({opacityProperty: true, visibilityProperty: true}); } catch (e) {}
    if (!hidden) { const cs = getComputedStyle(v); hidden = cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0; }
    if (hidden) { item.how = "hidden"; out.push(item); continue; }
    try {
      if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
        const scale = Math.min(1, 1280 / v.videoWidth);
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(v.videoWidth * scale));
        c.height = Math.max(1, Math.round(v.videoHeight * scale));
        const ctx = c.getContext("2d");
        ctx.drawImage(v, 0, 0, c.width, c.height);
        // URS_VIDEO_STILLS_SCREENSHOT_V1: a hardware-decoded video (8K HEVC) is copied as an
        // all-black picture. Such a copy is not used; the screenshot fallback takes over.
        const sx = document.createElement("canvas"); sx.width = 32; sx.height = 18;
        const sctx = sx.getContext("2d"); sctx.drawImage(c, 0, 0, 32, 18);
        const px = sctx.getImageData(0, 0, 32, 18).data;   // throws for a cross-site video
        let bright = 0; for (let k = 0; k < px.length; k += 4) bright = Math.max(bright, px[k], px[k + 1], px[k + 2]);
        const d = c.toDataURL("image/jpeg", 0.82);
        if (bright <= 10) item.how = "frame-black";
        else if (d.startsWith("data:image/")) { item.data = d; item.how = "frame"; }
      }
    } catch (e) { item.how = "frame-blocked"; }
    if (!item.data && v.poster) {
      try {
        const res = await fetch(v.poster, {credentials: "include", cache: "force-cache", signal: AbortSignal.timeout(10000)});
        if (res.ok) {
          const blob = await res.blob();
          if (/^image\//.test(blob.type) && blob.size < 8000000) { item.data = await toDataUrl(blob); item.how = "poster"; }
        }
      } catch (e) { /* placeholder below */ }
    }
    out.push(item);
  }
  return {count: videos.length, items: out};
};

const blobToDataUrl = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

export async function freezeSnapshotVideos(doc, tabId, log = () => {}) {
  const videos = [...doc.querySelectorAll("video")];
  if (!videos.length) return;
  let live = null;
  if (tabId != null) {
    try {
      const [res] = await browser.tabs.executeScript(tabId, {code: "(" + LIVE_CAPTURE.toString() + ")()"});
      live = res || null;
    } catch (e) {
      log(`VIDEO STILLS: live capture failed: ${e}`);
    }
  }
  // The stored HTML was serialised from the same live page, so the videos are
  // in the same order; if the counts differ the pictures are not trusted.
  const matched = live && live.count === videos.length ? live.items : [];
  // URS_VIDEO_STILLS_PAGE_CROP_V1: the same capture the diagnostic report uses (the whole page,
  // taken in tall regions from the top) is what shows the videos correctly, so every visible
  // video takes its picture from that capture: its rectangle is cut out of it. The frame copy
  // and the single-video captures below are only used if this whole-page capture fails.
  const visible = matched.filter(x => x.how !== "hidden" && x.w >= 20 && x.h >= 20 && Number.isFinite(x.px) && Number.isFinite(x.py));
  if (visible.length && tabId != null) {
    let cropped = 0;
    try {
      const [geo] = await browser.tabs.executeScript(tabId, {code: `(() => { const y = scrollY; window.scrollTo(0, 0);
        return {y, vw: document.documentElement.clientWidth || innerWidth, dpr: devicePixelRatio,
          height: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)}; })()`});
      const s = Math.min(geo.dpr || 1, 1280 / Math.max(1, geo.vw));      // output pixels per page pixel (as the report)
      const chunk = Math.max(500, Math.floor(8000 / s));
      await new Promise(r => setTimeout(r, 150));
      const canv = new Map();
      try {
        for (let y = 0; y < geo.height; y += chunk) {
          const h = Math.min(chunk, geo.height - y);
          const parts = visible.filter(v => v.py < y + h && v.py + v.h > y);
          if (!parts.length) continue;
          const shot = await browser.tabs.captureTab(tabId, {format: "png", rect: {x: 0, y, width: geo.vw, height: h}, scale: s});
          const bmp = await createImageBitmap(await (await fetch(shot)).blob());
          const k = bmp.height / h;                                        // picture pixels per page pixel
          for (const v of parts) {
            let c = canv.get(v.i);
            if (!c) { c = new OffscreenCanvas(Math.max(1, Math.round(v.w * k)), Math.max(1, Math.round(v.h * k))); canv.set(v.i, c); }
            const top = Math.max(v.py, y), bot = Math.min(v.py + v.h, y + h);
            c.getContext("2d").drawImage(bmp, v.px * k, (top - y) * k, v.w * k, (bot - top) * k,
              0, (top - v.py) * k, c.width, (bot - top) * k);
          }
          bmp.close();
        }
      } finally {
        await browser.tabs.executeScript(tabId, {code: `scrollTo(0, ${Number(geo.y) || 0})`}).catch(() => {});
      }
      for (const v of visible) {
        const c = canv.get(v.i); if (!c) continue;
        v.data = await blobToDataUrl(await c.convertToBlob({type: "image/jpeg", quality: 0.82}));
        v.how = "page-crop"; cropped++;
      }
    } catch (e) {
      log(`VIDEO STILLS: whole-page capture failed, using single captures: ${e}`);
    }
    log(`VIDEO STILLS: whole-page capture gave ${cropped} of ${visible.length} visible video(s)`);
  }
  // URS_VIDEO_STILLS_SCREENSHOT_V1: videos that gave no usable copy (black, blocked, not yet
  // decoded) are cut out of a screenshot of the scan window, which shows what is on screen.
  const needShot = matched.filter(x => !x.data && x.how !== "hidden" && x.w >= 40 && x.h >= 30).slice(0, 80);
  if (needShot.length && tabId != null) {
    let shots = 0;
    try {
      const tab = await browser.tabs.get(tabId);
      let [startY] = await browser.tabs.executeScript(tabId, {code: "scrollY"});
      // URS_VIDEO_STILLS_FAST_SHOT_V1: first the region of the page where the video is, captured
      // directly (no scrolling, fast); if that comes back black (a hardware-decoded video that
      // is not painted off screen), the video is scrolled into view and captured, waiting
      // longer once more if the picture is still black.
      const blackPic = async canvas => {
        const s = new OffscreenCanvas(32, 18); const sc = s.getContext("2d");
        sc.drawImage(canvas, 0, 0, 32, 18); const px = sc.getImageData(0, 0, 32, 18).data;
        let m = 0; for (let k = 0; k < px.length; k += 4) m = Math.max(m, px[k], px[k + 1], px[k + 2]);
        return m <= 10;
      };
      const toCanvas = async (shot, sx, sy, sw, sh) => {
        const bmp = await createImageBitmap(await (await fetch(shot)).blob());
        sw = sw == null ? bmp.width : sw; sh = sh == null ? bmp.height : sh;
        const scale = Math.min(1, 1280 / Math.max(1, sw));
        const oc = new OffscreenCanvas(Math.max(1, Math.round(sw * scale)), Math.max(1, Math.round(sh * scale)));
        oc.getContext("2d").drawImage(bmp, sx || 0, sy || 0, sw, sh, 0, 0, oc.width, oc.height);
        bmp.close();
        return oc;
      };
      let scrolled = false;
      for (const item of needShot) {
        try {
          let oc = null;
          try {
            const shot = await browser.tabs.captureTab(tab.id, {format: "png",
              rect: {x: item.px, y: item.py, width: item.w, height: item.h},
              scale: Math.min(1.5, 1280 / Math.max(1, item.w))});
            oc = await toCanvas(shot);
            if (await blackPic(oc)) oc = null; else item.how += "+region";
          } catch (e) { oc = null; }
          for (let attempt = 0; !oc && attempt < 2; attempt++) {
            const [pos] = await browser.tabs.executeScript(tabId, {code: `(() => { const v = document.querySelectorAll("video")[${item.i}]; if (!v) return null;
              v.scrollIntoView({block: "center", inline: "nearest"}); const r = v.getBoundingClientRect();
              return {x: r.left, y: r.top, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight}; })()`});
            scrolled = true;
            if (!pos) break;
            await new Promise(r => setTimeout(r, attempt ? 1000 : 400));
            const shot = await browser.tabs.captureTab(tab.id, {format: "png"});   // same capture the diagnostic report uses
            const probe = await createImageBitmap(await (await fetch(shot)).blob());
            const k = probe.width / pos.vw; probe.close();   // screenshot pixels per page pixel
            const x = Math.max(0, pos.x), y = Math.max(0, pos.y);
            const w = Math.min(pos.vw, pos.x + pos.w) - x, h = Math.min(pos.vh, pos.y + pos.h) - y;
            if (w < 20 || h < 20) break;
            const c = await toCanvas(shot, x * k, y * k, w * k, h * k);
            if (!(await blackPic(c)) || attempt === 1) { oc = c; item.how += attempt ? "+screen-wait" : "+screen"; }
          }
          if (!oc) { item.how += "+screenshot-none"; continue; }
          item.data = await blobToDataUrl(await oc.convertToBlob({type: "image/jpeg", quality: 0.82}));
          shots++;
        } catch (e) { item.how += "+screenshot-failed"; }
      }
      if (!scrolled) startY = null;
      if (startY != null) await browser.tabs.executeScript(tabId, {code: `scrollTo(0, ${Number(startY) || 0})`}).catch(() => {});
    } catch (e) {
      log(`VIDEO STILLS: screenshot fallback failed: ${e}`);
    }
    log(`VIDEO STILLS: screenshot fallback for ${needShot.length} video(s), ${shots} taken`);
  }
  let pictures = 0, boxes = 0, keptHidden = 0;
  videos.forEach((video, i) => {
    const info = matched[i] || null;
    if (info && info.how === "hidden") {
      // Not shown on the live page: keep the original tag (so the site's and the user's own
      // hiding rules still match it) but make sure it cannot appear as a broken player.
      video.setAttribute("style", (video.getAttribute("style") || "") + ";display:none !important;");
      video.removeAttribute("autoplay");
      keptHidden++;
      return;
    }
    const original = (info && info.src) || video.getAttribute("src") ||
      (video.querySelector("source[src]") && video.querySelector("source[src]").getAttribute("src")) || "";
    const repl = doc.createElement(info && info.data ? "img" : "div");
    for (const a of ["id", "class", "style", "width", "height"]) {
      if (video.hasAttribute(a)) repl.setAttribute(a, video.getAttribute(a));
    }
    const size = info && info.w > 0 && info.h > 0 ? `width:${info.w}px;height:auto;aspect-ratio:${info.w}/${info.h};max-width:100%;` : "";
    if (info && info.data) {
      repl.setAttribute("src", info.data);
      repl.setAttribute("alt", "Video (still picture)");
      repl.setAttribute("style", (repl.getAttribute("style") || "") + `;${size}object-fit:contain;background:#000;`);
      pictures++;
    } else {
      repl.textContent = "▶ Video";
      repl.setAttribute("style", (repl.getAttribute("style") || "") +
        `;${size || "width:100%;aspect-ratio:16/9;"}box-sizing:border-box;display:flex;align-items:center;justify-content:center;background:#222;color:#bbb;font:16px system-ui,sans-serif;`);
      boxes++;
    }
    repl.setAttribute("data-updatescan-video-src", original);
    if (info) repl.setAttribute("data-updatescan-video-still", info.how);
    video.replaceWith(repl);
  });
  log(`VIDEO STILLS: videos=${videos.length}; pictures=${pictures}; boxes=${boxes}; keptHidden=${keptHidden}; live=${live ? live.count : "none"}; ` +
    `how=${JSON.stringify(matched.map(x => x.how))}`);
}
