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

let room = new URLSearchParams(location.search).get('room') || '';

const els = {
  video: $('#remoteVideo'),
  overlay: $('#overlay'),
  spinner: $('#spinner'),
  overlayMsg: $('#overlayMsg'),
  overlaySub: $('#overlaySub'),
  btnPlay: $('#btnPlay'),
  liveDot: $('#liveDot'),
  liveText: $('#liveText'),
  roomInput: $('#roomInput'),
  btnFullscreen: $('#btnFullscreen'),
  btnTheme: $('#btnTheme'),
  bufferInfo: $('#bufferInfo'),
  btnVoiceJoin: $('#btnVoiceJoin'),
  voiceMembers: $('#voiceMembers'),
  watchVolume: $('#watchVolume'),
  micVolume: $('#micVolume'),
};

let ws = null;
let pc = null;
let retryTimer = null;
let bufferMs = 0;

function updateBufferInfo() {
  const el = els.bufferInfo;
  if (bufferMs > 0) {
    const sec = bufferMs >= 1000 ? bufferMs / 1000 + ' 秒' : bufferMs + ' 毫秒';
    el.textContent = '延迟缓存 ' + sec;
    el.classList.remove('hidden');
  } else {
    el.classList.add('hidden');
  }
}

function applyBufferToPc() {
  if (!pc) return;
  for (const receiver of pc.getReceivers()) {
    try {
      if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = bufferMs;
    } catch {}
  }
}

function showOverlay(msg, { sub = '', spinner = false, showPlay = false } = {}) {
  els.overlay.classList.remove('hidden');
  els.overlayMsg.textContent = msg;
  els.overlaySub.textContent = sub;
  els.spinner.classList.toggle('hidden', !spinner);
  els.btnPlay.classList.toggle('hidden', !showPlay);
}

function hideOverlay() {
  els.overlay.classList.add('hidden');
}

function setLive(online) {
  els.liveDot.classList.toggle('on', online);
  els.liveText.textContent = online ? '直播中' : '等待中';
}

function closePeer() {
  if (!pc) return;
  try {
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    pc.close();
  } catch {}
  pc = null;
}

function sendSignal(data) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: 'signal', to: 'host', data }));
  }
}

async function tryPlay() {
  try {
    await els.video.play();
    hideOverlay();
  } catch {
    showOverlay('直播画面已就绪', { sub: '浏览器限制了自动播放，请点击下方按钮开始', showPlay: true });
  }
}

async function handleOffer(sdp) {
  closePeer();
  pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  pc.onicecandidate = (e) => {
    if (e.candidate) sendSignal({ type: 'candidate', candidate: e.candidate });
  };

  pc.ontrack = (e) => {
    const stream = e.streams[0] || new MediaStream([e.track]);
    if (els.video.srcObject !== stream) els.video.srcObject = stream;
    applyBufferToPc();
    setLive(true);
    tryPlay();
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') {
      setLive(true);
    } else if (pc.connectionState === 'failed') {
      setLive(false);
      showOverlay('画面连接中断', { sub: '等待主播重新推流…', spinner: true });
      closePeer();
    } else if (pc.connectionState === 'disconnected') {
      els.liveText.textContent = '重连中…';
    }
  };

  await pc.setRemoteDescription(sdp);
  applyBufferToPc();
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  sendSignal({ type: 'answer', sdp: pc.localDescription });
}

function enterRoom() {
  const next = els.roomInput.value.trim().toUpperCase();
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(next)) {
    els.roomInput.classList.add('invalid');
    els.roomInput.focus();
    return;
  }
  els.roomInput.classList.remove('invalid');
  if (next === room && ws && ws.readyState === 1) return;

  clearTimeout(retryTimer);
  voice.leave();
  closePeer();
  if (ws) {
    const old = ws;
    ws = null;
    old.onclose = null;
    old.onmessage = null;
    old.onerror = null;
    try {
      old.close();
    } catch {}
  }
  room = next;
  els.roomInput.value = next;
  try {
    const url = new URL(location.href);
    url.searchParams.set('room', room);
    history.replaceState(null, '', url);
  } catch {}
  els.video.srcObject = null;
  setLive(false);
  showOverlay('正在连接直播间…', { spinner: true });
  connect();
}

