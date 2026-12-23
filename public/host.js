const $ = (sel) => document.querySelector(sel);

const ICE_SERVERS = [
  {
    urls: [
      'stun:stun.cloudflare.com:3478',
      'stun:stun.miwifi.com:3478',
      'stun:stun.l.google.com:19302',
    ],
  },
];

const state = {
  screenStream: null,
  cameraStream: null,
  micStream: null,
  stream: null,
  composite: null,
  audioCtx: null,
  audioDest: null,
  audioNodes: [],
  micGain: null,
  sysGain: null,
  micVolume: 1,
  sysVolume: 1,
  live: false,
  room: null,
  ws: null,
  pcs: new Map(),
  watchUrl: '',
  outputResolution: 'source',
  bitrateMbps: 0,
  bufferMs: 0,
  info: { port: Number(location.port) || 80, lan: [] },
};

const els = {
  preview: $('#preview'),
  stageEmpty: $('#stageEmpty'),
  stageBadge: $('#stageBadge'),
  statusPill: $('#statusPill'),
  statusText: $('#statusText'),
  btnScreen: $('#btnScreen'),
  btnCamera: $('#btnCamera'),
  btnLive: $('#btnLive'),
  btnStop: $('#btnStop'),
  btnEndPreview: $('#btnEndPreview'),
  micVol: $('#micVol'),
  sysVol: $('#sysVol'),
  micVolVal: $('#micVolVal'),
  sysVolVal: $('#sysVolVal'),
  liveCard: $('#liveCard'),
  roomCode: $('#roomCode'),
  viewerCount: $('#viewerCount'),
  watchUrl: $('#watchUrl'),
  btnCopy: $('#btnCopy'),
  btnOpenViewer: $('#btnOpenViewer'),
  btnTheme: $('#btnTheme'),
  selResolution: $('#selResolution'),
  selBuffer: $('#selBuffer'),
  selBitrate: $('#selBitrate'),
  btnVoiceJoin: $('#btnVoiceJoin'),
  voiceMembers: $('#voiceMembers'),
  envBanner: $('#envBanner'),
  sourceModal: $('#sourceModal'),
  sourceGrid: $('#sourceGrid'),
  btnCancelSource: $('#btnCancelSource'),
};

function setStatus(mode, text) {
  els.statusPill.className = 'status-pill' + (mode ? ' ' + mode : '');
  els.statusText.textContent = text;
}

function randomRoom() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const buf = new Uint32Array(6);
  crypto.getRandomValues(buf);
  for (let i = 0; i < 6; i++) out += chars[buf[i] % chars.length];
  return out;
}

async function pickSource() {
  els.sourceGrid.innerHTML = '';
  const sources = await window.desktopAPI.listSources();
  return new Promise((resolve) => {
    if (!sources.length) {
      resolve(null);
      return;
    }
    for (const src of sources) {
      const btn = document.createElement('button');
      btn.className = 'source-item';
      const icon = src.appIcon ? `<img src="${src.appIcon}" alt="" />` : '';
      btn.innerHTML = `<img src="${src.thumbnail}" alt="" /><div class="name">${icon}<span></span></div>`;
      btn.querySelector('span').textContent = src.name;
      btn.onclick = () => {
        closeSourceModal();
        window.desktopAPI.selectSource(src.id);
        resolve(src.id);
      };
      els.sourceGrid.appendChild(btn);
    }
    els.sourceModal.classList.remove('hidden');
    els.btnCancelSource.onclick = () => {
      closeSourceModal();
      resolve(null);
    };
  });
}

function closeSourceModal() {
  els.sourceModal.classList.add('hidden');
}

function stopStream(key) {
  const s = state[key];
  if (!s) return;
  state[key] = null;
  for (const t of s.getTracks()) t.stop();
}

function stopScreen() {
  stopStream('screenStream');
}

function stopCamera() {
  stopStream('cameraStream');
}

function stopMic() {
  stopStream('micStream');
}

async function ensureMic() {
  if (state.micStream) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
  try {
    state.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    console.warn('麦克风不可用:', err);
  }
}

function clearAudioNodes() {
  for (const node of state.audioNodes) {
    try {
      node.disconnect();
    } catch {}
  }
  state.audioNodes = [];
  state.micGain = null;
  state.sysGain = null;
}

