"use strict";

(() => {
  const toggle = document.getElementById("personSidebarToggle");
  const sidebar = document.getElementById("personSidebar");
  const canvas = document.getElementById("personSnippetCanvas");
  const countLabel = document.getElementById("personSidebarCount");
  const sidebarHeading = sidebar.querySelector(".person-sidebar-heading strong");
  const videoElements = [...document.querySelectorAll(".camera-card video")];
  const cameraStages = [...document.querySelectorAll(".camera-stage")];
  const filterSelects = [...document.querySelectorAll(".filter-select")];
  const context = canvas.getContext("2d", { alpha: false });
  const selectionPrompt = document.createElement("div");
  selectionPrompt.className = "person-sidebar-prompt";
  selectionPrompt.textContent = "Choose a camera view to open it full screen";
  sidebar.append(selectionPrompt);

  cameraStages.forEach(stage => {
    const watermark = document.createElement("span");
    watermark.className = "camera-watermark";
    watermark.textContent = "HumanSight";
    watermark.setAttribute("aria-hidden", "true");
    stage.append(watermark);
  });

  let model = null;
  let enabled = false;
  let selectedSlot = null;
  let timer = null;
  let previousParent = sidebar.parentElement;
  let previousSibling = sidebar.nextSibling;
  let inverted = false;

  function setInverted(slot, isInverted) {
    const stage = document.getElementById(`stage${slot + 1}`);
    stage.classList.toggle("person-view-inverted", isInverted);
    if (selectedSlot === slot) inverted = isInverted;
  }

  filterSelects.forEach((select, index) => {
    const option = document.createElement("option");
    option.value = "invert";
    option.textContent = "Inverted";
    select.append(option);
    setInverted(index, select.value === "invert");
    select.addEventListener("change", () => setInverted(index, select.value === "invert"));
  });

  function restoreSidebar() {
    if (previousParent?.isConnected) {
      previousParent.insertBefore(sidebar, previousSibling?.parentElement === previousParent ? previousSibling : null);
    }
  }

  function resetCanvas() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.fillStyle = "#000";
    context.fillRect(0, 0, width, height);
  }

  function drawSnippet(video, predictions) {
    if (!enabled || selectedSlot === null) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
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
    const offsetX = (width - sourceWidth * scale) / 2;
    const offsetY = (height - sourceHeight * scale) / 2;

    context.save();
    context.filter = inverted ? "invert(1)" : "none";
    for (const item of people) {
      const [x, y, w, h] = item.bbox;
      const sx = Math.max(x, left);
      const sy = Math.max(y, top);
      const sr = Math.min(x + w, right);
      const sb = Math.min(y + h, bottom);
      if (sr <= sx || sb <= sy) continue;
      context.drawImage(video, sx, sy, sr - sx, sb - sy,
        offsetX + (sx - left) * scale,
        offsetY + (sy - top) * scale,
        (sr - sx) * scale,
        (sb - sy) * scale);
    }
    context.restore();
  }

  async function activateCamera(index) {
    selectedSlot = index;
    const video = videoElements[index];
    inverted = filterSelects[index].value === "invert";
    sidebarHeading.textContent = `View ${String(index + 1).padStart(2, "0")} person snippet`;
    selectionPrompt.hidden = true;
    countLabel.textContent = "Waiting for camera";
    previousParent = sidebar.parentElement;
    previousSibling = sidebar.nextSibling;
    document.querySelectorAll(".camera-card")[index].append(sidebar);
    try {
      if (!document.fullscreenElement) await document.querySelectorAll(".camera-card")[index].requestFullscreen();
    } catch (error) {
      console.warn("Could not enter camera full screen:", error);
    }
    if (!video.videoWidth) countLabel.textContent = "Connect this camera";
    resetCanvas();
  }

  toggle.addEventListener("click", () => {
    enabled = !enabled;
    sidebar.hidden = !enabled;
    toggle.setAttribute("aria-pressed", String(enabled));
    if (enabled) {
      selectedSlot = null;
      sidebarHeading.textContent = "Person snippet";
      selectionPrompt.hidden = false;
      countLabel.textContent = "Click a camera view";
      previousParent = sidebar.parentElement;
      previousSibling = sidebar.nextSibling;
    } else {
      restoreSidebar();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
  });

  cameraStages.forEach((stage, index) => stage.addEventListener("click", () => {
    if (enabled && selectedSlot === null) void activateCamera(index);
  }));

  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && enabled && selectedSlot !== null) {
      restoreSidebar();
      selectedSlot = null;
      sidebarHeading.textContent = "Person snippet";
      selectionPrompt.hidden = false;
      countLabel.textContent = "Click a camera view";
    }
  });

  async function update() {
    if (!enabled || selectedSlot === null || !model) {
      timer = setTimeout(update, 250);
      return;
    }
    const video = videoElements[selectedSlot];
    if (video.readyState < 2 || !video.videoWidth) {
      resetCanvas();
      countLabel.textContent = "Connect this camera";
      timer = setTimeout(update, 250);
      return;
    }
    try {
      const predictions = await model.detect(video, 10, 0.15);
      drawSnippet(video, predictions);
    } catch (error) {
      console.warn("Person snippet detection paused:", error);
    }
    timer = setTimeout(update, 120);
  }

  window.addEventListener("resize", () => {
    if (enabled && selectedSlot !== null) resetCanvas();
  });

  if (window.tf && window.cocoSsd) {
    window.tf.ready()
      .then(() => window.cocoSsd.load({ base: "lite_mobilenet_v2" }))
      .then(loadedModel => {
        model = loadedModel;
        timer = setTimeout(update, 0);
      })
      .catch(error => console.warn("Person snippet model unavailable:", error));
  }
})();
