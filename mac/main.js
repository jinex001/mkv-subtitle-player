// MKV Subtitle Player — Electron main process
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

// Menu and dialog text follows the macOS language (the page itself uses navigator.languages)
const M = {
  en: { file: 'File', view: 'View', open: 'Open Video…', sub: 'Add Subtitle File…', close: 'Close Window', full: 'Toggle Full Screen', video: 'Video', subs: 'Subtitles', all: 'All Files' },
  ko: { file: '파일', view: '보기', open: '영상 열기…', sub: '자막 파일 추가…', close: '창 닫기', full: '전체 화면', video: '영상', subs: '자막', all: '모든 파일' },
  ja: { file: 'ファイル', view: '表示', open: '動画を開く…', sub: '字幕ファイルを追加…', close: 'ウインドウを閉じる', full: 'フルスクリーン', video: '動画', subs: '字幕', all: 'すべてのファイル' },
  'zh-Hans': { file: '文件', view: '显示', open: '打开视频…', sub: '添加字幕文件…', close: '关闭窗口', full: '全屏', video: '视频', subs: '字幕', all: '所有文件' },
  'zh-Hant': { file: '檔案', view: '顯示方式', open: '開啟影片…', sub: '加入字幕檔…', close: '關閉視窗', full: '全螢幕', video: '影片', subs: '字幕', all: '所有檔案' },
  es: { file: 'Archivo', view: 'Ver', open: 'Abrir vídeo…', sub: 'Añadir subtítulos…', close: 'Cerrar ventana', full: 'Pantalla completa', video: 'Vídeo', subs: 'Subtítulos', all: 'Todos los archivos' },
  pt: { file: 'Arquivo', view: 'Visualizar', open: 'Abrir vídeo…', sub: 'Adicionar legenda…', close: 'Fechar janela', full: 'Tela cheia', video: 'Vídeo', subs: 'Legendas', all: 'Todos os arquivos' },
  de: { file: 'Ablage', view: 'Darstellung', open: 'Video öffnen …', sub: 'Untertiteldatei hinzufügen …', close: 'Fenster schließen', full: 'Vollbild', video: 'Video', subs: 'Untertitel', all: 'Alle Dateien' },
  fr: { file: 'Fichier', view: 'Présentation', open: 'Ouvrir une vidéo…', sub: 'Ajouter des sous-titres…', close: 'Fermer la fenêtre', full: 'Plein écran', video: 'Vidéo', subs: 'Sous-titres', all: 'Tous les fichiers' },
};
function texts() {
  const langs = (app.getPreferredSystemLanguages ? app.getPreferredSystemLanguages() : []).concat(app.getLocale());
  for (const raw of langs) {
    const l = String(raw || '').toLowerCase();
    if (l.startsWith('zh')) return M[/hant|-tw|-hk|-mo/.test(l) ? 'zh-Hant' : 'zh-Hans'];
    if (M[l.split('-')[0]]) return M[l.split('-')[0]];
  }
  return M.en;
}

let win = null;
let pending = []; // files from Finder before the window is ready

function send(paths) {
  if (win && !win.webContents.isLoading()) win.webContents.send('open-paths', paths);
  else pending.push(...paths);
}

// Finder "Open With", dropping on the Dock icon
app.on('open-file', (e, p) => { e.preventDefault(); send([p]); if (!win && app.isReady()) createWindow(); });

