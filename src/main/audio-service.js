'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { DATA_DIR } = require('./storage-service');

const CACHE_DIR = path.join(DATA_DIR, 'audio_cache');
const inFlight = new Map();
let cacheGeneration = 0;
let prefetchGeneration = 0;
let prefetchCancelled = false;
let tmpSeq = 0;

function ensureCacheDir(accent) {
  const dir = path.join(CACHE_DIR, accent === 'uk' ? 'uk' : 'us');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function cleanWord(word) {
  return String(word || '')
    .replace(/\.\.\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cachePathFor(word, accent) {
  const norm = accent === 'uk' ? 'uk' : 'us';
  const dir = ensureCacheDir(norm);
  const slug = cleanWord(word)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40) || 'word';
  const hash = crypto.createHash('sha1').update(`${norm}:${cleanWord(word).toLowerCase()}`).digest('hex').slice(0, 8);
  return path.join(dir, `${slug}_${hash}.mp3`);
}

function isValidAudioBuffer(buf, contentType) {
  if (!buf || buf.length < 512) return false;
  if (contentType && /^(text\/|application\/json|application\/xml|application\/xhtml)/i.test(String(contentType).trim())) {
    return false;
  }
  let idx = 0;
  while (
    idx < buf.length &&
    (buf[idx] === 0x20 || buf[idx] === 0x09 || buf[idx] === 0x0a || buf[idx] === 0x0d || buf[idx] === 0x0b || buf[idx] === 0x0c)
  ) {
    idx++;
  }
  if (idx < buf.length && (buf[idx] === 0x3c || buf[idx] === 0x7b)) {
    return false;
  }
  const isId3 = buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33;
  const isMpegSync = buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
  const isOgg = buf[0] === 0x4f && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53;
  const isRiff = buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46;
  const isFlac = buf[0] === 0x66 && buf[1] === 0x4c && buf[2] === 0x61 && buf[3] === 0x43;
  return isId3 || isMpegSync || isOgg || isRiff || isFlac;
}

function fetchBuffer(url, redirectsLeft) {
  if (typeof url === 'string' && url.startsWith('//')) {
    url = 'https:' + url;
  }
  const left = typeof redirectsLeft === 'number' ? redirectsLeft : 3;
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('http://') ? http : https;
    const req = mod.get(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: '*/*'
        },
        timeout: 8000
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && left > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          fetchBuffer(nextUrl, left - 1).then(resolve).catch(reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({ buffer: buf, contentType: res.headers['content-type'] || 'audio/mpeg' });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
  });
}

async function fetchFromYoudao(text, accent) {
  const type = accent === 'uk' ? '1' : '2';
  const url = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${type}`;
  const res = await fetchBuffer(url);
  if (!isValidAudioBuffer(res.buffer, res.contentType)) {
    throw new Error('Invalid audio payload');
  }
  return { buffer: res.buffer, source: 'youdao' };
}

async function fetchFromDictionaryApi(text, accent) {
  if (text.includes(' ')) {
    throw new Error('Single word only');
  }
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(text.toLowerCase())}`;
  const meta = await fetchBuffer(url);
  const parsed = JSON.parse(meta.buffer.toString('utf-8'));
  const entry = Array.isArray(parsed) ? parsed[0] : null;
  const phonetics = (entry && Array.isArray(entry.phonetics)) ? entry.phonetics : [];
  const preferredTag = accent === 'uk' ? '-uk' : '-us';

  let audioUrl = '';
  for (const p of phonetics) {
    if (p && p.audio && p.audio.toLowerCase().includes(preferredTag)) {
      audioUrl = p.audio;
      break;
    }
  }
  if (!audioUrl) {
    const any = phonetics.find((p) => p && p.audio);
    if (any) audioUrl = any.audio;
  }
  if (!audioUrl) {
    throw new Error('No audio URL found');
  }
  const res = await fetchBuffer(audioUrl);
  if (!isValidAudioBuffer(res.buffer, res.contentType)) {
    throw new Error('Invalid fallback audio');
  }
  return { buffer: res.buffer, source: 'dictionaryapi' };
}

function isValidCachedFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    if (isValidAudioBuffer(buf, 'audio/mpeg')) {
      return buf;
    }
    try {
      fs.unlinkSync(filePath);
    } catch (unlinkErr) {
      // Ignore invalid cache removal error
    }
  } catch (e) {
    // Fall through to network fetch
  }
  return null;
}

function writeAudioAtomic(filePath, buffer) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
  try {
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch (cleanupErr) {
      // Ignore temp cleanup error
    }
    // Non-fatal cache write failure
  }
}

