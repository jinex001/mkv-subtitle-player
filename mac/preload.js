// The Mac features the page may use: reading files, finding subtitle files next to a movie, open dialogs, ffmpeg jobs
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

function job(channel, arg, onProgress) {
  const h = (e, pct) => { try { onProgress(pct); } catch (err) { /* page reloaded */ } };
  ipcRenderer.on('job-progress', h);
  return ipcRenderer.invoke(channel, arg).finally(() => ipcRenderer.removeListener('job-progress', h));
}

contextBridge.exposeInMainWorld('mac', {
  pathFor: f => { try { return webUtils.getPathForFile(f) || ''; } catch (e) { return ''; } },
  stat: p => { const s = fs.statSync(p); return { size: s.size, name: path.basename(p) }; },
  read: (p, pos, len) => {
    const fd = fs.openSync(p, 'r');
    try { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); return new Uint8Array(b.buffer, b.byteOffset, n); }
    finally { fs.closeSync(fd); }
  },
  url: p => pathToFileURL(p).href,
  // 영화.mkv 옆의 영화.srt, 영화.ko.smi … (영화2.srt는 아님)
  sidecars: p => {
    const dir = path.dirname(p), base = path.basename(p).replace(/\.[^.]+$/, '').toLowerCase();
    try {
      return fs.readdirSync(dir)
        .filter(n => /\.(srt|smi|sami|vtt|ass|ssa)$/i.test(n) && n.toLowerCase().startsWith(base + '.'))
        .sort().map(n => path.join(dir, n));
    } catch (e) { return []; }
  },
  pick: kind => ipcRenderer.invoke('pick', kind),
  // ffmpeg jobs (fix sound, AirPlay copy); onProgress gets 0–99
  fixAudio: (p, onProgress) => job('fix-audio', p, onProgress),
  airplay: (opts, onProgress) => job('airplay-prepare', opts, onProgress),
  cancelJob: () => ipcRenderer.send('job-cancel'),
  // captions from speech (whisper.cpp): onEvent gets {phase:'model', pct} and {phase:'cues', cues, pct, lang}
  asr: (opts, onEvent) => {
    const h = (e, ev) => { try { onEvent(ev); } catch (err) { /* page reloaded */ } };
    ipcRenderer.on('asr-event', h);
    return ipcRenderer.invoke('asr-start', opts).finally(() => ipcRenderer.removeListener('asr-event', h));
  },
  asrSeek: t => ipcRenderer.send('asr-seek', t),
  asrCancel: () => ipcRenderer.send('asr-cancel'),
  on: (ch, fn) => ipcRenderer.on(ch, (e, a) => fn(a)),
});
