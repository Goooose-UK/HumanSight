"use strict";

(() => {
  const toggle = document.getElementById("personSidebarToggle");
  const sidebar = document.getElementById("personSidebar");
  const canvas = document.getElementById("personSnippetCanvas");
  const countLabel = document.getElementById("personSidebarCount");
  const video = document.getElementById("video1");
  const context = canvas.getContext("2d", { alpha: false });
  let model = null;
  let enabled = false;
  let timer = null;

  toggle.addEventListener("change", () => {});
  toggle.addEventListener("click", () => {
    enabled = !enabled;
    sidebar.hidden = !enabled;
    toggle.setAttribute("aria-pressed", String(enabled));
  });

  async function loadModel() {
    await window.tf.ready();
    model = await window.cocoSsd.load({ base: "lite_mobilenet_v2" });
  }

  function drawSnippet(predictions) {
    if (!enabled) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.fillStyle = "#000";
    context.fillRect(0, 0, width, height);

    if (!video.videoWidth || !video.videoHeight) return;

    const people = predictions.filter(item => item.class === "person" && item.score >= 0.45);
    countLabel.textContent = `${people.length} ${people.length === 1 ? "person" : "people"}`;
    if (!people.length) return;

    let left = video.videoWidth;
    let top = video.videoHeight;
    let right = 0;
    let bottom = 0;
    for (const item of people) {
      const [x, y, w, h] = item.bbox;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + w);
      bottom = Math.max(bottom, y + h);
    }

    const padding = Math.round(Math.max(right - left, bottom - top) * 0.08);
    left = Math.max(0, left - padding);
    top = Math.max(0, top - padding);
    right = Math.min(video.videoWidth, right + padding);
    bottom = Math.min(video.videoHeight, bottom + padding);

    const sourceWidth = right - left;
    const sourceHeight = bottom - top;
    const scale = Math.min(width / sourceWidth, height / sourceHeight);
    const displayWidth = sourceWidth * scale;
    const displayHeight = sourceHeight * scale;
    const offsetX = (width - displayWidth) / 2;
    const offsetY = (height - displayHeight) / 2;

    for (const item of people) {
      const [x, y, w, h] = item.bbox;
      const clippedLeft = Math.max(x, left);
      const clippedTop = Math.max(y, top);
      const clippedRight = Math.min(x + w, right);
      const clippedBottom = Math.min(y + h, bottom);
      if (clippedRight <= clippedLeft || clippedBottom <= clippedTop) continue;
      const sx = clippedLeft;
      const sy = clippedTop;
      const sw = clippedRight - clippedLeft;
      const sh = clippedBottom - clippedTop;
      const dx = offsetX + (clippedLeft - left) * scale;
      const dy = offsetY + (clippedTop - top) * scale;
      const dw = sw * scale;
      const dh = sh * scale;
      context.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh);
    }
  }

  async function update() {
    if (!enabled) {
      timer = setTimeout(update, 250);
      return;
    }
    if (!model || video.readyState < 2 || !video.videoWidth) {
      timer = setTimeout(update, 250);
      return;
    }
    try {
      const predictions = await model.detect(video, 10, 0.15);
      drawSnippet(predictions);
    } catch (error) {
      console.warn("Person snippet detection paused:", error);
    }
    timer = setTimeout(update, 100);
  }

  window.addEventListener("resize", () => {
    if (enabled) drawSnippet([]);
  });

  if (window.tf && window.cocoSsd) {
    loadModel().then(() => { timer = setTimeout(update, 0); }).catch(error => {
      console.warn("Person snippet model unavailable:", error);
    });
  }
})();