async function resolveAudioBuffer(word, accent) {
  const text = cleanWord(word);
  if (!text) return { ok: false, error: 'Empty word' };

  const norm = accent === 'uk' ? 'uk' : 'us';
  const filePath = cachePathFor(text, norm);

  // Instant disk cache hit
  const cachedBuf = isValidCachedFile(filePath);
  if (cachedBuf) {
    return {
      ok: true,
      cached: true,
      source: 'cache',
      buffer: cachedBuf
    };
  }

  const key = `${norm}:${text.toLowerCase()}`;
  if (inFlight.has(key)) {
    return inFlight.get(key);
  }

  const task = (async () => {
    const taskGen = cacheGeneration;
    let result = null;
    try {
      result = await fetchFromYoudao(text, norm);
    } catch (err1) {
      try {
        result = await fetchFromDictionaryApi(text, norm);
      } catch (err2) {
        return {
          ok: false,
          error: `Online audio failed: ${err1.message}`
        };
      }
    }

    if (taskGen === cacheGeneration) {
      writeAudioAtomic(filePath, result.buffer);
    }

    return {
      ok: true,
      cached: false,
      source: result.source,
      buffer: result.buffer
    };
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
}

/**
 * Resolve crisp human pronunciation MP3 as base64 data URI, cached on disk.
 */
async function getAudio(word, accent) {
  const res = await resolveAudioBuffer(word, accent);
  if (!res.ok) {
    return { ok: false, error: res.error };
  }
  return {
    ok: true,
    cached: res.cached,
    source: res.source,
    dataUrl: `data:audio/mpeg;base64,${res.buffer.toString('base64')}`
  };
}

/**
 * Cancel any active batch audio prefetch.
 */
function cancelPrefetch() {
  prefetchCancelled = true;
  prefetchGeneration++;
  return { ok: true };
}

/**
 * Prefetch multiple word pronunciations into disk cache with bounded concurrency.
 */
async function prefetchBatch(options, onProgress) {
  const opts = options && typeof options === 'object' ? options : {};
  const rawWords = Array.isArray(opts.words) ? opts.words : [];
  const norm = opts.accent === 'uk' ? 'uk' : 'us';
  const rawConcurrency = Number(opts.concurrency);
  const concurrency = Number.isFinite(rawConcurrency)
    ? Math.max(1, Math.min(6, Math.floor(rawConcurrency)))
    : 3;

  // Deduplicate cleaned non-empty words preserving order
  const seen = new Set();
  const queue = [];
  for (const w of rawWords) {
    const cleaned = cleanWord(w);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    queue.push(cleaned);
  }

  const total = queue.length;
  const myGen = ++prefetchGeneration;
  prefetchCancelled = false;

  let done = 0;
  let cached = 0;
  let fetched = 0;
  let failed = 0;
  let nextIndex = 0;
  const errors = [];
  const MAX_ERRORS = 100;

  const isAborted = () => prefetchCancelled || myGen !== prefetchGeneration;

  const emitProgress = (currentWord) => {
    if (typeof onProgress !== 'function') return;
    try {
      onProgress({ done, total, cached, fetched, failed, currentWord });
    } catch (e) {
      // Ignore progress listener error
    }
  };

  if (total === 0) {
    return { ok: true, total: 0, cached: 0, fetched: 0, failed: 0, cancelled: false, errors: [] };
  }

  const workerCount = Math.min(concurrency, total);
  const workers = [];
  for (let i = 0; i < workerCount; i++) {
    workers.push((async () => {
      while (!isAborted()) {
        const idx = nextIndex++;
        if (idx >= total) break;
        const word = queue[idx];
        const res = await resolveAudioBuffer(word, norm);
        done++;
        if (res.ok) {
          if (res.cached) {
            cached++;
          } else {
            fetched++;
          }
        } else {
          failed++;
          if (errors.length < MAX_ERRORS) {
            errors.push({ word, error: res.error || 'Unknown error' });
          }
        }
        emitProgress(word);
      }
    })());
  }

  await Promise.all(workers);

  const cancelled = isAborted();
  return {
    ok: !cancelled,
    total,
    cached,
    fetched,
    failed,
    cancelled,
    errors
  };
}

function getCacheStats() {
  let count = 0;
  let bytes = 0;
  ['us', 'uk'].forEach((norm) => {
    const dir = path.join(CACHE_DIR, norm);
    if (!fs.existsSync(dir)) return;
    try {
      const files = fs.readdirSync(dir);
      files.forEach((f) => {
        if (!f.endsWith('.mp3')) return;
        const st = fs.statSync(path.join(dir, f));
        count++;
        bytes += st.size;
      });
    } catch (e) {}
  });
  return { count, bytes, dir: CACHE_DIR };
}

function clearCache() {
  cacheGeneration++;
  cancelPrefetch();
  let removed = 0;
  ['us', 'uk'].forEach((norm) => {
    const dir = path.join(CACHE_DIR, norm);
    if (!fs.existsSync(dir)) return;
    try {
      fs.readdirSync(dir).forEach((f) => {
        if (f.endsWith('.mp3') || f.endsWith('.tmp')) {
          fs.unlinkSync(path.join(dir, f));
          removed++;
        }
      });
    } catch (e) {}
  });
  return { ok: true, removed };
}

module.exports = {
  CACHE_DIR,
  isValidAudioBuffer,
  getAudio,
  prefetchBatch,
  cancelPrefetch,
  getCacheStats,
  clearCache
};