function closeAudioGraph() {
  clearAudioNodes();
  if (state.audioCtx) {
    try {
      state.audioCtx.close();
    } catch {}
    state.audioCtx = null;
  }
  state.audioDest = null;
}

function updateAudioMix() {
  if (!state.audioCtx) {
    state.audioCtx = new AudioContext();
    state.audioDest = state.audioCtx.createMediaStreamDestination();
  }
  state.audioCtx.resume().catch(() => {});
  clearAudioNodes();

  const attach = (stream, volume) => {
    if (!stream || !stream.getAudioTracks().length) return null;
    try {
      const node = state.audioCtx.createMediaStreamSource(stream);
      const gain = state.audioCtx.createGain();
      gain.gain.value = volume;
      node.connect(gain);
      gain.connect(state.audioDest);
      state.audioNodes.push(node, gain);
      return gain;
    } catch {
      return null;
    }
  };

  state.sysGain = attach(state.screenStream, state.sysVolume);
  state.micGain = attach(state.micStream, state.micVolume);
  return state.audioDest.stream.getAudioTracks()[0];
}

function releaseComposite(comp) {
  if (!comp) return;
  cancelAnimationFrame(comp.raf);
  try {
    comp.track.stop();
  } catch {}
  if (comp.screenVideo) comp.screenVideo.srcObject = null;
  if (comp.cameraVideo) comp.cameraVideo.srcObject = null;
}

function stopComposite() {
  const comp = state.composite;
  if (!comp) return;
  state.composite = null;
  releaseComposite(comp);
}

function makeVideoElement(stream) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.srcObject = stream;
  video.play().catch(() => {});
  return video;
}

