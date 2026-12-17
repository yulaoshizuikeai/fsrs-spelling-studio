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

/**
 * Resolve crisp human pronunciation MP3 as base64 data URI, cached on disk.
 */
async function getAudio(word, accent) {
  const text = cleanWord(word);
  if (!text) return { ok: false, error: 'Empty word' };

  const norm = accent === 'uk' ? 'uk' : 'us';
  const filePath = cachePathFor(text, norm);

  // Instant disk cache hit
  try {
    if (fs.existsSync(filePath)) {
      const buf = fs.readFileSync(filePath);
      if (isValidAudioBuffer(buf, 'audio/mpeg')) {
        return {
          ok: true,
          cached: true,
          source: 'cache',
          dataUrl: `data:audio/mpeg;base64,${buf.toString('base64')}`
        };
      }
      try {
        fs.unlinkSync(filePath);
      } catch (unlinkErr) {
        // Ignore invalid cache removal error
      }
    }
  } catch (e) {
    // Fall through to network fetch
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
      try {
        const tmp = filePath + '.tmp';
        fs.writeFileSync(tmp, result.buffer);
        fs.renameSync(tmp, filePath);
      } catch (e) {
        // Non-fatal cache write failure
      }
    }

    return {
      ok: true,
      cached: false,
      source: result.source,
      dataUrl: `data:audio/mpeg;base64,${result.buffer.toString('base64')}`
    };
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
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
  getCacheStats,
  clearCache
};
