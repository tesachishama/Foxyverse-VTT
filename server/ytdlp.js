// YouTube sounds through yt-dlp and ffmpeg (ROADMAP 4 §8). A video is downloaded once (audio only) and becomes an ordinary sound;
// a live stream (a radio) is never downloaded: one ffmpeg per radio relays it as continuous MP3 to every listening page.
//
// yt-dlp breaks when YouTube changes something, so it is NOT in the image: the official standalone build is put in <DATA_DIR>/bin on the
// first start, updated at every start (yt-dlp -U) and by the GM's button. ffmpeg comes with the image. Everything is spawned with an
// argument list (never a shell), and only canonical YouTube links (https://www.youtube.com/watch?v=<11 chars>) are ever passed.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, chmodSync, writeFileSync, renameSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- pure helpers (tested)
/** The official standalone yt-dlp for this machine (no Python needed). */
export function ytdlpAsset(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos';
  return arch === 'arm64' ? 'yt-dlp_linux_aarch64' : arch === 'arm' ? 'yt-dlp_linux_armv7l' : 'yt-dlp_linux';
}
/** "[download]  42.3% of ~ 3.21MiB at ..." -> 42.3; anything else -> null. */
export function parseProgress(line) {
  const m = /^\[download\]\s+(\d+(?:\.\d+)?)%/.exec(String(line).trim());
  return m ? Math.min(100, Number(m[1])) : null;
}
/** yt-dlp's JSON about a link: is it a live stream right now? (a finished live is a normal video) */
export const isLiveInfo = (info) => info?.is_live === true || info?.live_status === 'is_live';
/** How long to wait before restarting a broken radio: 2 s, 5 s, 15 s, 30 s, then 60 s. */
export const radioBackoff = (n) => [2000, 5000, 15000, 30000][n] ?? 60000;

// ---------------------------------------------------------------- running commands
/** Commands: YTDLP_CMD / FFMPEG_CMD (a JSON list, e.g. ["node","fake.mjs"] for the tests) or YTDLP_PATH / FFMPEG_PATH, else the defaults. */
const commandOf = (jsonEnv, pathEnv, fallback) => {
  if (process.env[jsonEnv]) { try { const a = JSON.parse(process.env[jsonEnv]); if (Array.isArray(a) && a.length) return a.map(String); } catch { /* ignored */ } }
  return [process.env[pathEnv] || fallback];
};
function run(cmd, args, { onLine, timeout = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(cmd[0], [...cmd.slice(1), ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch (e) { return reject(e); }
    let out = '', err = '', buf = '';
    const timer = timeout ? setTimeout(() => p.kill('SIGKILL'), timeout) : null;
    const lines = (chunk) => { buf += chunk; let i; while ((i = buf.search(/[\r\n]/)) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l) onLine?.(l); } };
    p.stdout.on('data', (d) => { out += d; if (out.length > 20_000_000) p.kill(); lines(String(d)); });
    p.stderr.on('data', (d) => { err += d; if (err.length > 200_000) err = err.slice(-100_000); lines(String(d)); });
    p.on('error', (e) => { clearTimeout(timer); reject(e.code === 'ENOENT' ? Object.assign(new Error('not installed'), { code: 'ENOENT' }) : e); });
    p.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(Object.assign(new Error((err.trim().split('\n').filter((l) => /ERROR|error/.test(l)).pop() || err.trim().split('\n').pop() || `exit ${code}`).replace(/^ERROR:\s*/, '').slice(0, 300)), { code })); });
  });
}

/**
 * dataDir: where bin/ and the temporary downloads go. log(message). Options from the environment:
 * YTDLP_AUTO_INSTALL=0 (no download at start, the tests), YTDLP_AUTO_UPDATE=0 (no "yt-dlp -U" at start).
 */