function createCompositeTrack(screenStream, cameraStream) {
  const screenVideo = makeVideoElement(screenStream);
  const cameraVideo = makeVideoElement(cameraStream);
  const screenSettings = screenStream.getVideoTracks()[0].getSettings();
  const sw = screenSettings.width || 1280;
  const sh = screenSettings.height || 720;
  const scale = Math.min(1, 1920 / sw);
  const w = Math.round(sw * scale);
  const h = Math.round(sh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  const roundRect = (x, y, rw, rh, r) => {
    const radius = Math.min(r, rw / 2, rh / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + rw, y, x + rw, y + rh, radius);
    ctx.arcTo(x + rw, y + rh, x, y + rh, radius);
    ctx.arcTo(x, y + rh, x, y, radius);
    ctx.arcTo(x, y, x + rw, y, radius);
    ctx.closePath();
  };

  const drawFrame = () => {
    if (screenVideo.readyState >= 2 && screenVideo.videoWidth) {
      ctx.drawImage(screenVideo, 0, 0, w, h);
    } else {
      ctx.fillStyle = '#05070c';
      ctx.fillRect(0, 0, w, h);
    }

    const cw = cameraVideo.videoWidth;
    const ch = cameraVideo.videoHeight;
    if (!(cameraVideo.readyState >= 2 && cw && ch)) return;

    const pipW = Math.round(w * 0.24);
    const pipH = Math.round((pipW * ch) / cw);
    const margin = Math.round(w * 0.022);
    const radius = Math.round(pipW * 0.045);
    const x = w - pipW - margin;
    const y = h - pipH - margin;

    ctx.save();
    roundRect(x, y, pipW, pipH, radius);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = Math.round(w * 0.012);
    ctx.shadowOffsetY = Math.round(w * 0.003);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRect(x, y, pipW, pipH, radius);
    ctx.clip();
    const camAspect = cw / ch;
    const boxAspect = pipW / pipH;
    let sx = 0;
    let sy = 0;
    let sW = cw;
    let sH = ch;
    if (camAspect > boxAspect) {
      sW = ch * boxAspect;
      sx = (cw - sW) / 2;
    } else {
      sH = cw / boxAspect;
      sy = (ch - sH) / 2;
    }
    ctx.drawImage(cameraVideo, sx, sy, sW, sH, x, y, pipW, pipH);
    ctx.restore();

    ctx.save();
    roundRect(x, y, pipW, pipH, radius);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = Math.max(2, Math.round(pipW * 0.01));
    ctx.stroke();
    ctx.restore();
  };

  const comp = { canvas, raf: 0, track: null, screenVideo, cameraVideo };
  const cstream = canvas.captureStream(30);
  const track = cstream.getVideoTracks()[0];
  comp.track = track;
  state.composite = comp;

  drawFrame();
  const loop = () => {
    if (state.composite !== comp) return;
    drawFrame();
    comp.raf = requestAnimationFrame(loop);
  };
  comp.raf = requestAnimationFrame(loop);

  return track;
}

async function replacePeerTracks(stream) {
  const video = stream.getVideoTracks()[0] || null;
  const audio = stream.getAudioTracks()[0] || null;
  const tasks = [];
  for (const pc of state.pcs.values()) {
    for (const sender of pc.getSenders()) {
      if (!sender.track) continue;
      if (sender.track.kind === 'video' && video) {
        tasks.push(sender.replaceTrack(video).catch(() => {}));
      } else if (sender.track.kind === 'audio') {
        tasks.push(sender.replaceTrack(audio).catch(() => {}));
      }
    }
  }
  await Promise.all(tasks);
}

function updateSourceUI() {
  const hasScreen = !!state.screenStream;
  const hasCam = !!state.cameraStream;
  const hasVideo = hasScreen || hasCam;

  const label = !hasVideo
    ? ''
    : hasScreen && hasCam
      ? '屏幕 + 摄像头'
      : hasScreen
        ? '屏幕共享'
        : '摄像头';

  els.btnScreen.classList.toggle('active', hasScreen);
  els.btnCamera.classList.toggle('active', hasCam);
  els.btnEndPreview.disabled = !hasVideo || state.live;
  els.btnLive.disabled = !hasVideo || state.live;
  els.stageEmpty.classList.toggle('hidden', hasVideo);
  els.stageBadge.classList.toggle('hidden', !hasVideo);
  if (hasVideo) els.stageBadge.textContent = label;

  if (state.live) setStatus('live', '直播中');
  else if (hasVideo) setStatus('preview', '预览中');
  else setStatus('', '未开播');
}

let rebuildToken = 0;

async function rebuildStream() {
  const token = ++rebuildToken;
  const hasVideo = !!(state.screenStream || state.cameraStream);

  if (!hasVideo) {
    stopComposite();
    if (state.live) stopLive();
    releaseAllMedia();
    updateSourceUI();
    return;
  }

  if (state.micVolume > 0) await ensureMic();
  else stopMic();
  if (token !== rebuildToken) return;

  const audioTrack = updateAudioMix();

  const prevComp = state.composite;
  if (prevComp) {
    cancelAnimationFrame(prevComp.raf);
    state.composite = null;
  }

  let videoTrack;
  if (state.screenStream && state.cameraStream) {
    videoTrack = createCompositeTrack(state.screenStream, state.cameraStream);
  } else if (state.screenStream) {
    videoTrack = state.screenStream.getVideoTracks()[0];
  } else {
    videoTrack = state.cameraStream.getVideoTracks()[0];
  }

  const newStream = new MediaStream([videoTrack, audioTrack]);
  state.stream = newStream;
  els.preview.srcObject = newStream;
  els.preview.play().catch(() => {});

  if (state.live) {
    await replacePeerTracks(newStream);
  }
  if (prevComp && prevComp.track !== videoTrack) releaseComposite(prevComp);
  if (token !== rebuildToken) return;

  updateSourceUI();
}

async function toggleScreen() {
  if (state.screenStream) {
    stopScreen();
    await rebuildStream();
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    alert('当前页面无法采集屏幕：请使用 http://localhost:3000 打开，或直接运行桌面客户端（live-studio.exe）。');
    return;
  }

  let displayStream;
  if (window.desktopAPI) {
    const sourceId = await pickSource();
    if (!sourceId) return;
  } else {
    setStatus('preview', '等待选择共享内容…');
  }

  try {
    displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 60 } },
      audio: true,
    });
  } catch (err) {
    updateSourceUI();
    if (err && err.name === 'NotAllowedError') return;
    alert('无法获取屏幕画面：' + (err.message || err.name));
    return;
  }

  const videoTrack = displayStream.getVideoTracks()[0];
  if (!videoTrack || videoTrack.readyState !== 'live') {
    for (const t of displayStream.getTracks()) t.stop();
    updateSourceUI();
    alert('没有获取到可用的屏幕画面，请重新选择来源');
    return;
  }

  state.screenStream = displayStream;
  videoTrack.addEventListener('ended', () => {
    if (state.screenStream === displayStream) {
      stopScreen();
      rebuildStream();
    }
  });
  await rebuildStream();
}