function createWindow() {
  win = new BrowserWindow({
    width: 1120, height: 860, minWidth: 560, minHeight: 480,
    backgroundColor: '#0E0F12',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  win.loadFile(path.join(__dirname, 'web', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    const args = process.argv.slice(app.isPackaged ? 1 : 2).filter(a => !a.startsWith('-') && a !== '.');
    const all = [...pending, ...args]; pending = [];
    if (all.length) win.webContents.send('open-paths', all);
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { // dropping a file on the window must not replace the page
    e.preventDefault();
    if (/^https:\/\//.test(url)) shell.openExternal(url);
  });
  win.on('closed', () => { win = null; });
}

ipcMain.handle('pick', async (e, kind) => {
  const T = texts();
  const filters = kind === 'sub'
    ? [{ name: T.subs, extensions: ['srt', 'smi', 'sami', 'vtt', 'ass', 'ssa'] }]
    : [{ name: T.video, extensions: ['mkv', 'webm', 'mp4', 'm4v', 'mov'] }, { name: T.all, extensions: ['*'] }];
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters });
  return r.canceled ? [] : r.filePaths;
});

/* ---------- Fix sound: re-encode AC-3 / DTS / TrueHD audio to AAC with the user's ffmpeg ---------- */
// GUI apps don't get the shell PATH, so look in the usual Homebrew / MacPorts places too
function findFfmpeg() {
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/usr/bin', ...(process.env.PATH || '').split(':')];
  for (const d of dirs) { const f = path.join(d, 'ffmpeg'); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch (e) { /* next */ } }
  return null;
}
let job = null; // the running ffmpeg (one at a time)
const secs = h => { const m = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(h); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0; };
// run ffmpeg into `part`, rename to `out` when done; progress 0–99 goes to the page
function runFfmpeg(ffmpeg, args, part, out, sender, durHint) {
  return new Promise(resolve => {
    const p = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-y', ...args, part]);
    job = p;
    let dur = durHint || 0, last = -1, tail = '';
    p.stderr.on('data', d => {
      const s = d.toString(); tail = (tail + s).slice(-3000);
      if (!dur) { const m = /Duration: (\d+:\d+:\d+(?:\.\d+)?)/.exec(s); if (m) dur = secs(m[1]); }
      const all = [...s.matchAll(/time=(\d+:\d+:\d+(?:\.\d+)?)/g)];
      if (dur && all.length) {
        const pct = Math.min(99, Math.floor(secs(all[all.length - 1][1]) / dur * 100));
        if (pct !== last) { last = pct; if (!sender.isDestroyed()) sender.send('job-progress', pct); }
      }
    });
    p.on('error', err => { job = null; resolve({ ok: false, error: err.message }); });
    p.on('close', code => {
      const cancelled = p.killedByUser; job = null;
      if (code === 0 && !cancelled) {
        try { fs.renameSync(part, out); return resolve({ ok: true, out }); } catch (err) { return resolve({ ok: false, error: err.message }); }
      }
      try { fs.unlinkSync(part); } catch (err) { /* nothing written */ }
      const msg = tail.trim().split('\n').filter(l => /error|invalid|no such|denied|not found/i.test(l)).pop() || ('ffmpeg exit ' + code);
      resolve({ ok: false, error: cancelled ? 'cancelled' : msg.trim() });
    });
  });
}
function cancelJob() { if (job) { job.killedByUser = true; job.kill('SIGTERM'); } }

ipcMain.handle('fix-audio', async (e, input) => {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) return { ok: false, error: 'noffmpeg' };
  const ext = /\.(mp4|m4v|mov)$/i.test(input) ? '.mp4' : '.mkv';
  const base = path.basename(input).replace(/\.[^.]+$/, '') + ' (AAC)';
  // next to the movie, or in the app's folder when that one isn't writable
  let dir = path.dirname(input);
  try { fs.accessSync(dir, fs.constants.W_OK); } catch (err) { dir = path.join(app.getPath('userData'), 'Fixed'); fs.mkdirSync(dir, { recursive: true }); }
  const out = path.join(dir, base + ext), part = path.join(dir, base + '.partial' + ext);
  try { if (fs.statSync(out).size > 0) return { ok: true, out }; } catch (err) { /* not made yet */ }
  const args = ['-i', input];
  if (ext === '.mkv') args.push('-map', '0', '-c', 'copy');
  else args.push('-map', '0:v', '-map', '0:a', '-map', '0:s?', '-c', 'copy', '-c:s', 'mov_text', '-movflags', '+faststart');
  args.push('-c:a', 'aac', '-b:a', '256k');
  return runFfmpeg(ffmpeg, args, part, out, e.sender);
});

/* ---------- AirPlay: make an MP4 QuickTime Player can send to a TV, then open it there ---------- */
// opts: { input, video (codec id), audio (codec id), subs: [{ srt, lang }], burn, at, duration }
const LANG3 = { ko: 'kor', en: 'eng', ja: 'jpn', zh: 'chi', es: 'spa', pt: 'por', de: 'ger', fr: 'fre', it: 'ita', ru: 'rus', pl: 'pol',
  tr: 'tur', ar: 'ara', he: 'heb', el: 'gre', nl: 'dut', sv: 'swe', da: 'dan', no: 'nor', fi: 'fin', cs: 'cze', hu: 'hun', ro: 'rum',
  uk: 'ukr', vi: 'vie', th: 'tha', id: 'ind' };
function hasEncoder(ffmpeg, name) {
  try { return require('child_process').execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).includes(' ' + name + ' '); } catch (e) { return false; }
}
ipcMain.handle('airplay-prepare', async (e, o) => {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) return { ok: false, error: 'noffmpeg' };
  const dir = path.join(app.getPath('userData'), 'AirPlay');
  fs.rmSync(dir, { recursive: true, force: true }); // keep only the latest copy
  fs.mkdirSync(dir, { recursive: true });
  const name = path.basename(o.input).replace(/\.[^.]+$/, '');
  const out = path.join(dir, name + '.mp4'), part = path.join(dir, name + '.partial.mp4');
  const subFiles = (o.subs || []).map((x, i) => { const f = path.join(dir, `sub${i}.srt`); fs.writeFileSync(f, x.srt); return { f, lang: x.lang }; });
  const args = ['-i', o.input];
  if (!o.burn) subFiles.forEach(x => args.push('-i', x.f));
  args.push('-map', '0:v:0', '-map', '0:a:0?');
  if (!o.burn) subFiles.forEach((x, i) => args.push('-map', `${i + 1}:0`));
  const copyable = /^(V_MPEG4\/ISO\/AVC|avc1|avc3|V_MPEGH\/ISO\/HEVC|hvc1|hev1)$/i.test(o.video || '');
  const isHevc = /HEVC|hvc1|hev1/i.test(o.video || '');
  if (o.burn || !copyable) {
    if (o.burn && subFiles.length) {
      // the subtitles filter is picky about spaces and quotes in paths, so give it a plain one
      const plain = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mkvsp-')), 'burn.srt');
      fs.copyFileSync(subFiles[0].f, plain);
      args.push('-vf', 'subtitles=' + plain);
    }
    if (hasEncoder(ffmpeg, 'h264_videotoolbox')) args.push('-c:v', 'h264_videotoolbox', '-b:v', '10M', '-allow_sw', '1');
    else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20');
    args.push('-pix_fmt', 'yuv420p');
  } else {
    args.push('-c:v', 'copy');
    if (isHevc) args.push('-tag:v', 'hvc1'); // Apple players need the hvc1 tag
  }
  if (/^(A_AAC|mp4a)/i.test(o.audio || '')) args.push('-c:a', 'copy'); else args.push('-c:a', 'aac', '-b:a', '256k');
  if (!o.burn && subFiles.length) {
    args.push('-c:s', 'mov_text');
    subFiles.forEach((x, i) => args.push(`-metadata:s:s:${i}`, 'language=' + (LANG3[x.lang] || 'und')));
    args.push('-disposition:s:0', 'default');
  }
  args.push('-movflags', '+faststart');
  const r = await runFfmpeg(ffmpeg, args, part, out, e.sender, o.duration);
  if (r.ok) openInQuickTime(out, o.at || 0);
  return r;
});
// QuickTime Player plays the file and has the AirPlay button; start where the user was
function openInQuickTime(file, at) {
  const script = `
    tell application "QuickTime Player"
      activate
      set d to open POSIX file ${JSON.stringify(file)}
      delay 1
      try
        set current time of d to ${Math.max(0, Math.floor(at))}
      end try
      play d
    end tell`;
  const fallback = () => { const q = spawn('open', ['-a', 'QuickTime Player', file]); q.on('error', () => shell.openPath(file)); };
  const p = spawn('osascript', ['-e', script]);
  p.on('error', fallback);
  p.on('close', code => { if (code !== 0) fallback(); });
}

