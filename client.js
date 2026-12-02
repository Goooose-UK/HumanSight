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
  const slots = Array.from({ length: 4 }, (_, index) => ({
    index,
    video: $(`video${index + 1}`),
    canvas: $(`overlay${index + 1}`),
    context: $(`overlay${index + 1}`).getContext("2d"),
    stage: $(`stage${index + 1}`),
    placeholder: $(`placeholder${index + 1}`),
    select: $(`cameraSelect${index + 1}`),
    state: $(`cameraState${index + 1}`),
    stream: null,
    busy: false,
    ctx: null
  }));

  let model = null;
  let running = false;
  let animationId = null;
  let threshold = Number(confidenceRange.value) / 100;
  let cameras = [];
  let lastCount = 0;

  function setStatus(message) { status.textContent = message; }

  function resizeCanvases() {
    for (const slot of slots) {
      const rect = slot.canvas.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      if (!rect.width || !rect.height) continue;
      slot.canvas.width = Math.round(rect.width * scale);
      slot.canvas.height = Math.round(rect.height * scale);
      slot.context.setTransform(scale, 0, 0, scale, 0, 0);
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

  function populateCameraMenus(devices) {
    cameras = devices.filter(device => device.kind === "videoinput");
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
      select.disabled = cameras.length === 0;
      // Assign distinct devices by default. Never silently duplicate one camera.
      select.value = cameras[index]?.deviceId || "";
    });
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
    populateCameraMenus(await navigator.mediaDevices.enumerateDevices());
    if (!cameras.length) throw new Error("No cameras were found. Connect a camera and try again.");
  }

  async function disconnectAll(showMessage = true) {
    running = false;
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    for (const slot of slots) {
      slot.busy = false;
      slot.stream?.getTracks().forEach(track => track.stop());
      slot.stream = null;
      slot.video.pause();
      slot.video.srcObject = null;
      slot.context.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
      slot.placeholder.hidden = false;
      slot.state.textContent = "Not connected";
      slot.state.classList.remove("connected");
    }
    stopButton.disabled = true;
    startButton.disabled = false;
    peopleCount.textContent = "0";
    if (showMessage) setStatus("All cameras are disconnected.");
  }

  async function connectCameras() {
    if (startButton.disabled) return;
    startButton.disabled = true;
    setStatus("Requesting camera permission and finding cameras…");
    try {
      await discoverCameras();
      const chosen = slots.filter(slot => slot.select.value);
      if (!chosen.length) throw new Error("Select at least one camera to connect.");
      await disconnectAll(false);
      startButton.disabled = true;
      let connected = 0;
      for (const slot of chosen) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { deviceId: { exact: slot.select.value }, width: { ideal: 640 }, height: { ideal: 360 } }
          });
          slot.stream = stream;
          slot.video.srcObject = stream;
          await slot.video.play();
          slot.placeholder.hidden = true;
          slot.state.textContent = "Connected";
          slot.state.classList.add("connected");
          connected++;
        } catch (error) {
          slot.state.textContent = "Unavailable";
          console.warn(`Could not connect camera ${slot.index + 1}`, error);
        }
      }
      if (!connected) throw new Error("No selected camera could be started. Check browser permissions and camera availability.");
      running = true;
      stopButton.disabled = false;
      resizeCanvases();
      setStatus(`${connected} of ${chosen.length} selected camera${chosen.length === 1 ? "" : "s"} connected. Scanning locally.`);
      animationId = requestAnimationFrame(detectFrame);
    } catch (error) {
      startButton.disabled = false;
      reportError(error);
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

  async function detectSlot(slot) {
    if (!slot.stream || slot.busy || slot.video.readyState < 2 || !slot.video.videoWidth) return 0;
    slot.busy = true;
    try {
      const predictions = await model.detect(slot.video);
      if (!running || !slot.stream) return 0;
      const rect = slot.canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;
      const ctx = slot.context;
      ctx.clearRect(0, 0, width, height);
      if (lidarToggle.checked) drawScanner(ctx, width, height);
      const scale = Math.max(width / slot.video.videoWidth, height / slot.video.videoHeight);
      const cropX = (slot.video.videoWidth * scale - width) / 2;
      const cropY = (slot.video.videoHeight * scale - height) / 2;
      let count = 0;
      for (const item of predictions) {
        if (item.class !== "person" || item.score < threshold) continue;
        count++;
        const [x, y, boxWidth, boxHeight] = item.bbox;
        const left = width - (x * scale - cropX) - boxWidth * scale;
        const top = y * scale - cropY;
        const w = boxWidth * scale;
        const h = boxHeight * scale;
        const color = lidarToggle.checked ? "#60f5dc" : "#a6f27d";
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.shadowColor = color;
        ctx.shadowBlur = lidarToggle.checked ? 10 : 5;
        ctx.strokeRect(left, top, w, h);
        ctx.shadowBlur = 0;
        const label = `PERSON ${Math.round(item.score * 100)}%`;
        ctx.font = "700 11px system-ui, sans-serif";
        const labelWidth = ctx.measureText(label).width + 14;
        const labelTop = Math.max(0, top - 23);
        ctx.fillStyle = "rgba(10, 25, 35, .9)";
        ctx.fillRect(left, labelTop, labelWidth, 20);
        ctx.fillStyle = color;
        ctx.fillText(label, left + 7, labelTop + 14);
        ctx.restore();
      }
      return count;
    } finally {
      slot.busy = false;
    }
  }

  async function detectFrame() {
    if (!running) return;
    let count = 0;
    try {
      if (model) {
        // Run one shared model sequentially across active feeds to limit GPU load.
        for (const slot of slots) count += await detectSlot(slot);
      }
      if (running) {
        lastCount = count;
        peopleCount.textContent = String(lastCount);
        const active = slots.filter(slot => slot.stream).length;
        if (model) setStatus(`${active} camera${active === 1 ? "" : "s"} active · ${count} ${count === 1 ? "person" : "people"} detected${lidarToggle.checked ? " · scanner overlay on" : ""}${nightVisionToggle.checked ? " · night vision on" : ""}`);
      }
    } catch (error) {
      reportError(error);
    } finally {
      if (running) animationId = requestAnimationFrame(detectFrame);
    }
  }

  startButton.addEventListener("click", connectCameras);
  stopButton.addEventListener("click", () => disconnectAll());
  lidarToggle.addEventListener("change", () => {
    slots.forEach(slot => slot.stage.classList.toggle("lidar-mode", lidarToggle.checked));
  });
  nightVisionToggle.addEventListener("change", () => {
    slots.forEach(slot => slot.stage.classList.toggle("night-vision", nightVisionToggle.checked));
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
    if (!running) return;
    try {
      const selectedIds = slots.map(slot => slot.select.value);
      populateCameraMenus(await navigator.mediaDevices.enumerateDevices());
      slots.forEach((slot, index) => { if (cameras.some(camera => camera.deviceId === selectedIds[index])) slot.select.value = selectedIds[index]; });
    } catch (error) { console.warn("Could not refresh camera list", error); }
  });

  try {
    const savedTheme = localStorage.getItem("humansight-theme");
    if (savedTheme && [...themeSelect.options].some(option => option.value === savedTheme)) themeSelect.value = savedTheme;
  } catch (_) {}
  setTheme(themeSelect.value);
  slots.forEach(slot => slot.stage.classList.toggle("lidar-mode", lidarToggle.checked));

  async function loadModel() {
    try {
      if (!window.tf || !window.cocoSsd) throw new Error("AI libraries did not load. Check your internet connection.");
      await window.tf.ready();
      model = await window.cocoSsd.load();
      modelStatus.textContent = "Detection model ready";
      setStatus("Ready. Select cameras and connect to begin.");
    } catch (error) {
      modelStatus.textContent = "Detection model unavailable";
      setStatus(`Person detection unavailable: ${error.message || error}`);
      console.error(error);
    }
  }
  loadModel();
})();