async function toggleCamera() {
  if (state.cameraStream) {
    stopCamera();
    await rebuildStream();
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert('当前页面无法打开摄像头：请使用 http://localhost:3000 打开，或直接运行桌面客户端（live-studio.exe）。');
    return;
  }
  if (!window.desktopAPI) setStatus('preview', '等待摄像头授权…');

  let camStream;
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      audio: false,
    });
  } catch (err) {
    updateSourceUI();
    alert('无法打开摄像头：' + (err.message || err.name));
    return;
  }

  const videoTrack = camStream.getVideoTracks()[0];
  if (!videoTrack || videoTrack.readyState !== 'live') {
    for (const t of camStream.getTracks()) t.stop();
    updateSourceUI();
    alert('没有获取到可用的摄像头画面');
    return;
  }

  state.cameraStream = camStream;
  videoTrack.addEventListener('ended', () => {
    if (state.cameraStream === camStream) {
      stopCamera();
      rebuildStream();
    }
  });
  await rebuildStream();
}

function sendSignal(to, data) {
  if (state.ws && state.ws.readyState === 1) {
    state.ws.send(JSON.stringify({ type: 'signal', to, data }));
  }
}

function closePeer(viewerId) {
  const pc = state.pcs.get(viewerId);
  if (!pc) return;
  state.pcs.delete(viewerId);
  try {
    pc.onicecandidate = null;
    pc.onconnectionstatechange = null;
    pc.close();
  } catch {}
}

function closeAllPeers() {
  for (const id of [...state.pcs.keys()]) closePeer(id);
}

function getOutputTarget() {
  switch (state.outputResolution) {
    case '1080':
      return { width: 1920, maxBitrate: 4000000 };
    case '720':
      return { width: 1280, maxBitrate: 2500000 };
    case '480':
      return { width: 854, maxBitrate: 1200000 };
    default:
      return { width: 0, maxBitrate: 4000000 };
  }
}

async function applySenderVideoParams(pc) {
  const track = state.stream && state.stream.getVideoTracks()[0];
  if (!track) return;
  const settings = track.getSettings ? track.getSettings() : {};
  const srcWidth = settings.width || 1920;
  const target = getOutputTarget();
  const scale = target.width ? Math.max(1, srcWidth / target.width) : 1;
  const maxBitrate = state.bitrateMbps > 0 ? Math.round(state.bitrateMbps * 1000000) : target.maxBitrate;
  for (const sender of pc.getSenders()) {
    if (!sender.track || sender.track.kind !== 'video') continue;
    const params = sender.getParameters();
    if (!params.encodings || !params.encodings.length) continue;
    params.degradationPreference = 'maintain-resolution';
    params.encodings[0].maxBitrate = maxBitrate;
    params.encodings[0].scaleResolutionDownBy = scale;
    await sender.setParameters(params).catch(() => {});
  }
}

function broadcastBufferToViewers() {
  for (const id of state.pcs.keys()) {
    sendSignal(id, { type: 'control', bufferMs: state.bufferMs });
  }
}

async function createOfferFor(viewerId) {
  closePeer(viewerId);
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  state.pcs.set(viewerId, pc);

  for (const track of state.stream.getTracks()) {
    pc.addTrack(track, state.stream);
  }

  pc.onicecandidate = (e) => {
    if (e.candidate) sendSignal(viewerId, { type: 'candidate', candidate: e.candidate });
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      closePeer(viewerId);
    }
  };

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await applySenderVideoParams(pc);
    sendSignal(viewerId, { type: 'offer', sdp: pc.localDescription });
  } catch (err) {
    console.error('创建 offer 失败:', err);
    closePeer(viewerId);
  }
}

async function handleViewerSignal(viewerId, data) {
  const pc = state.pcs.get(viewerId);
  if (!pc || !data) return;
  try {
    if (data.type === 'answer') {
      await pc.setRemoteDescription(data.sdp);
    } else if (data.type === 'candidate') {
      await pc.addIceCandidate(data.candidate);
    }
  } catch (err) {
    console.warn('处理观众信令失败:', err);
  }
}

