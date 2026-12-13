// Shared soundboard playback. The GM triggers sounds on the server; every client plays them in sync
// by computing how long ago the server started them (corrected for clock difference).
//
// ROADMAP 4 §8: YouTube is handled by the server (yt-dlp): a video is downloaded once and is an ordinary file here; a live stream is a
// "radio" the server relays as continuous MP3 (radioUrl(id)), played by a plain <audio> with no position to sync. Nothing comes from
// YouTube in the browser.
export function createAudio({ getOffset, onBlocked, radioUrl, onEnded = () => {} }) {
  const playing = new Map(); // sound id -> { el, sound, startedAt }
  const store = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  const keep = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } };
  let master = Number(store('vol', 0.8)), muted = store('mute', '0') === '1';
  const level = (s) => (muted ? 0 : Math.min(1, Math.max(0, s.volume * master)));
  const tryPlay = (el) => el.play().catch(() => onBlocked());
  const elapsedOf = (startedAt) => Math.max(0, (Date.now() + getOffset() - startedAt) / 1000);

  function stop(id) {
    const r = playing.get(id); if (!r) return;
    playing.delete(id);
    clearTimeout(r.again);
    r.el.pause(); r.el.removeAttribute('src'); r.el.load(); // for a radio this also closes the stream, so the server can stop its ffmpeg
  }
  /** A radio: the live stream relayed by the server. If it drops (network, restart), listen again a moment later while it is on. */
  function startRadio(sound) {
    const el = new Audio(); el.preload = 'none'; el.volume = level(sound);
    const rec = { el, sound, radio: true }; playing.set(sound.id, rec);
    const again = () => { if (playing.get(sound.id) !== rec) return; clearTimeout(rec.again); rec.again = setTimeout(() => { if (playing.get(sound.id) === rec) { el.src = radioUrl(sound.id) + '?t=' + Date.now(); tryPlay(el); } }, 3000); };
    el.addEventListener('error', again); el.addEventListener('ended', again);
    el.src = radioUrl(sound.id);
    tryPlay(el);
  }
  function start(sound, startedAt) {
    stop(sound.id);
    if (sound.kind === 'radio') return startRadio(sound);
    if (sound.kind !== 'file') return; // an old YouTube link: the GM downloads it first
    const el = new Audio(); el.preload = 'auto'; el.loop = sound.loop; el.volume = level(sound);
    const rec = { el, sound, startedAt }; playing.set(sound.id, rec);
    el.addEventListener('loadedmetadata', () => {
      const elapsed = elapsedOf(startedAt);
      if (!sound.loop && elapsed >= el.duration) return stop(sound.id); // it already finished for everyone else
      try { el.currentTime = sound.loop && el.duration ? elapsed % el.duration : elapsed; } catch { /* not seekable yet */ }
      tryPlay(el);
    });
    el.addEventListener('ended', () => { if (!sound.loop && playing.get(sound.id) === rec) { playing.delete(sound.id); onEnded(sound.id); } }); // done: its ▶ comes back (pass 5 §4.9)
    el.src = sound.url;
  }
  const setLevel = (r) => { r.el.volume = level(r.sound); };
  const refresh = () => playing.forEach(setLevel);
  return {
    start, stop,
    stopAll: () => [...playing.keys()].forEach(stop),
    isPlaying: (id) => playing.has(id),
    update(sound) { const r = playing.get(sound.id); if (r) { r.sound = sound; if (!r.radio) r.el.loop = sound.loop; setLevel(r); } },
    apply(ev, sounds) {
      if (ev.op === 'play') { const s = sounds.find((x) => x.id === ev.id); if (s) start(s, ev.startedAt); }
      else if (ev.op === 'stop' || ev.op === 'pause') stop(ev.id);
      else [...playing.keys()].forEach(stop);
    },
    sync(list, sounds) { for (const p of list) { const s = sounds.find((x) => x.id === p.id); if (s && !playing.has(s.id)) start(s, p.startedAt); } },
    unlock: () => playing.forEach((r) => tryPlay(r.el)),
    getMaster: () => master, isMuted: () => muted,
    setMaster(v) { master = v; keep('vol', String(v)); refresh(); },
    setMuted(m) { muted = m; keep('mute', m ? '1' : '0'); refresh(); },
  };
}
