"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const video = $("video");
  const canvas = $("overlay");
  const ctx = canvas.getContext("2d");
  const stage = $("stage");
  const startButton = $("startButton");
  const stopButton = $("stopButton");
  const fullscreenButton = $("fullscreenButton");
  const placeholder = $("placeholder");
  const status = $("status");
  const modelStatus = $("modelStatus");
  const themeSelect = $("themeSelect");
  const lidarToggle = $("lidarToggle");
  const confidenceRange = $("confidenceRange");
  const confidenceValue = $("confidenceValue");
  const peopleCount = $("peopleCount");

  let stream = null;
  let model = null;
  let running = false;
  let busy = false;
  let animationId = null;
  let threshold = Number(confidenceRange.value) / 100;

  function setStatus(text) {
    status.textContent = text;
  }

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * scale);
    canvas.height = Math.round(rect.height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }

  function setTheme(theme) {
    document.body.dataset.theme = theme;
    try { localStorage.setItem("humansight-theme", theme); } catch (_) {}
  }

  function reportError(error) {
    console.error(error);
    setStatus(`Error: ${error.message || error}`);
  }

  function drawLidarOverlay(width, height) {
    // This is a visual scanner effect only; it does not measure depth or use LiDAR hardware.
    ctx.save();
    ctx.strokeStyle = "rgba(83, 242, 222, .14)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= width; x += 44) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
    }
    for (let y = 0; y <= height; y += 44) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
    }
    ctx.fillStyle = "rgba(125, 255, 239, .11)";
    for (let y = 4; y < height; y += 6) ctx.fillRect(0, y, width, 1);
    const position = (Date.now() % 2600) / 2600 * height;
    const glow = ctx.createLinearGradient(0, position - 48, 0, position + 12);
    glow.addColorStop(0, "rgba(45, 237, 218, 0)");
    glow.addColorStop(1, "rgba(45, 237, 218, .24)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, position - 48, width, 60);
    ctx.fillStyle = "rgba(111, 255, 234, .8)";
    ctx.fillRect(0, position, width, 1);
    ctx.restore();
  }

  async function startCamera() {
    if (running) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus("Camera unavailable. Use HTTPS or localhost in a supported browser.");
      return;
    }

    startButton.disabled = true;
    setStatus("Requesting camera permission…");
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: "user" }
      });
      video.srcObject = stream;
      await video.play();
      running = true;
      stopButton.disabled = false;
      placeholder.hidden = true;
      resizeCanvas();
      setStatus(model ? "Camera on. Scanning for people…" : "Camera on. Detection model is loading…");
      animationId = requestAnimationFrame(detectFrame);
    } catch (error) {
      if (stream) stream.getTracks().forEach(track => track.stop());
      stream = null;
      startButton.disabled = false;
      reportError(error);
    }
  }

  function stopCamera() {
    running = false;
    busy = false;
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    if (stream) stream.getTracks().forEach(track => track.stop());
    stream = null;
    video.pause();
    video.srcObject = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    placeholder.hidden = false;
    startButton.disabled = false;
    stopButton.disabled = true;
    peopleCount.textContent = "0";
    setStatus("Camera is off.");
  }

  async function detectFrame() {
    if (!running) return;
    animationId = requestAnimationFrame(detectFrame);
    if (!model || busy || video.readyState < 2 || !video.videoWidth) return;
    busy = true;
    try {
      const predictions = await model.detect(video);
      if (!running) return;
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;
      ctx.clearRect(0, 0, width, height);
      if (lidarToggle.checked) drawLidarOverlay(width, height);

      const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
      const drawnWidth = video.videoWidth * scale;
      const drawnHeight = video.videoHeight * scale;
      const cropX = (drawnWidth - width) / 2;
      const cropY = (drawnHeight - height) / 2;
      let people = 0;

      for (const item of predictions) {
        if (item.class !== "person" || item.score < threshold) continue;
        people++;
        const [x, y, boxWidth, boxHeight] = item.bbox;
        const left = width - ((x * scale) - cropX) - (boxWidth * scale);
        const top = (y * scale) - cropY;
        const w = boxWidth * scale;
        const h = boxHeight * scale;
        const accent = lidarToggle.checked ? "#60f5dc" : "#a6f27d";
        ctx.save();
        ctx.lineWidth = lidarToggle.checked ? 2 : 3;
        ctx.strokeStyle = accent;
        ctx.shadowColor = accent;
        ctx.shadowBlur = lidarToggle.checked ? 13 : 7;
        ctx.strokeRect(left, top, w, h);
        ctx.shadowBlur = 0;
        const label = `PERSON · ${Math.round(item.score * 100)}%`;
        ctx.font = "700 12px system-ui, sans-serif";
        const labelWidth = ctx.measureText(label).width + 18;
        const labelTop = Math.max(0, top - 27);
        ctx.fillStyle = lidarToggle.checked ? "rgba(7, 42, 48, .94)" : "rgba(24, 72, 39, .94)";
        ctx.fillRect(left, labelTop, labelWidth, 24);
        ctx.fillStyle = accent;
        ctx.fillText(label, left + 9, labelTop + 16);
        ctx.restore();
      }

      peopleCount.textContent = String(people);
      setStatus(people
        ? `${people} ${people === 1 ? "person" : "people"} detected${lidarToggle.checked ? " · scanner view active" : ""}`
        : `Camera on. No people detected${lidarToggle.checked ? " · scanner view active" : ""}.`);
    } catch (error) {
      reportError(error);
    } finally {
      busy = false;
    }
  }

  startButton.addEventListener("click", startCamera);
  stopButton.addEventListener("click", stopCamera);
  lidarToggle.addEventListener("change", () => {
    stage.classList.toggle("lidar-mode", lidarToggle.checked);
  });
  confidenceRange.addEventListener("input", () => {
    threshold = Number(confidenceRange.value) / 100;
    confidenceValue.value = `${confidenceRange.value}%`;
    confidenceValue.textContent = `${confidenceRange.value}%`;
  });
  fullscreenButton.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (stage.requestFullscreen) await stage.requestFullscreen();
    } catch (error) { reportError(error); }
  });
  themeSelect.addEventListener("change", () => setTheme(themeSelect.value));
  window.addEventListener("resize", resizeCanvas);
  window.addEventListener("error", event => setStatus(`Page error: ${event.message}`));

  try {
    const savedTheme = localStorage.getItem("humansight-theme");
    if (savedTheme && [...themeSelect.options].some(option => option.value === savedTheme)) {
      themeSelect.value = savedTheme;
    }
  } catch (_) {}
  setTheme(themeSelect.value);
  resizeCanvas();

  async function loadModel() {
    try {
      if (!window.tf || !window.cocoSsd) throw new Error("AI libraries did not load. Check your internet connection.");
      await window.tf.ready();
      model = await window.cocoSsd.load();
      modelStatus.textContent = "Detection model ready";
      setStatus("Ready. Start your camera to scan.");
    } catch (error) {
      modelStatus.textContent = "Detection model unavailable";
      setStatus(`Person detection unavailable: ${error.message || error}`);
      console.error(error);
    }
  }
  loadModel();
})();