function buildWatchUrl(room) {
  const port = state.info.port;
  const lan = state.info.lan || [];
  const host = lan.length ? lan[0] : location.hostname;
  return `http://${host}:${port}/watch?room=${room}`;
}

function ensureRoom() {
  if (!state.room) state.room = randomRoom();
  state.watchUrl = buildWatchUrl(state.room);
  els.roomCode.textContent = state.room;
  els.watchUrl.value = state.watchUrl;
}

function enterLiveUI() {
  els.btnLive.classList.add('hidden');
  els.btnStop.classList.remove('hidden');
  ensureRoom();
  els.viewerCount.textContent = '0';
  updateSourceUI();
  renderVoiceUI(voice.getState());
}

function leaveLiveUI() {
  els.btnLive.classList.remove('hidden');
  els.btnStop.classList.add('hidden');
  els.viewerCount.textContent = '0';
  voice.leave(false);
  updateSourceUI();
  renderVoiceUI(voice.getState());
}

function startLive() {
  if (state.live) return;
  const videoTrack = state.stream && state.stream.getVideoTracks()[0];
  if (!state.stream || !videoTrack || videoTrack.readyState !== 'live') {
    alert('当前画面源不可用，请重新选择画面来源');
    stopEverything();
    return;
  }
  ensureRoom();
  const room = state.room;

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  state.ws = ws;

  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'join', role: 'host', room }));
  };

  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      voice.handleBinary(event.data);
      return;
    }
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'joined') {
      state.live = true;
      enterLiveUI();
    } else if (msg.type === 'error') {
      alert(msg.message || '开播失败');
      stopLive();
    } else if (msg.type === 'viewer-joined') {
      createOfferFor(msg.viewerId);
      sendSignal(msg.viewerId, { type: 'control', bufferMs: state.bufferMs });
    } else if (msg.type === 'viewer-left') {
      closePeer(msg.viewerId);
    } else if (msg.type === 'viewer-count') {
      els.viewerCount.textContent = String(msg.count);
    } else if (msg.type === 'signal') {
      handleViewerSignal(msg.from, msg.data);
    } else if (msg.type && msg.type.startsWith('voice-')) {
      voice.handleMessage(msg);
    }
  };

  ws.onclose = () => {
    if (state.ws === ws && state.live) {
      state.live = false;
      closeAllPeers();
      leaveLiveUI();
      setStatus('', '连接已断开');
    }
  };

  ws.onerror = () => {
    if (state.ws === ws && !state.live) {
      alert('无法连接到直播服务');
      cleanupSocket();
    }
  };
}

function cleanupSocket() {
  voice.leave(false);
  closeAllPeers();
  if (state.ws) {
    const ws = state.ws;
    state.ws = null;
    ws.onclose = null;
    ws.onerror = null;
    ws.onmessage = null;
    try {
      ws.close();
    } catch {}
  }
}

function stopLive() {
  state.live = false;
  cleanupSocket();
  leaveLiveUI();
}

function releaseAllMedia() {
  stopScreen();
  stopCamera();
  stopMic();
  stopComposite();
  closeAudioGraph();
  state.stream = null;
  els.preview.srcObject = null;
}

function stopEverything() {
  stopLive();
  releaseAllMedia();
}

const voice = new VoiceChannel({
  send: (msg) => {
    if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(msg));
  },
  sendBinary: (buf) => {
    if (state.ws && state.ws.readyState === 1) state.ws.send(buf);
  },
  onChange: renderVoiceUI,
});

function renderVoiceUI(v) {
  const joined = v.joined;
  els.btnVoiceJoin.textContent = joined ? '退出' : '加入';
  els.btnVoiceJoin.classList.toggle('active', joined);
  els.btnVoiceJoin.disabled = !joined && !state.live;
  els.voiceMembers.innerHTML = '';
  if (!joined) {
    els.voiceMembers.textContent = state.live ? '未加入' : '开播后可加入';
    return;
  }
  if (!v.members.length) {
    els.voiceMembers.textContent = '正在连接…';
    return;
  }
  for (const m of v.members) {
    const chip = document.createElement('span');
    chip.className = 'voice-chip' + (m.role === 'host' ? ' host' : '');
    chip.textContent = m.name;
    els.voiceMembers.appendChild(chip);
  }
}

