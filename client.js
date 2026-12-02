"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const startButton = $("startButton");
  const stopButton = $("stopButton");
  const status = $("status");
  const modelStatus = $("modelStatus");
  const themeSelect = $("themeSelect");
  const lidarToggle = $("lidarToggle");
  const nightVisionToggle = $("nightVisionToggle");
  const confidenceRange = $("confidenceRange");
  const confidenceValue = $("confidenceValue");
  const peopleCount = $("peopleCount");
  const viewSummary = $("viewSummary");
  const INFERENCE_GAP_MS = 60;
  const slots = Array.from({ length: 4 }, (_, index) => {
    const canvas = $(`overlay${index + 1}`);
    return {
      index,
      video: $(`video${index + 1}`),
      canvas,
      context: canvas.getContext("2d"),
      stage: $(`stage${index + 1}`),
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
  let inferenceTimer = null;
  let threshold = Number(confidenceRange.value) / 100;
  let cameras = [];
  let nextSlotIndex = 0;
  let operationToken = 0;

  function setStatus(message) { status.textContent = message; }

  function resizeCanvases() {
    const pixelRatio = window.devicePixelRatio || 1;
    for (const slot of slots) {
      const rect = slot.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const width = Math.round(rect.width * pixelRatio);
      const height = Math.round(rect.height * pixelRatio);
      if (slot.canvas.width === width && slot.canvas.height === height) continue;
      slot.canvas.width = width;
      slot.canvas.height = height;
      slot.context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    }
  }

  function setTheme(theme) {
    document.body.dataset.theme = theme;
    try { localStorage.setItem("humansight-theme", theme); } catch (_) {}
  }

  function reportError(error) {
    console.error(error);
    setStatus(error.message || "Camera operation failed.");
  }

  function applyViewMode(slot) {
    slot.stage.classList.toggle("lidar-mode", lidarToggle.checked);
    const filter = nightVisionToggle.checked ? "night" : slot.filter.value;
    slot.video.dataset.filter = filter;
    slot.stage.classList.toggle("night-vision", filter === "night");
    slot.stage.classList.toggle("mono-mode", filter === "mono");
    slot.stage.classList.toggle("contrast-mode", filter === "contrast");
    slot.stage.classList.toggle("warm-mode", filter === "warm");
  }

  function updateViewSummary() {
    const selected = slots.filter(slot => slot.select.value).length;
    const unique = new Set(slots.map(slot => slot.select.value).filter(Boolean)).size;
    viewSummary.textContent = `${selected} / 4 views selected${selected > unique ? ` · ${selected - unique} shared` : ""}`;
  }

  function populateCameraMenus(devices, keepSelection = false) {
    cameras = devices.filter(device => device.kind === "videoinput");
    const currentValues = slots.map(slot => slot.select.value);
    slots.forEach((slot, index) => {
      const select = slot.select;
      select.replaceChildren();
      const none = document.createElement("option");
      none.value = "";
      none.textContent = "Not in use";
      select.append(none);
      cameras.forEach((camera, cameraIndex) => {
        const option = document.createElement("option");
        option.value = camera.deviceId;
        option.textContent = camera.label || `Camera device ${cameraIndex + 1}`;
        select.append(option);
      });
      select.disabled = cameras.length === 0 || running;
      const preferred = keepSelection && cameras.some(camera => camera.deviceId === currentValues[index])
        ? currentValues[index]
        : cameras[index]?.deviceId || "";
      select.value = preferred;
    });
    updateViewSummary();
  }

  async function discoverCameras() {
    if (!navigator.mediaDevices?.getUserMedia || !navigator.mediaDevices?.enumerateDevices) {
      throw new Error("Camera access is unavailable. Use a supported browser on HTTPS or localhost.");
    }
    let permissionStream;
    try {
      permissionStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    } finally {
      permissionStream?.getTracks().forEach(track => track.stop());
    }
    populateCameraMenus(await navigator.mediaDevices.enumerateDevices(), true);
    if (!cameras.length) throw new Error("No cameras were found. Connect a camera and try again.");
  }

  function stopInference() {
    running = false;
    operationToken++;
    if (inferenceTimer !== null) clearTimeout(inferenceTimer);
    inferenceTimer = null;
  }

  function clearSlot(slot) {
    slot.stream = null;
    slot.personCount = 0;
    slot.video.pause();
    slot.video.srcObject = null;
    slot.context.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
    slot.placeholder.hidden = false;
    slot.state.textContent = "Standby";
    slot.state.classList.remove("connected");
    slot.select.disabled = cameras.length === 0;
  }

  async function disconnectAll(showMessage = true) {
    stopInference();
    // Shared view streams are intentionally stopped once, even when several slots use them.
    const uniqueStreams = new Set(slots.map(slot => slot.stream).filter(Boolean));
    uniqueStreams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
    slots.forEach(clearSlot);
    stopButton.disabled = true;
    startButton.disabled = false;
    peopleCount.textContent = "0";
    updateViewSummary();
    if (showMessage) setStatus("All camera views are disconnected.");
  }

  async function connectCameras() {
    if (startButton.disabled) return;
    const thisOperation = ++operationToken;
    startButton.disabled = true;
    setStatus("Requesting camera permission and finding cameras…");
    try {
      await discoverCameras();
      if (thisOperation !== operationToken) return;
      const chosen = slots.filter(slot => slot.select.value);
      if (!chosen.length) throw new Error("Select at least one camera view to connect.");

      stopInference();
      const oldStreams = new Set(slots.map(slot => slot.stream).filter(Boolean));
      oldStreams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
      slots.forEach(clearSlot);
      startButton.disabled = true;

      // Capture each physical camera only once; any number of view tiles can share that stream.
      const streamsByDevice = new Map();
      for (const slot of chosen) {
        if (thisOperation !== operationToken) break;
        const deviceId = slot.select.value;
        let stream = streamsByDevice.get(deviceId);
        if (!stream) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: false,
              video: {
                deviceId: { exact: deviceId },
                width: { ideal: 640, max: 1280 },
                height: { ideal: 360, max: 720 },
                frameRate: { ideal: 15, max: 24 }
              }
            });
            streamsByDevice.set(deviceId, stream);
          } catch (error) {
            slot.state.textContent = "Unavailable";
            console.warn(`Could not connect camera view ${slot.index + 1}`, error);
            continue;
          }
        }
        slot.stream = stream;
        slot.video.srcObject = stream;
        try {
          await slot.video.play();
          slot.placeholder.hidden = true;
          slot.state.textContent = streamsByDevice.get(deviceId) === stream &&
            chosen.filter(item => item.select.value === deviceId).length > 1
            ? "Connected · shared feed" : "Connected";
          slot.state.classList.add("connected");
          applyViewMode(slot);
        } catch (error) {
          slot.stream = null;
          slot.state.textContent = "Playback unavailable";
          console.warn(`Could not play camera view ${slot.index + 1}`, error);
        }
      }

      if (thisOperation !== operationToken) {
        streamsByDevice.forEach(stream => stream.getTracks().forEach(track => track.stop()));
        return;
      }
      const activeSlots = slots.filter(slot => slot.stream);
      if (!activeSlots.length) {
        streamsByDevice.forEach(stream => stream.getTracks().forEach(track => track.stop()));
        throw new Error("No selected camera views could be started. Check browser permissions and camera availability.");
      }
      running = true;
      nextSlotIndex = 0;
      stopButton.disabled = false;
      slots.forEach(slot => { slot.select.disabled = true; });
      resizeCanvases();
      const uniqueCount = new Set(activeSlots.map(slot => slot.select.value)).size;
      setStatus(`${activeSlots.length} view${activeSlots.length === 1 ? "" : "s"} connected from ${uniqueCount} camera${uniqueCount === 1 ? "" : "s"}. Scanning locally.`);
      inferenceTimer = setTimeout(detectNextCamera, 0);
    } catch (error) {
      if (thisOperation === operationToken) {
        startButton.disabled = false;
        reportError(error);
      }
    }
  }

  function drawScanner(ctx, width, height) {
    ctx.save();
    ctx.strokeStyle = "rgba(83, 242, 222, .13)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= width; x += 38) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
    for (let y = 0; y <= height; y += 38) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
    ctx.fillStyle = "rgba(125, 255, 239, .09)";
    for (let y = 3; y < height; y += 7) ctx.fillRect(0, y, width, 1);
    const lineY = (Date.now() % 2800) / 2800 * height;
    const glow = ctx.createLinearGradient(0, lineY - 38, 0, lineY + 10);
    glow.addColorStop(0, "rgba(45, 237, 218, 0)");
    glow.addColorStop(1, "rgba(45, 237, 218, .18)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, lineY - 38, width, 48);
    ctx.fillStyle = "rgba(111, 255, 234, .72)";
    ctx.fillRect(0, lineY, width, 1);
    ctx.restore();
  }

  function drawDetections(slot, predictions) {
    const rect = slot.canvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    const ctx = slot.context;
    ctx.clearRect(0, 0, width, height);
    if (lidarToggle.checked) drawScanner(ctx, width, height);
    if (!width || !height || !slot.video.videoWidth || !slot.video.videoHeight) return;

    // Align model coordinates with the actual centered object-fit: cover video crop.
    const scale = Math.max(width / slot.video.videoWidth, height / slot.video.videoHeight);
    const cropX = (slot.video.videoWidth * scale - width) / 2;
    const cropY = (slot.video.videoHeight * scale - height) / 2;
    let count = 0;
    for (const item of predictions) {
      if (item.class !== "person" || item.score < threshold) continue;
      const [sourceX, sourceY, sourceWidth, sourceHeight] = item.bbox;
      const rawLeft = sourceX * scale - cropX;
      const rawTop = sourceY * scale - cropY;
      const left = Math.max(0, rawLeft);
      const top = Math.max(0, rawTop);
      const right = Math.min(width, rawLeft + sourceWidth * scale);
      const bottom = Math.min(height, rawTop + sourceHeight * scale);
      const boxWidth = right - left;
      const boxHeight = bottom - top;
      if (boxWidth < 2 || boxHeight < 2) continue;
      count++;

      const color = lidarToggle.checked ? "#60f5dc" : "#a6f27d";
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, Math.min(2.5, width / 400));
      ctx.shadowColor = color;
      ctx.shadowBlur = lidarToggle.checked ? 8 : 3;
      ctx.strokeRect(left, top, boxWidth, boxHeight);
      ctx.shadowBlur = 0;
      const label = `PERSON ${Math.round(item.score * 100)}%`;
      ctx.font = "700 11px system-ui, sans-serif";
      const labelWidth = ctx.measureText(label).width + 14;
      const labelLeft = Math.min(Math.max(0, left), Math.max(0, width - labelWidth));
      const labelTop = top >= 23 ? top - 22 : Math.min(height - 20, bottom + 2);
      ctx.fillStyle = "rgba(10, 25, 35, .92)";
      ctx.fillRect(labelLeft, labelTop, labelWidth, 20);
      ctx.fillStyle = color;
      ctx.fillText(label, labelLeft + 7, labelTop + 14);
      ctx.restore();
    }
    slot.personCount = count;
  }

  async function detectNextCamera() {
    if (!running || !model) return;
    const activeSlots = slots.filter(slot => slot.stream && slot.video.readyState >= 2 && slot.video.videoWidth);
    if (!activeSlots.length) {
      inferenceTimer = setTimeout(detectNextCamera, 250);
      return;
    }
    const slot = activeSlots.find(candidate => candidate.index >= nextSlotIndex) || activeSlots[0];
    nextSlotIndex = (slot.index + 1) % slots.length;
    try {
      // Sequential inference keeps one shared model from saturating low-powered devices.
      const predictions = await model.detect(slot.video, 15, 0.15);
      if (!running || !slot.stream) return;
      drawDetections(slot, predictions);
      const total = slots.reduce((sum, item) => sum + item.personCount, 0);
      peopleCount.textContent = String(total);
      const activeCount = slots.filter(item => item.stream).length;
      const uniqueCount = new Set(slots.filter(item => item.stream).map(item => item.select.value)).size;
      setStatus(`${activeCount} views · ${uniqueCount} camera${uniqueCount === 1 ? "" : "s"} · ${total} ${total === 1 ? "person" : "people"} detected${lidarToggle.checked ? " · scanner overlay" : ""}${nightVisionToggle.checked ? " · night vision" : ""}`);
    } catch (error) {
      console.warn(`Detection failed for view ${slot.index + 1}`, error);
      slot.state.textContent = "Detection error";
    } finally {
      if (running) inferenceTimer = setTimeout(detectNextCamera, INFERENCE_GAP_MS);
    }
  }

  startButton.addEventListener("click", connectCameras);
  stopButton.addEventListener("click", () => { void disconnectAll(); });
  lidarToggle.addEventListener("change", () => slots.forEach(applyViewMode));
  nightVisionToggle.addEventListener("change", () => slots.forEach(applyViewMode));
  slots.forEach(slot => {
    slot.select.addEventListener("change", updateViewSummary);
    slot.filter.addEventListener("change", () => applyViewMode(slot));
  });
  confidenceRange.addEventListener("input", () => {
    threshold = Number(confidenceRange.value) / 100;
    confidenceValue.value = `${confidenceRange.value}%`;
    confidenceValue.textContent = `${confidenceRange.value}%`;
  });
  themeSelect.addEventListener("change", () => setTheme(themeSelect.value));
  window.addEventListener("resize", resizeCanvases);
  window.addEventListener("pagehide", () => { void disconnectAll(false); });
  navigator.mediaDevices?.addEventListener?.("devicechange", async () => {
    try { await discoverCameras(); } catch (error) { console.warn("Could not refresh camera list", error); }
  });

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
      setStatus("Ready. Select a camera source for each view.");
    } catch (error) {
      modelStatus.textContent = "Detection model unavailable";
      setStatus(`Person detection unavailable: ${error.message || error}`);
      console.error(error);
    }
  }
  loadModel();
})();