export function createYoutube({ dataDir, log = console.log }) {
  const binDir = join(dataDir, 'bin'), tmpDir = join(dataDir, 'tmp', 'youtube'); // tmp/ is shared with the archives: only our own folder is cleaned
  const local = join(binDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const custom = !!(process.env.YTDLP_CMD || process.env.YTDLP_PATH);
  const ytCmd = () => (custom ? commandOf('YTDLP_CMD', 'YTDLP_PATH', local) : [local]);
  const ffCmd = commandOf('FFMPEG_CMD', 'FFMPEG_PATH', 'ffmpeg');
  const state = { version: null, busy: null, error: null }; // busy: 'installing' | 'updating'

  async function readVersion() {
    try { state.version = (await run(ytCmd(), ['--version'], { timeout: 20_000 })).trim().split('\n')[0] || null; state.error = null; }
    catch (e) { state.version = null; state.error = e.code === 'ENOENT' ? 'yt-dlp is not installed' : e.message; }
    return state.version;
  }
  /** Download the official standalone build into <DATA_DIR>/bin (GitHub releases). */
  async function install() {
    state.busy = 'installing';
    try {
      mkdirSync(binDir, { recursive: true });
      const res = await fetch(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytdlpAsset()}`, { redirect: 'follow', headers: { 'User-Agent': 'foxyverse-vtt' } });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const tmp = local + '.part';
      writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
      chmodSync(tmp, 0o755); renameSync(tmp, local);
      log(`yt-dlp installed in ${binDir}`);
    } catch (e) { state.error = `yt-dlp could not be installed: ${e.message}`; log(state.error); }
    finally { state.busy = null; }
    return readVersion();
  }
  /** yt-dlp -U (the standalone build updates itself). */
  async function update() {
    if (!custom && !existsSync(local)) return install();
    state.busy = 'updating';
    try { const out = await run(ytCmd(), ['-U'], { timeout: 180_000 }); log(`yt-dlp -U: ${out.trim().split('\n').pop()}`); }
    catch (e) { state.error = `yt-dlp update failed: ${e.message}`; log(state.error); }
    finally { state.busy = null; }
    return readVersion();
  }
  /** At start: install when missing, else update; never blocks the server. */
  function boot() {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* nothing to clean */ }
    if (custom) return readVersion();
    if (!existsSync(local)) return process.env.YTDLP_AUTO_INSTALL === '0' ? readVersion() : install();
    return process.env.YTDLP_AUTO_UPDATE === '0' ? readVersion() : update();
  }
  const status = () => ({ installed: !!state.version, version: state.version, busy: state.busy, error: state.version ? null : state.error });
  const need = () => { if (!state.version && !state.busy) throw new Error(state.error || 'yt-dlp is not installed'); if (state.busy === 'installing') throw new Error('yt-dlp is being installed, try again in a moment'); };

  /** What a link is: { title, live, duration } (nothing is downloaded). */
  async function probe(url) {
    need();
    const info = JSON.parse(await run(ytCmd(), ['-J', '--no-playlist', '--no-warnings', url], { timeout: 60_000 }));
    return { title: String(info.title ?? 'YouTube').slice(0, 80), live: isLiveInfo(info), duration: Number(info.duration) || null };
  }
  /** Download a video's audio only, converted to M4A (AAC: every browser plays it). onProgress(percent). Returns the file path (in tmp/). */
  async function download(url, { onProgress, maxBytes }) {
    need();
    const dir = join(tmpDir, Math.random().toString(36).slice(2, 10)); mkdirSync(dir, { recursive: true });
    const args = ['--no-playlist', '--newline', '--no-warnings', '-f', 'bestaudio[ext=m4a]/bestaudio', '-x', '--audio-format', 'm4a',
      ...(maxBytes ? ['--max-filesize', String(maxBytes)] : []), ...(ffCmd.length === 1 && ffCmd[0] !== 'ffmpeg' ? ['--ffmpeg-location', ffCmd[0]] : []),
      '-o', join(dir, 'audio.%(ext)s'), url];
    await run(ytCmd(), args, { onLine: (l) => { const p = parseProgress(l); if (p != null) onProgress?.(p); }, timeout: 30 * 60_000 });
    const file = readdirSync(dir).map((f) => join(dir, f)).find((f) => f.endsWith('.m4a'));
    if (!file) { rmSync(dir, { recursive: true, force: true }); throw new Error('Nothing was downloaded (too big, or not available)'); }
    if (maxBytes && statSync(file).size > maxBytes) { rmSync(dir, { recursive: true, force: true }); throw new Error(`Too big (max ${Math.round(maxBytes / 1048576)} MB)`); }
    return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }
  /** The address of a live stream's audio, right now (it expires after a few hours). */
  async function streamUrl(url) {
    need();
    const out = await run(ytCmd(), ['-g', '--no-playlist', '--no-warnings', '-f', 'bestaudio/best', url], { timeout: 60_000 });
    const u = out.trim().split('\n').find((l) => /^https?:\/\//.test(l));
    if (!u) throw new Error('No stream address');
    return u;
  }

  // ---------------------------------------------------------------- radios: one ffmpeg per radio, relayed to every listener
  const radios = new Map(); // sound id -> { url, listeners:Set<res>, proc, retries, idle, stopped }
  function startRadio(r, id) {
    if (r.stopped || r.proc || r.starting) return;
    r.starting = true;
    streamUrl(r.url).then((src) => {
      r.starting = false;
      if (r.stopped || !r.listeners.size) return;
      const args = ['-hide_banner', '-loglevel', 'error', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', src,
        '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', 'pipe:1'];
      let p;
      try { p = spawn(ffCmd[0], [...ffCmd.slice(1), ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch (e) { return retry(r, id, e.message); }
      r.proc = p; const t0 = Date.now();
      p.stdout.on('data', (chunk) => { for (const res of r.listeners) { if (res.writableLength < 2_000_000) res.write(chunk); } }); // a page too slow skips rather than piling up
      p.stderr.on('data', () => {});
      p.on('error', (e) => { r.proc = null; retry(r, id, e.code === 'ENOENT' ? 'ffmpeg is not installed' : e.message); });
      p.on('close', () => {
        if (r.proc !== p) return; r.proc = null;
        if (Date.now() - t0 > 60_000) r.retries = 0; // it ran fine for a while: start again quickly
        retry(r, id, 'stream ended');
      });
    }).catch((e) => { r.starting = false; retry(r, id, e.message); });
  }
  function retry(r, id, why) {
    if (r.stopped || !r.listeners.size) return;
    const wait = radioBackoff(r.retries++);
    log(`radio ${id}: ${why}; again in ${wait / 1000} s`);
    clearTimeout(r.again); r.again = setTimeout(() => startRadio(r, id), wait); r.again.unref?.();
  }
  /** A page listens to radio "id" (YouTube link "url") on HTTP response "res". */
  function listen(id, url, res) {
    let r = radios.get(id);
    if (!r || r.stopped) { r = { url, listeners: new Set(), proc: null, retries: 0, stopped: false }; radios.set(id, r); }
    clearTimeout(r.idle);
    r.listeners.add(res);
    res.on('close', () => {
      r.listeners.delete(res);
      if (!r.listeners.size) { clearTimeout(r.idle); r.idle = setTimeout(() => { if (!r.listeners.size) stopRadio(id, false); }, 15_000); r.idle.unref?.(); } // nobody listens: ffmpeg stops
    });
    startRadio(r, id);
  }
  /** The GM stopped the radio (or deleted it): ffmpeg stops and every page's stream ends. */
  function stopRadio(id, endListeners = true) {
    const r = radios.get(id); if (!r) return;
    r.stopped = true; radios.delete(id);
    clearTimeout(r.again); clearTimeout(r.idle);
    r.proc?.kill(); r.proc = null;
    if (endListeners) for (const res of r.listeners) res.end();
  }
  const radioInfo = (id) => { const r = radios.get(id); return r ? { listeners: r.listeners.size, running: !!r.proc } : null; };
  const stopAll = () => { for (const id of [...radios.keys()]) stopRadio(id); };

  return { boot, status, update, probe, download, streamUrl, listen, stopRadio, radioInfo, stopAll, readVersion };
}