ipcMain.on('job-cancel', cancelJob);

/* ---------- Captions from speech: whisper.cpp, run on the Mac, 60-second pieces from where the viewer is ---------- */
const MODEL = { file: 'ggml-small.bin', url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin', min: 400e6 };
const CHUNK = 60;
function findWhisper() {
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', ...(process.env.PATH || '').split(':')];
  for (const name of ['whisper-cli', 'whisper-cpp']) for (const d of dirs) {
    const f = path.join(d, name); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch (e) { /* next */ }
  }
  return null;
}
function runProc(cmd, args, onSpawn) {
  return new Promise(resolve => {
    const p = spawn(cmd, args); if (onSpawn) onSpawn(p);
    let err = '';
    p.stderr.on('data', d => { err = (err + d).slice(-20000); });
    p.stdout.on('data', () => {});
    p.on('error', e => resolve({ code: -1, err: e.message }));
    p.on('close', code => resolve({ code, err }));
  });
}
// download the speech model once into the app's folder (electron's net follows redirects)
function downloadModel(dest, onPct, state) {
  const { net } = require('electron');
  return new Promise((resolve, reject) => {
    const part = dest + '.partial';
    const req = net.request(MODEL.url);
    state.abort = () => { try { req.abort(); } catch (e) { /* done */ } };
    req.on('response', res => {
      if (res.statusCode !== 200) { reject(new Error('HTTP ' + res.statusCode)); return; }
      const total = +res.headers['content-length'] || 0; let got = 0, last = -1;
      const out = fs.createWriteStream(part);
      res.on('data', c => { out.write(c); got += c.length; const p = total ? Math.floor(got / total * 100) : 0; if (p !== last) { last = p; onPct(p); } });
      res.on('end', () => out.end(() => {
        if (state.cancelled) { fs.rmSync(part, { force: true }); return reject(new Error('cancelled')); }
        if (got < MODEL.min) { fs.rmSync(part, { force: true }); return reject(new Error('download incomplete')); }
        fs.renameSync(part, dest); resolve(dest);
      }));
      res.on('error', e => { out.destroy(); fs.rmSync(part, { force: true }); reject(e); });
    });
    req.on('error', e => { fs.rmSync(part, { force: true }); reject(e); });
    req.end();
  });
}
function parseSrt(text, shift) {
  const out = [];
  const t = x => { const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(x); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000 : 0; };
  for (const b of text.replace(/\r/g, '').split(/\n\s*\n/)) {
    const m = /(\d+:\d+:\d+[,.]\d+)\s*-->\s*(\d+:\d+:\d+[,.]\d+)[^\n]*\n([\s\S]*)/.exec(b);
    if (!m) continue;
    const body = m[3].trim();
    if (body && !/^\[.*\]$|^\(.*\)$/.test(body)) out.push({ s: t(m[1]) + shift, e: t(m[2]) + shift, t: body }); // skip [Music] style notes
  }
  return out;
}
let asr = null;
ipcMain.handle('asr-start', async (e, o) => {
  if (asr) { asr.cancelled = true; if (asr.proc) asr.proc.kill('SIGTERM'); if (asr.abort) asr.abort(); }
  const whisper = findWhisper(), ffmpeg = findFfmpeg();
  if (!whisper) return { ok: false, error: 'nowhisper' };
  if (!ffmpeg) return { ok: false, error: 'noffmpeg' };
  const state = asr = { cancelled: false, focus: o.at || 0, proc: null, abort: null };
  const send = ev => { if (!e.sender.isDestroyed() && asr === state) e.sender.send('asr-event', ev); };
  const modelDir = path.join(app.getPath('userData'), 'models'); fs.mkdirSync(modelDir, { recursive: true });
  const model = path.join(modelDir, MODEL.file);
  if (!fs.existsSync(model)) {
    try { await downloadModel(model, p => send({ phase: 'model', pct: p }), state); }
    catch (err) { if (asr === state) asr = null; return { ok: false, error: state.cancelled ? 'cancelled' : 'model', msg: err.message }; }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mkvsp-asr-'));
  const n = Math.max(1, Math.ceil((o.duration || CHUNK) / CHUNK)), done = new Set(), cues = [];
  const threads = String(Math.max(2, Math.min(8, os.cpus().length - 1)));
  let lang = null;
  while (done.size < n && !state.cancelled) {
    // the piece the viewer is in (or the next one not done yet), then onward, then the start
    const k0 = Math.min(n - 1, Math.max(0, Math.floor(state.focus / CHUNK)));
    let k = -1; for (let i = 0; i < n; i++) { const c = (k0 + i) % n; if (!done.has(c)) { k = c; break; } }
    const wav = path.join(tmp, 'piece.wav'), base = path.join(tmp, 'piece');
    const a = await runProc(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-ss', String(k * CHUNK), '-t', String(CHUNK), '-i', o.input,
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], p => { state.proc = p; });
    if (state.cancelled) break;
    if (a.code !== 0) { done.add(k); continue; } // no audio in this piece
    const args = ['-m', model, '-f', wav, '-l', o.translate ? 'auto' : (lang || 'auto'), '-t', threads, '-osrt', '-of', base, '-ml', '84', '-sow'];
    if (o.translate) args.push('-tr');
    const w = await runProc(whisper, args, p => { state.proc = p; });
    if (state.cancelled) break;
    if (w.code !== 0) { fs.rmSync(tmp, { recursive: true, force: true }); if (asr === state) asr = null; return { ok: false, error: 'whisper', msg: (w.err.trim().split('\n').pop() || '').slice(0, 200) }; }
    const m = /auto-detected language:\s*([a-z]{2,3})/i.exec(w.err); if (m && !lang) lang = m[1].toLowerCase();
    let piece = [];
    try { piece = parseSrt(fs.readFileSync(base + '.srt', 'utf8'), k * CHUNK); } catch (err) { /* nothing said */ }
    cues.push(...piece); done.add(k);
    send({ phase: 'cues', cues: piece, pct: Math.floor(done.size / n * 100), lang: o.translate ? 'en' : lang });
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  if (asr === state) asr = null;
  if (!cues.length) return { ok: false, error: state.cancelled ? 'cancelled' : 'empty' };
  // save next to the movie (or in the app's folder) so it opens with the movie next time
  cues.sort((x, y) => x.s - y.s);
  const tc = x => { const ms = Math.max(0, Math.round(x * 1000)); const h = Math.floor(ms / 3600000), mi = Math.floor(ms / 60000) % 60, sc = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(sc).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  const srt = cues.map((c, i) => `${i + 1}\n${tc(c.s)} --> ${tc(c.e)}\n${c.t}\n`).join('\n');
  const tag = o.translate ? 'en' : (lang || 'und');
  let dir = path.dirname(o.input);
  try { fs.accessSync(dir, fs.constants.W_OK); } catch (err) { dir = path.join(app.getPath('userData'), 'Captions'); fs.mkdirSync(dir, { recursive: true }); }
  const name = path.basename(o.input).replace(/\.[^.]+$/, '') + `.auto.${tag}` + (state.cancelled ? '.partial' : '') + '.srt';
  const out = path.join(dir, name);
  fs.writeFileSync(out, srt);
  return { ok: !state.cancelled, error: state.cancelled ? 'cancelled' : undefined, out, lang: tag };
});
ipcMain.on('asr-seek', (e, t) => { if (asr) asr.focus = t; });
ipcMain.on('asr-cancel', () => { if (asr) { asr.cancelled = true; if (asr.proc) asr.proc.kill('SIGTERM'); if (asr.abort) asr.abort(); } });
app.on('before-quit', () => { cancelJob(); if (asr) { asr.cancelled = true; if (asr.proc) asr.proc.kill('SIGTERM'); } });

function menu() {
  const T = texts();
  const toWin = ch => () => win && win.webContents.send(ch);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: T.file, submenu: [
      { label: T.open, accelerator: 'CmdOrCtrl+O', click: toWin('menu-open') },
      { label: T.sub, accelerator: 'Shift+CmdOrCtrl+O', click: toWin('menu-sub') },
      { type: 'separator' }, { role: 'close', label: T.close },
    ] },
    { role: 'editMenu' },
    { label: T.view, submenu: [{ role: 'togglefullscreen', label: T.full }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
    { role: 'windowMenu' },
  ]));
}

app.whenReady().then(() => { menu(); createWindow(); });
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!win) createWindow(); });