function connect() {
  if (!room) {
    showOverlay('请输入直播间号', { sub: '在顶部输入直播间号后按回车进入' });
    return;
  }

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';

  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'join', role: 'viewer', room }));
    renderVoiceUI(voice.getState());
  };

  ws.onmessage = async (event) => {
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
      renderVoiceUI(voice.getState());
      if (msg.hostOnline) {
        showOverlay('已进入直播间', { sub: '等待主播推送画面…', spinner: true });
      } else {
        setLive(false);
        showOverlay('主播还未开播', { sub: '已进入直播间，等待主播开播…', spinner: true });
      }
    } else if (msg.type === 'signal' && msg.data) {
      try {
        if (msg.data.type === 'offer') {
          await handleOffer(msg.data.sdp);
        } else if (msg.data.type === 'candidate' && pc) {
          await pc.addIceCandidate(msg.data.candidate).catch(() => {});
        } else if (msg.data.type === 'control') {
          bufferMs = Number(msg.data.bufferMs) || 0;
          applyBufferToPc();
          updateBufferInfo();
        }
      } catch (err) {
        console.warn('处理主播信令失败:', err);
      }
    } else if (msg.type === 'host-left') {
      setLive(false);
      closePeer();
      els.video.srcObject = null;
      showOverlay('主播已离开直播间', { sub: '等待主播重新开播…', spinner: true });
    } else if (msg.type === 'error') {
      showOverlay(msg.message || '进入直播间失败');
    } else if (msg.type && msg.type.startsWith('voice-')) {
      voice.handleMessage(msg);
    }
  };

  ws.onclose = () => {
    ws = null;
    voice.leave(false);
    renderVoiceUI(voice.getState());
    if (!pc) {
      showOverlay('与服务器断开连接', { sub: '正在尝试重连…', spinner: true });
    }
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, 2000);
  };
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

const voice = new VoiceChannel({
  send: (msg) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  },
  sendBinary: (buf) => {
    if (ws && ws.readyState === 1) ws.send(buf);
  },
  onChange: renderVoiceUI,
});

function loadStoredVolume(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return 1;
    const v = Number(raw);
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
  } catch {
    return 1;
  }
}

let watchVolume = loadStoredVolume('ls-volume');
let micVolume = loadStoredVolume('ls-micvolume');
els.watchVolume.value = String(Math.round(watchVolume * 100));
els.micVolume.value = String(Math.round(micVolume * 100));
els.watchVolume.style.setProperty('--pct', Math.round(watchVolume * 100) + '%');
els.micVolume.style.setProperty('--pct', Math.round(micVolume * 100) + '%');
els.video.volume = watchVolume;
voice.setOutputVolume(watchVolume);
voice.setMicVolume(micVolume);

els.watchVolume.oninput = () => {
  watchVolume = Math.max(0, Math.min(1, Number(els.watchVolume.value) / 100 || 0));
  els.watchVolume.style.setProperty('--pct', Math.round(watchVolume * 100) + '%');
  els.video.volume = watchVolume;
  voice.setOutputVolume(watchVolume);
  try {
    localStorage.setItem('ls-volume', String(watchVolume));
  } catch {}
};

els.micVolume.oninput = () => {
  micVolume = Math.max(0, Math.min(1, Number(els.micVolume.value) / 100 || 0));
  els.micVolume.style.setProperty('--pct', Math.round(micVolume * 100) + '%');
  voice.setMicVolume(micVolume);
  try {
    localStorage.setItem('ls-micvolume', String(micVolume));
  } catch {}
};

function renderVoiceUI(v) {
  const joined = v.joined;
  els.btnVoiceJoin.textContent = joined ? '退出' : '加入';
  els.btnVoiceJoin.classList.toggle('active', joined);
  els.btnVoiceJoin.disabled = !joined && (!ws || ws.readyState !== 1);
  els.micVolume.disabled = !(joined && v.micAvailable);
  els.voiceMembers.innerHTML = '';
  if (!joined) {
    els.voiceMembers.textContent = '未加入';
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
  } else if (ws && ws.readyState === 1) {
    voice.join();
  }
};

updateThemeButton();
renderVoiceUI(voice.getState());

els.btnPlay.onclick = () => tryPlay();

els.btnFullscreen.onclick = () => {
  const wrap = document.querySelector('.player-wrap');
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else if (wrap.requestFullscreen) {
    wrap.requestFullscreen().catch(() => {});
  }
};

els.roomInput.value = room;
els.roomInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') enterRoom();
});
els.roomInput.addEventListener('change', enterRoom);
els.roomInput.addEventListener('input', () => els.roomInput.classList.remove('invalid'));
connect();
