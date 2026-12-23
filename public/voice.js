(function () {
  const SAMPLE_RATE = 16000;
  const CHUNK_SAMPLES = 1024;

  class VoiceChannel {
    constructor({ send, sendBinary, onChange }) {
      this.send = send;
      this.sendBinary = sendBinary;
      this.onChange = onChange || (() => {});
      this.joined = false;
      this.micAvailable = false;
      this.micStream = null;
      this.micVolume = 1;
      this.outputVolume = 1;
      this.audioCtx = null;
      this.micSource = null;
      this.micGain = null;
      this.processor = null;
      this.placeholderGain = null;
      this.playbackGain = null;
      this.nextPlayTime = 0;
      this.members = [];
    }

    getState() {
      return {
        joined: this.joined,
        micAvailable: this.micAvailable,
        members: this.members,
      };
    }

    emit() {
      this.onChange(this.getState());
    }

    async join() {
      if (this.joined) return;
      this.joined = true;
      this.nextPlayTime = 0;

      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        try {
          this.audioCtx = new Ctx({ sampleRate: SAMPLE_RATE });
        } catch {
          this.audioCtx = new Ctx();
        }
        await this.audioCtx.resume().catch(() => {});
        this.playbackGain = this.audioCtx.createGain();
        this.playbackGain.gain.value = this.outputVolume;
        this.playbackGain.connect(this.audioCtx.destination);
      } catch {
        this.joined = false;
        this.audioCtx = null;
        this.emit();
        return;
      }

      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.isSecureContext) {
        try {
          this.micStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
          if (!this.joined) {
            this.stopAudio();
            return;
          }
          this.micAvailable = true;
          const ctx = this.audioCtx;
          this.micSource = ctx.createMediaStreamSource(this.micStream);
          this.micGain = ctx.createGain();
          this.micGain.gain.value = this.micVolume;
          this.processor = ctx.createScriptProcessor(CHUNK_SAMPLES, 1, 1);
          this.processor.onaudioprocess = (e) => {
            if (!this.joined || !this.micStream) return;
            const input = e.inputBuffer.getChannelData(0);
            const pcm = new Int16Array(input.length);
            for (let i = 0; i < input.length; i++) {
              const s = Math.max(-1, Math.min(1, input[i]));
              pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
            }
            this.sendBinary(pcm.buffer);
          };
          this.placeholderGain = ctx.createGain();
          this.placeholderGain.gain.value = 0;
          this.micSource.connect(this.micGain);
          this.micGain.connect(this.processor);
          this.processor.connect(this.placeholderGain);
          this.placeholderGain.connect(ctx.destination);
        } catch {
          this.micAvailable = false;
        }
      }

      this.emit();
      this.send({ type: 'voice-join' });
    }

    stopAudio() {
      if (this.processor) {
        try {
          this.processor.onaudioprocess = null;
          this.processor.disconnect();
        } catch {}
      }
      this.processor = null;
      if (this.micGain) {
        try {
          this.micGain.disconnect();
        } catch {}
      }
      this.micGain = null;
      if (this.micSource) {
        try {
          this.micSource.disconnect();
        } catch {}
      }
      this.micSource = null;
      if (this.placeholderGain) {
        try {
          this.placeholderGain.disconnect();
        } catch {}
      }
      this.placeholderGain = null;
      if (this.playbackGain) {
        try {
          this.playbackGain.disconnect();
        } catch {}
      }
      this.playbackGain = null;
      if (this.micStream) {
        for (const t of this.micStream.getTracks()) t.stop();
        this.micStream = null;
      }
      if (this.audioCtx) {
        try {
          this.audioCtx.close();
        } catch {}
        this.audioCtx = null;
      }
      this.micAvailable = false;
      this.nextPlayTime = 0;
    }

    leave(sendLeave = true) {
      if (!this.joined && !this.audioCtx) return;
      const wasJoined = this.joined;
      this.joined = false;
      if (wasJoined && sendLeave) this.send({ type: 'voice-leave' });
      this.stopAudio();
      this.members = [];
      this.emit();
    }

    setMicVolume(value) {
      this.micVolume = Math.max(0, Math.min(1, Number(value) || 0));
      if (this.micGain) this.micGain.gain.value = this.micVolume;
    }

    setOutputVolume(value) {
      this.outputVolume = Math.max(0, Math.min(1, Number(value) || 0));
      if (this.playbackGain) this.playbackGain.gain.value = this.outputVolume;
    }

    handleMessage(msg) {
      if (msg.type === 'voice-members') {
        this.members = msg.members || [];
        this.emit();
      }
    }

    handleBinary(data) {
      if (!this.joined || !this.audioCtx || !this.playbackGain) return;
      const buffer = data instanceof ArrayBuffer ? data : data && data.buffer;
      if (!buffer || buffer.byteLength < 2) return;
      const samples = Math.floor(buffer.byteLength / 2);
      const input = new Int16Array(buffer, 0, samples);
      const audioBuffer = this.audioCtx.createBuffer(1, samples, SAMPLE_RATE);
      const out = audioBuffer.getChannelData(0);
      for (let i = 0; i < samples; i++) out[i] = input[i] / 32768;

      const now = this.audioCtx.currentTime;
      if (this.nextPlayTime < now + 0.02) this.nextPlayTime = now + 0.12;
      const src = this.audioCtx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(this.playbackGain);
      src.start(this.nextPlayTime);
      this.nextPlayTime += audioBuffer.duration;
      if (this.nextPlayTime > now + 0.8) this.nextPlayTime = now + 0.12;
    }
  }

  window.VoiceChannel = VoiceChannel;
})();
