"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const startButton = $("startButton");
  const stopButton = $("stopButton");
  const refreshButton = $("refreshButton");
  const fullscreenSingleButton = $("fullscreenSingleButton");
  const fullscreenQuadButton = $("fullscreenQuadButton");
  const exitFullscreenButton = $("exitFullscreenButton");
  const status = $("status");
  const modelStatus = $("modelStatus");
  const themeSelect = $("themeSelect");
  const lidarToggle = $("lidarToggle");
  const nightVisionToggle = $("nightVisionToggle");
  const confidenceRange = $("confidenceRange");
  const confidenceValue = $("confidenceValue");
  const peopleCount = $("peopleCount");
  const viewSummary = $("viewSummary");
  const fullscreenButtons = [...document.querySelectorAll("[data-fullscreen-slot]")];
  const INFERENCE_GAP_MS = 100;
  const slots = Array.from({ length: 4 }, (_, index) => {
    const canvas = $(`overlay${index + 1}`);
    return {
      index,
      video: $(`video${index + 1}`),
      canvas,
      context: canvas.getContext("2d", { alpha: true }),
      stage: $(`stage${index + 1}`),
      card: canvas.closest(".camera-card"),
      placeholder: $(`placeholder${index + 1}`),
      select: $(`cameraSelect${index + 1}`),
      filter: $(`filterSelect${index + 1}`),
      state: $(`cameraState${index + 1}`),
      stream: null,
      personCount: 0
    };
  });

  let model = null;
  let running = false;
  let connecting = false;
  let inferenceTimer = null;
  let threshold = Number(confidenceRange.value) / 100;
  let cameras = [];
  let nextCameraIndex = 0;
  let operationToken = 0;
  let fullscreenMode = null;
  let focusedSlotIndex = 0;

  function setStatus(message) { status.textContent = message; }

  function updateFullscreenButtons() {
    const active = Boolean(fullscreenMode);
    fullscreenSingleButton.setAttribute("aria-pressed", String(fullscreenMode === "single"));
    fullscreenQuadButton.setAttribute("aria-pressed", String(fullscreenMode === "quad"));
    exitFullscreenButton.hidden = !active;
  }

  function applyFullscreenMode(mode, slotIndex = focusedSlotIndex) {
    fullscreenMode = mode;
    if (mode === "single") focusedSlotIndex = slotIndex;
    document.body.classList.toggle("fullscreen-single", mode === "single");
    document.body.classList.toggle("fullscreen-quad", mode === "quad");
    slots.forEach((slot, index) => {
      slot.card.classList.toggle("fullscreen-focused", mode === "single" && index === focusedSlotIndex);
    });
    updateFullscreenButtons();
    requestAnimationFrame(() => {
      resizeCanvases();
      slots.forEach(slot => {
        if (slot.video.srcObject && slot.video.paused) slot.video.play().catch(() => {});
      });
    });
  }

  function exitFullscreenMode() {
    applyFullscreenMode(null);
  }

  function updateViewSummary() {
    const selected = slots.filter(slot => slot.select.value).length;
    const unique = new Set(slots.map(slot => slot.select.value).filter(Boolean)).size;
    viewSummary.textContent = cameras.length
      ? `${selected} / 4 views · ${cameras.length} camera${cameras.length === 1 ? "" : "s"} found${selected > unique ? ` · ${selected - unique} shared` : ""}`
      : "No cameras found yet";
  }

  function resizeCanvases() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const slot of slots) {
      const rect = slot.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const pixelWidth = Math.round(rect.width * dpr);
      const pixelHeight = Math.round(rect.height * dpr);
      if (slot.canvas.width !== pixelWidth || slot.canvas.height !== pixelHeight) {
        slot.canvas.width = pixelWidth;
        slot.canvas.height = pixelHeight;
      }
      slot.context.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function setTheme(theme) {
    document.body.dataset.theme = theme;
    try { localStorage.setItem("humansight-theme", theme); } catch (_) {}
  }

  function reportError(error) {
    console.error(error);
    const message = error?.name === "NotAllowedError"
      ? "Camera permission was denied. Allow camera access in your browser, then try again."
      : error?.name === "NotFoundError"
        ? "No usable camera was found. Connect a webcam and refresh the camera list."
        : error?.name === "NotReadableError"
          ? "The camera is busy in another app or unavailable. Close other camera apps and retry."
          : error?.message || "Camera operation failed.";
    setStatus(message);
  }

  function applyViewMode(slot) {
    const filter = nightVisionToggle.checked ? "night" : slot.filter.value;
    slot.stage.classList.toggle("lidar-mode", lidarToggle.checked);
    slot.stage.classList.toggle("night-vision", filter === "night");
    slot.stage.classList.toggle("mono-mode", filter === "mono");
    slot.stage.classList.toggle("contrast-mode", filter === "contrast");
    slot.stage.classList.toggle("warm-mode", filter === "warm");
  }

  function populateCameraMenus(devices, preserve = true) {
    const previous = slots.map(slot => slot.select.value);
    cameras = devices.filter(device => device.kind === "videoinput");
    slots.forEach((slot, index) => {
      const select = slot.select;
      select.replaceChildren();
      const none = document.createElement("option");
      none.value = "";
      none.textContent = "Do not use this view";
      select.append(none);
      cameras.forEach((device, cameraIndex) => {
        const option = document.createElement("option");
        option.value = device.deviceId;
        option.textContent = device.label || `Webcam ${cameraIndex + 1}`;
        select.append(option);
      });
      const previousExists = preserve && previous[index] && cameras.some(camera => camera.deviceId === previous[index]);
      select.value = previousExists ? previous[index] : cameras[index]?.deviceId || "";
      select.disabled = connecting || running || !cameras.length;
    });
    updateViewSummary();
  }

  async function refreshCameras(requestPermission = false, preserve = true) {
    if (!navigator.mediaDevices?.enumerateDevices) {
      throw new Error("Camera discovery is not available. Open this page using HTTPS or localhost in a supported browser.");
    }
    let temporaryStream;
    if (requestPermission) {
      if (!navigator.mediaDevices.getUserMedia) throw new Error("This browser does not support camera access.");
      temporaryStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      populateCameraMenus(devices, preserve);
    } finally {
      temporaryStream?.getTracks().forEach(track => track.stop());
    }
    if (!cameras.length) throw new Error("No webcams found. Connect a camera, then choose Refresh cameras.");
  }

  function stopInference() {
    running = false;
    if (inferenceTimer !== null) clearTimeout(inferenceTimer);
    inferenceTimer = null;
  }

  function releaseViews(stopTracks = true) {
    const streams = new Set(slots.map(slot => slot.stream).filter(Boolean));
    if (stopTracks) streams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
    slots.forEach(slot => {
      slot.stream = null;
      slot.personCount = 0;
      slot.video.pause();
      slot.video.srcObject = null;
      slot.context.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
      slot.placeholder.hidden = false;
      slot.state.textContent = "Standby";
      slot.state.classList.remove("connected");
      slot.select.disabled = connecting || !cameras.length;
    });
  }

  async function disconnectAll(showMessage = true) {
    operationToken++;
    connecting = false;
    stopInference();
    releaseViews(true);
    startButton.disabled = false;
    stopButton.disabled = true;
    refreshButton.disabled = false;
    peopleCount.textContent = "0";
    updateViewSummary();
    if (showMessage) setStatus("All camera views disconnected.");
  }

  async function connectCameras() {
    if (connecting || running) return;
    connecting = true;
    const token = ++operationToken;
    startButton.disabled = true;
    refreshButton.disabled = true;
    setStatus("Requesting camera permission…");
    try {
      await refreshCameras(true, true);
      if (token !== operationToken) return;
      const chosen = slots.filter(slot => slot.select.value);
      if (!chosen.length) throw new Error("Choose at least one camera source before connecting views.");
      stopInference();
      releaseViews(true);
      const streamsByDevice = new Map();
      for (const slot of chosen) {
        if (token !== operationToken) break;
        const deviceId = slot.select.value;
        let feed = streamsByDevice.get(deviceId);
        if (!feed) {
          try {
            feed = await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: deviceId }, width: { ideal: 640, max: 1280 }, height: { ideal: 360, max: 720 }, frameRate: { ideal: 15, max: 24 } } });
            streamsByDevice.set(deviceId, feed);
          } catch (error) {
            slot.state.textContent = "Unavailable";
            console.warn(`Camera view ${slot.index + 1} could not start`, error);
            continue;
          }
        }
        slot.stream = feed;
        slot.video.srcObject = feed;
        try {
          await slot.video.play();
          slot.placeholder.hidden = true;
          slot.state.textContent = chosen.filter(item => item.select.value === deviceId).length > 1 ? "Connected · shared" : "Connected";
          slot.state.classList.add("connected");
          applyViewMode(slot);
        } catch (error) {
          slot.state.textContent = "Playback unavailable";
          console.warn(`Camera view ${slot.index + 1} could not play`, error);
        }
      }
      if (token !== operationToken) {
        streamsByDevice.forEach(feed => feed.getTracks().forEach(track => track.stop()));
        return;
      }
      const active = slots.filter(slot => slot.stream && !slot.video.paused);
      if (!active.length) {
        streamsByDevice.forEach(feed => feed.getTracks().forEach(track => track.stop()));
        throw new Error("No camera preview could start. Check camera permissions and close other apps using your webcam.");
      }
      const usedStreams = new Set(active.map(slot => slot.stream));
      streamsByDevice.forEach((feed, id) => {
        if (!usedStreams.has(feed)) {
          feed.getTracks().forEach(track => track.stop());
          streamsByDevice.delete(id);
        }
      });
      connecting = false;
      running = true;
      nextCameraIndex = 0;
      slots.forEach(slot => { slot.select.disabled = true; });
      resizeCanvases();
      stopButton.disabled = false;
      startButton.disabled = true;
      refreshButton.disabled = false;
      const physicalCameras = new Set(active.map(slot => slot.select.value)).size;
      setStatus(`${active.length} view${active.length === 1 ? "" : "s"} connected using ${physicalCameras} webcam${physicalCameras === 1 ? "" : "s"}.`);
      inferenceTimer = setTimeout(detectCameraFrame, 0);
    } catch (error) {
      if (token === operationToken) {
        connecting = false;
        startButton.disabled = false;
        refreshButton.disabled = false;
        slots.forEach(slot => { slot.select.disabled = !cameras.length; });
        reportError(error);
      }
    }
  }

  function drawScanner(ctx, width, height) {
    ctx.save();
    ctx.strokeStyle = "rgba(83, 242, 222, .18)";
    ctx.lineWidth = 1;
    const cell = Math.max(24, Math.round(width / 18));
    for (let x = 0; x <= width; x += cell) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
    for (let y = 0; y <= height; y += cell) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
    const scanY = (Date.now() % 2400) / 2400 * height;
    const band = ctx.createLinearGradient(0, scanY - 28, 0, scanY + 9);
    band.addColorStop(0, "rgba(50, 255, 226, 0)");
    band.addColorStop(1, "rgba(50, 255, 226, .28)");
    ctx.fillStyle = band;
    ctx.fillRect(0, scanY - 28, width, 37);
    ctx.fillStyle = "rgba(100, 255, 236, .95)";
    ctx.fillRect(0, scanY, width, 1.5);
    ctx.restore();
  }

  function drawDetections(slot, predictions) {
    const rect = slot.canvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    const ctx = slot.context;
    ctx.clearRect(0, 0, width, height);
    if (lidarToggle.checked) drawScanner(ctx, width, height);
    if (!width || !height || !slot.video.videoWidth || !slot.video.videoHeight) return 0;
    const sourceWidth = slot.video.videoWidth;
    const sourceHeight = slot.video.videoHeight;
    const scale = Math.max(width / sourceWidth, height / sourceHeight);
    const cropX = (sourceWidth * scale - width) / 2;
    const cropY = (sourceHeight * scale - height) / 2;
    let count = 0;
    for (const item of predictions) {
      if (item.class !== "person" || item.score < threshold) continue;
      const [x, y, w, h] = item.bbox;
      const x1 = Math.max(0, x * scale - cropX);
      const y1 = Math.max(0, y * scale - cropY);
      const x2 = Math.min(width, (x + w) * scale - cropX);
      const y2 = Math.min(height, (y + h) * scale - cropY);
      const boxWidth = x2 - x1;
      const boxHeight = y2 - y1;
      if (boxWidth <= 2 || boxHeight <= 2) continue;
      count++;
      const color = lidarToggle.checked ? "#60f5dc" : "#a6f27d";
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.shadowColor = color;
      ctx.shadowBlur = lidarToggle.checked ? 10 : 4;
      ctx.strokeRect(x1, y1, boxWidth, boxHeight);
      ctx.shadowBlur = 0;
      const label = `PERSON ${Math.round(item.score * 100)}%`;
      ctx.font = "700 11px system-ui, sans-serif";
      const labelWidth = ctx.measureText(label).width + 14;
      const labelX = Math.max(0, Math.min(x1, width - labelWidth));
      const labelY = y1 > 24 ? y1 - 22 : Math.min(height - 20, y2 + 2);
      ctx.fillStyle = "rgba(10, 25, 35, .94)";
      ctx.fillRect(labelX, labelY, labelWidth, 20);
      ctx.fillStyle = color;
      ctx.fillText(label, labelX + 7, labelY + 14);
      ctx.restore();
    }
    return count;
  }

  async function detectCameraFrame() {
    if (!running || !model) return;
    const groups = new Map();
    for (const slot of slots) {
      if (!slot.stream || slot.video.readyState < 2 || !slot.video.videoWidth) continue;
      if (!groups.has(slot.stream)) groups.set(slot.stream, []);
      groups.get(slot.stream).push(slot);
    }
    const feeds = [...groups.entries()];
    if (!feeds.length) {
      inferenceTimer = setTimeout(detectCameraFrame, 250);
      return;
    }
    const [feed, views] = feeds[nextCameraIndex % feeds.length];
    nextCameraIndex = (nextCameraIndex + 1) % feeds.length;
    try {
      const predictions = await model.detect(views[0].video, 10, 0.15);
      if (!running || !feed.active) return;
      const feedCount = drawDetections(views[0], predictions);
      views.slice(1).forEach(slot => drawDetections(slot, predictions));
      views.forEach(slot => { slot.personCount = feedCount; });
      const total = feeds.reduce((sum, [stream]) => sum + groups.get(stream)[0].personCount, 0);
      peopleCount.textContent = String(total);
      const activeViews = slots.filter(slot => slot.stream).length;
      setStatus(`${activeViews} view${activeViews === 1 ? "" : "s"} · ${feeds.length} webcam${feeds.length === 1 ? "" : "s"} · ${total} ${total === 1 ? "person" : "people"} detected`);
    } catch (error) {
      console.warn("Camera detection error", error);
      setStatus(`Detection paused: ${error.message || error}`);
    } finally {
      if (running) inferenceTimer = setTimeout(detectCameraFrame, INFERENCE_GAP_MS);
    }
  }

  async function refreshButtonAction() {
    refreshButton.disabled = true;
    setStatus("Refreshing webcam list…");
    try {
      await refreshCameras(true, true);
      setStatus(`${cameras.length} webcam${cameras.length === 1 ? "" : "s"} available. Select sources for each view.`);
    } catch (error) { reportError(error); }
    finally { refreshButton.disabled = false; }
  }

  async function enterFullscreen(element, mode, slotIndex = 0) {
    if (document.fullscreenElement && document.fullscreenElement !== element) await document.exitFullscreen();
    if (!document.fullscreenElement) await element.requestFullscreen();
    document.body.dataset.fullscreenMode = mode;
    document.body.dataset.fullscreenSlot = String(slotIndex);
    focusedSlotIndex = slotIndex;
    fullscreenMode = mode;
    fullscreenSingleButton.setAttribute("aria-pressed", String(mode === "single"));
    fullscreenQuadButton.setAttribute("aria-pressed", String(mode === "quad"));
    exitFullscreenButton.hidden = false;
    requestAnimationFrame(resizeCanvases);
  }

  async function exitFullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen();
    document.body.removeAttribute("data-fullscreen-mode");
    document.body.removeAttribute("data-fullscreen-slot");
    fullscreenMode = null;
    fullscreenSingleButton.setAttribute("aria-pressed", "false");
    fullscreenQuadButton.setAttribute("aria-pressed", "false");
    exitFullscreenButton.hidden = true;
    requestAnimationFrame(resizeCanvases);
  }

  fullscreenSingleButton.addEventListener("click", async () => {
    try { await enterFullscreen(slots[focusedSlotIndex].card, "single", focusedSlotIndex); }
    catch (error) { reportError(error); }
  });
  fullscreenQuadButton.addEventListener("click", async () => {
    try { await enterFullscreen($("cameraGrid"), "quad", 0); }
    catch (error) { reportError(error); }
  });
  exitFullscreenButton.addEventListener("click", () => { void exitFullscreen().catch(reportError); });
  fullscreenButtons.forEach(button => button.addEventListener("click", async () => {
    const index = Number(button.dataset.fullscreenSlot);
    try { await enterFullscreen(slots[index].card, "single", index); }
    catch (error) { reportError(error); }
  }));
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && fullscreenMode) {
      document.body.removeAttribute("data-fullscreen-mode");
      document.body.removeAttribute("data-fullscreen-slot");
      fullscreenMode = null;
      fullscreenSingleButton.setAttribute("aria-pressed", "false");
      fullscreenQuadButton.setAttribute("aria-pressed", "false");
      exitFullscreenButton.hidden = true;
    }
    requestAnimationFrame(resizeCanvases);
  });

  startButton.addEventListener("click", connectCameras);
  stopButton.addEventListener("click", () => { void disconnectAll(); });
  refreshButton.addEventListener("click", refreshButtonAction);
  lidarToggle.addEventListener("change", () => slots.forEach(applyViewMode));
  nightVisionToggle.addEventListener("change", () => slots.forEach(applyViewMode));
  slots.forEach(slot => {
    slot.select.addEventListener("change", updateViewSummary);
    slot.filter.addEventListener("change", () => applyViewMode(slot));
    slot.stage.addEventListener("dblclick", () => {
      focusedSlotIndex = slot.index;
      void enterFullscreen(slot.card, "single", slot.index).catch(reportError);
    });
  });
  confidenceRange.addEventListener("input", () => {
    threshold = Number(confidenceRange.value) / 100;
    confidenceValue.value = `${confidenceRange.value}%`;
    confidenceValue.textContent = `${confidenceRange.value}%`;
  });
  themeSelect.addEventListener("change", () => setTheme(themeSelect.value));
  window.addEventListener("resize", resizeCanvases);
  window.addEventListener("pagehide", () => { void disconnectAll(false); });
  navigator.mediaDevices?.addEventListener?.("devicechange", () => { void refreshCameras(false, true).catch(error => console.warn("Could not refresh cameras", error)); });

  try {
    const savedTheme = localStorage.getItem("humansight-theme");
    if (savedTheme && [...themeSelect.options].some(option => option.value === savedTheme)) themeSelect.value = savedTheme;
  } catch (_) {}
  setTheme(themeSelect.value);
  slots.forEach(applyViewMode);
  updateViewSummary();

  async function loadModel() {
    try {
      if (!window.tf || !window.cocoSsd) throw new Error("AI libraries did not load. Check your internet connection.");
      await window.tf.ready();
      model = await window.cocoSsd.load({ base: "lite_mobilenet_v2" });
      modelStatus.textContent = "Detection model ready";
      setStatus("Ready. Select camera sources, then connect views.");
    } catch (error) {
      modelStatus.textContent = "Detection model unavailable";
      setStatus(`Person detection unavailable: ${error.message || error}`);
      console.error(error);
    }
  }

  refreshCameras(false, false).catch(() => { viewSummary.textContent = "Allow camera access to discover webcams"; });
  loadModel();
})();