els.btnVoiceJoin.onclick = () => {
  if (voice.joined) {
    voice.leave();
  } else {
    if (!state.live) return;
    voice.join();
  }
};

els.selResolution.onchange = () => {
  state.outputResolution = els.selResolution.value;
  for (const pc of state.pcs.values()) applySenderVideoParams(pc);
};

els.selBuffer.onchange = () => {
  state.bufferMs = Number(els.selBuffer.value) || 0;
  broadcastBufferToViewers();
};

els.selBitrate.onchange = () => {
  state.bitrateMbps = els.selBitrate.value === 'auto' ? 0 : Number(els.selBitrate.value) || 0;
  for (const pc of state.pcs.values()) applySenderVideoParams(pc);
};

els.btnScreen.onclick = toggleScreen;
els.btnCamera.onclick = toggleCamera;
els.btnLive.onclick = startLive;
els.btnStop.onclick = stopLive;
els.btnEndPreview.onclick = async () => {
  stopScreen();
  stopCamera();
  await rebuildStream();
};

function renderFader(input, valueEl, ratio) {
  const pct = Math.round(ratio * 100);
  input.style.setProperty('--pct', pct + '%');
  valueEl.textContent = pct + '%';
}

els.micVol.oninput = async () => {
  const prev = state.micVolume;
  state.micVolume = Math.max(0, Math.min(1, Number(els.micVol.value) / 100 || 0));
  renderFader(els.micVol, els.micVolVal, state.micVolume);
  if (state.micGain) state.micGain.gain.value = state.micVolume;
  if (state.micVolume > 0 && !state.micStream) {
    if (state.screenStream || state.cameraStream) {
      await ensureMic();
      await rebuildStream();
    }
  } else if (state.micVolume === 0 && prev > 0 && state.micStream) {
    stopMic();
    if (state.screenStream || state.cameraStream) await rebuildStream();
  }
};

els.sysVol.oninput = () => {
  state.sysVolume = Math.max(0, Math.min(1, Number(els.sysVol.value) / 100 || 0));
  renderFader(els.sysVol, els.sysVolVal, state.sysVolume);
  if (state.sysGain) state.sysGain.gain.value = state.sysVolume;
};

renderFader(els.micVol, els.micVolVal, state.micVolume);
renderFader(els.sysVol, els.sysVolVal, state.sysVolume);

els.btnCopy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(els.watchUrl.value);
    els.btnCopy.textContent = '已复制';
    setTimeout(() => (els.btnCopy.textContent = '复制'), 1500);
  } catch {
    els.watchUrl.select();
    document.execCommand('copy');
  }
};

els.btnOpenViewer.onclick = () => {
  if (!state.room) return;
  const url = window.desktopAPI ? `${location.origin}/watch?room=${state.room}` : els.watchUrl.value;
  window.open(url, '_blank');
};

window.addEventListener('beforeunload', () => {
  cleanupSocket();
  releaseAllMedia();
});

function updateEnvBanner() {
  if (window.desktopAPI) return;
  els.envBanner.classList.remove('hidden');
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    els.envBanner.classList.add('warn');
    els.envBanner.textContent = '浏览器仅允许在 localhost 或 HTTPS 下采集画面，请改用 http://localhost:3000 或桌面客户端 live-studio.exe。';
  } else {
    els.envBanner.textContent = '点击「共享屏幕」后请在浏览器弹窗中选择来源；桌面客户端体验更完整（live-studio.exe）。';
  }
}

function updateThemeButton() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  els.btnTheme.title = dark ? '切换到浅色主题' : '切换到深色主题';
  els.btnTheme.setAttribute('aria-label', els.btnTheme.title);
}

els.btnTheme.onclick = () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem('ls-theme', next);
  } catch {}
  updateThemeButton();
};

updateThemeButton();
updateEnvBanner();
updateSourceUI();
renderVoiceUI(voice.getState());
ensureRoom();

fetch('/api/info')
  .then((r) => r.json())
  .then((info) => {
    state.info = info;
    ensureRoom();
  })
  .catch(() => {});
