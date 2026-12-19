/**
 * Audio Engine v3:
 * 1. Real Human English Pronunciation via Online Dictionary API (Youdao dictvoice + DictionaryAPI fallback)
 *    - In Electron desktop mode: fetched in main process & cached on disk as MP3 (instant offline replay!)
 *    - In browser mode: streamed directly from Youdao dictvoice API
 *    - ZERO robotic SpeechSynthesis fallback by default
 * 2. Realistic Mechanical Keyboard Switch Synthesis (Web Audio API)
 *    - tactile (茶轴) | creamy (红轴) | clicky (青轴) | silent (静音)
 */
(function (global) {
  'use strict';

  let audioCtx = null;
  let noiseBuffer = null;
  let currentVoiceAudio = null;
  let speakSeq = 0;
  let demoTimers = [];
  const memoryAudioCache = new Map();
  const MAX_MEM_CACHE = 80;

  function ensureContext() {
    if (!audioCtx) {
      const Ctx = global.AudioContext || global.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    if (audioCtx && !noiseBuffer) {
      const length = Math.floor(audioCtx.sampleRate * 0.25);
      noiseBuffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    return audioCtx;
  }

  function jitter(base, ratio) {
    return base * (1 + (Math.random() * 2 - 1) * ratio);
  }

  function playNoiseBurst(ctx, t, duration, filterType, freq, q, peakGain, endFreq) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const offset = Math.random() * 0.14;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, t);
    if (endFreq) filter.frequency.exponentialRampToValueAtTime(endFreq, t + duration);
    filter.Q.setValueAtTime(q, t);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(peakGain, t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(t, offset, duration + 0.01);
  }

  function playThockBody(ctx, t, duration, startFreq, endFreq, peakGain) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startFreq, t);
    osc.frequency.exponentialRampToValueAtTime(endFreq, t + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(peakGain, t + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + duration + 0.01);
  }

  function playKey(profile, kind) {
    if (profile === 'off') return;
    const ctx = ensureContext();
    if (!ctx || !noiseBuffer) return;

    const t = ctx.currentTime;
    const p = profile || 'tactile';
    const isSpace = kind === 'space';
    const isBack = kind === 'backspace';
    const pitchScale = isSpace ? 0.72 : isBack ? 0.86 : 1.0;

    if (p === 'creamy') {
      playThockBody(ctx, t, jitter(0.055, 0.1), jitter(240 * pitchScale, 0.08), jitter(92 * pitchScale, 0.08), isSpace ? 0.22 : 0.16);
      playNoiseBurst(ctx, t, 0.036, 'bandpass', jitter(950 * pitchScale, 0.12), 1.6, isSpace ? 0.14 : 0.10, 420 * pitchScale);
      playNoiseBurst(ctx, t + jitter(0.032, 0.12), 0.016, 'bandpass', jitter(1800 * pitchScale, 0.1), 2.2, 0.025);
    } else if (p === 'clicky') {
      playNoiseBurst(ctx, t, 0.018, 'highpass', jitter(3400 * pitchScale, 0.08), 1.2, 0.11);
      playNoiseBurst(ctx, t + 0.004, 0.022, 'bandpass', jitter(2400 * pitchScale, 0.09), 3.0, 0.14, 1500 * pitchScale);
      playThockBody(ctx, t + 0.006, 0.038, jitter(310 * pitchScale, 0.06), jitter(135 * pitchScale, 0.06), 0.10);
    } else if (p === 'silent') {
      playThockBody(ctx, t, 0.028, jitter(180 * pitchScale, 0.08), jitter(80 * pitchScale, 0.08), 0.06);
      playNoiseBurst(ctx, t, 0.018, 'lowpass', jitter(1100 * pitchScale, 0.1), 0.9, 0.038);
    } else {
      playThockBody(ctx, t, jitter(0.044, 0.08), jitter(270 * pitchScale, 0.07), jitter(108 * pitchScale, 0.07), isSpace ? 0.17 : 0.12);
      playNoiseBurst(ctx, t, 0.015, 'highpass', jitter(2600 * pitchScale, 0.1), 1.0, isSpace ? 0.06 : 0.055);
      playNoiseBurst(ctx, t, 0.03, 'bandpass', jitter(1350 * pitchScale, 0.11), 2.1, isSpace ? 0.12 : 0.085, 680 * pitchScale);
      playNoiseBurst(ctx, t + jitter(0.026, 0.12), 0.014, 'bandpass', jitter(2100 * pitchScale, 0.1), 2.4, 0.022);
    }
  }

  function playError() {
    const ctx = ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;
    [0, 0.07].forEach((offset, i) => {
      const freq = i === 0 ? 185 : 142;
      playThockBody(ctx, t + offset, 0.075, freq, freq * 0.72, 0.11);
      if (noiseBuffer) playNoiseBurst(ctx, t + offset, 0.035, 'lowpass', 620, 1.0, 0.045);
    });
  }

  function playSuccess(streak) {
    const ctx = ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;
    const roots = [392.0, 440.0, 493.88, 523.25, 587.33, 659.25];
    const base = roots[Math.min(Math.max(0, (streak || 1) - 1), roots.length - 1)];
    [base, base * 1.25, base * 1.5].forEach((freq, idx) => {
      const start = t + idx * 0.045;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(idx === 2 ? 0.05 : 0.04, start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.34);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.36);
    });
  }

  function playDemoSequence(profile) {
    demoTimers.forEach((id) => clearTimeout(id));
    demoTimers = [];
    if (!profile || profile === 'off') return;
    ['key', 'key', 'key', 'space', 'key', 'key'].forEach((k, i) => {
      const id = setTimeout(() => playKey(profile, k), i * 95);
      demoTimers.push(id);
    });
  }

  // ---- Real Human Pronunciation API ----
  function cleanWord(text) {
    return String(text || '').replace(/\.\.\./g, ' ').replace(/\s+/g, ' ').trim();
  }

  function rememberDataUrl(key, dataUrl) {
    if (memoryAudioCache.has(key)) {
      memoryAudioCache.delete(key);
    } else if (memoryAudioCache.size >= MAX_MEM_CACHE) {
      const oldest = memoryAudioCache.keys().next().value;
      memoryAudioCache.delete(oldest);
    }
    memoryAudioCache.set(key, dataUrl);
  }

  async function resolveAudioUrl(text, accent) {
    const norm = accent === 'uk' ? 'uk' : 'us';
    const key = `${norm}:${text.toLowerCase()}`;

    if (memoryAudioCache.has(key)) {
      const cached = memoryAudioCache.get(key);
      memoryAudioCache.delete(key);
      memoryAudioCache.set(key, cached);
      return cached;
    }

    if (global.DesktopAPI && typeof global.DesktopAPI.getAudio === 'function') {
      const res = await global.DesktopAPI.getAudio(text, norm);
      if (res && res.ok && res.dataUrl) {
        rememberDataUrl(key, res.dataUrl);
        return res.dataUrl;
      }
      throw new Error((res && res.error) || 'Audio fetch failed');
    }

    // Browser fallback: direct Youdao dictvoice streaming
    const type = norm === 'uk' ? '1' : '2';
    return `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${type}`;
  }

  function stopCurrentVoice() {
    if (currentVoiceAudio) {
      try {
        currentVoiceAudio.pause();
        currentVoiceAudio.currentTime = 0;
      } catch (e) {}
      currentVoiceAudio = null;
    }
  }

  async function speak(text, accent, rate) {
    const mySeq = ++speakSeq;
    stopCurrentVoice();
    const cleaned = cleanWord(text);
    if (!cleaned) return false;
    try {
      const src = await resolveAudioUrl(cleaned, accent);
      if (mySeq !== speakSeq) return false;
      const audio = new Audio(src);
      if (rate && Number.isFinite(rate)) {
        audio.playbackRate = rate;
      }
      stopCurrentVoice();
      currentVoiceAudio = audio;
      await audio.play();
      if (mySeq !== speakSeq) {
        try {
          audio.pause();
          audio.currentTime = 0;
        } catch (e) {}
        if (currentVoiceAudio === audio) {
          currentVoiceAudio = null;
        }
        return false;
      }
      return true;
    } catch (e) {
      if (mySeq === speakSeq) {
        stopCurrentVoice();
      }
      return false;
    }
  }

  let browserPrefetchCancelled = false;
  let activePrefetchUnsub = null;
  let prefetchInFlight = false;

  function speakSlow(text, accent) {
    return speak(text, accent, 0.72);
  }

  function prefetch(text, accent) {
    const cleaned = cleanWord(text);
    if (!cleaned) return;
    resolveAudioUrl(cleaned, accent).catch(() => {});
  }

  async function prefetchBatch(words, accent, onProgress) {
    const norm = accent === 'uk' ? 'uk' : 'us';
    const seen = new Set();
    const list = [];
    for (const raw of Array.isArray(words) ? words : []) {
      const cleaned = cleanWord(raw);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(cleaned);
    }

    const total = list.length;
    if (total === 0) {
      return { ok: true, total: 0, cached: 0, fetched: 0, failed: 0, cancelled: false, errors: [] };
    }

    if (typeof activePrefetchUnsub === 'function') {
      try { activePrefetchUnsub(); } catch (e) {}
      activePrefetchUnsub = null;
    }

    if (global.DesktopAPI && typeof global.DesktopAPI.prefetchAudioBatch === 'function') {
      if (typeof onProgress === 'function' && typeof global.DesktopAPI.onAudioPrefetchProgress === 'function') {
        activePrefetchUnsub = global.DesktopAPI.onAudioPrefetchProgress((evt) => {
          try { onProgress(evt); } catch (e) {}
        });
      }
      prefetchInFlight = true;
      try {
        const res = await global.DesktopAPI.prefetchAudioBatch({
          words: list,
          accent: norm,
          concurrency: 3
        });
        return res || { ok: false, total, cached: 0, fetched: 0, failed: total, cancelled: false, errors: [] };
      } catch (e) {
        return {
          ok: false,
          total,
          cached: 0,
          fetched: 0,
          failed: total,
          cancelled: false,
          errors: [String((e && e.message) || e)]
        };
      } finally {
        prefetchInFlight = false;
        if (typeof activePrefetchUnsub === 'function') {
          try { activePrefetchUnsub(); } catch (e) {}
          activePrefetchUnsub = null;
        }
      }
    }

    // Browser fallback: simple sequential warm-up
    browserPrefetchCancelled = false;
    prefetchInFlight = true;
    let done = 0;
    let cached = 0;
    let fetched = 0;
    let failed = 0;
    const errors = [];

    try {
      for (const word of list) {
        if (browserPrefetchCancelled) break;
        const memKey = `${norm}:${word.toLowerCase()}`;
        if (memoryAudioCache.has(memKey)) {
          cached++;
        } else {
          try {
            const url = await resolveAudioUrl(word, norm);
            if (typeof global.fetch === 'function') {
              await global.fetch(url, { mode: 'no-cors' });
            }
            fetched++;
          } catch (e) {
            failed++;
            errors.push({ word, error: String((e && e.message) || e) });
          }
        }
        done++;
        if (typeof onProgress === 'function') {
          try {
            onProgress({ done, total, cached, fetched, failed, currentWord: word });
          } catch (e) {}
        }
      }
      return {
        ok: !browserPrefetchCancelled && failed === 0,
        total,
        cached,
        fetched,
        failed,
        cancelled: browserPrefetchCancelled,
        errors
      };
    } finally {
      prefetchInFlight = false;
    }
  }

  function cancelPrefetch() {
    browserPrefetchCancelled = true;
    if (global.DesktopAPI && typeof global.DesktopAPI.cancelAudioPrefetch === 'function') {
      try {
        return global.DesktopAPI.cancelAudioPrefetch();
      } catch (e) {}
    }
    return { ok: true, cancelled: prefetchInFlight };
  }

  global.SoundEngine = {
    playKey,
    playKeyClick: function (correct, profile) {
      if (correct === false) playError();
      else playKey(profile || 'tactile', 'key');
    },
    playSuccess,
    playError,
    playDemoSequence,
    speak,
    speakSlow,
    prefetch,
    prefetchBatch,
    cancelPrefetch,
    clearMemoryCache: function () {
      memoryAudioCache.clear();
    }
  };
})(window);
