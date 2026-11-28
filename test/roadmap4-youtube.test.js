// ROADMAP 4 §8: YouTube through yt-dlp and ffmpeg (stand-ins: test/fake-ytdlp.mjs, test/fake-ffmpeg.mjs). No network.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ytdlpAsset, parseProgress, isLiveInfo, radioBackoff } from '../server/ytdlp.js';
import { startServer } from './helpers.js';

test('pure: the right yt-dlp build, progress lines, live or not, radio restart delays', () => {
  assert.equal(ytdlpAsset('linux', 'x64'), 'yt-dlp_linux');
  assert.equal(ytdlpAsset('linux', 'arm64'), 'yt-dlp_linux_aarch64');
  assert.equal(ytdlpAsset('win32', 'x64'), 'yt-dlp.exe');
  assert.equal(parseProgress('[download]  42.3% of ~ 3.21MiB at 1MiB/s'), 42.3);
  assert.equal(parseProgress('[ExtractAudio] Destination: x.m4a'), null);
  assert.equal(isLiveInfo({ is_live: true }), true);
  assert.equal(isLiveInfo({ live_status: 'was_live', is_live: false }), false);
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(radioBackoff), [2000, 5000, 15000, 30000, 60000, 60000]);
});

const ffLog = join(tmpdir(), `fake-ffmpeg-${process.pid}-${Date.now()}.log`);
let srv, T, gm, pip;
before(async () => {
  srv = await startServer({
    YTDLP_CMD: JSON.stringify([process.execPath, 'test/fake-ytdlp.mjs']),
    FFMPEG_CMD: JSON.stringify([process.execPath, 'test/fake-ffmpeg.mjs']),
    FAKE_FFMPEG_LOG: ffLog, FAKE_FFMPEG_LIFE: '1500',
  });
  T = await srv.table('r4yt');
  gm = T.gm;
  pip = await T.join((await T.slot('Pip')).id);
});
after(() => srv.stop());

const waitJob = async (sse, id) => { for (;;) { const ev = await sse.next((e) => e.type === 'ytjob' && e.data.id === id); if (['done', 'error'].includes(ev.data.state)) return ev.data; } };

test('8 yt-dlp status for the GM; the update button runs "yt-dlp -U"', async () => {
  let st = (await gm('GET', '/ytdlp')).body;
  for (let i = 0; i < 50 && !st.version; i++) { await new Promise((r) => setTimeout(r, 100)); st = (await gm('GET', '/ytdlp')).body; }
  assert.equal(st.version, '2099.01.01'); assert.equal(st.installed, true);
  assert.equal((await gm('POST', '/ytdlp/update')).body.version, '2099.01.01');
  assert.equal((await pip('GET', '/ytdlp')).status, 404); // GM door only
});

test('8 a video link: progress, then an ordinary sound (M4A in the uploads, kept in backups); a failure says why', async () => {
  const sse = await srv.events(`/admin/api/t/${T.slug}/events`);
  assert.equal((await gm('POST', '/sounds/youtube', { url: 'https://example.com/x' })).status, 400);
  const job = (await gm('POST', '/sounds/youtube', { url: 'https://youtu.be/abcdefghijk', group: 'Ambiance' })).body;
  const progress = [];
  let done;
  for (;;) { const ev = await sse.next((e) => e.type === 'ytjob' && e.data.id === job.id); progress.push(ev.data.progress); if (['done', 'error'].includes(ev.data.state)) { done = ev.data; break; } }
  assert.equal(done.state, 'done', done.error);
  assert.ok(progress.some((p) => p > 0 && p < 100), 'progress is shown');
  const sound = (await gm('GET', '/state')).body.sounds.find((s) => s.id === done.soundId);
  assert.equal(sound.kind, 'file'); assert.match(sound.url, /^\/uploads\/[a-f0-9]{64}\.m4a$/); assert.equal(sound.name, 'Fake abcdefghijk');
  assert.equal(sound.group, 'Ambiance'); assert.equal(sound.origin, 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.ok(existsSync(join(srv.dataDir, sound.url)));
  const bad = (await gm('POST', '/sounds/youtube', { url: 'https://www.youtube.com/watch?v=toobigvideo' })).body;
  const failed = await waitJob(sse, bad.id);
  assert.equal(failed.state, 'error'); assert.match(failed.error, /larger than max-filesize/);
  sse.close();
});

test('8 a live link: a radio, relayed by ONE ffmpeg for every listener, restarted when it breaks, stopped by the GM', async () => {
  const sse = await srv.events(`/admin/api/t/${T.slug}/events`);
  const job = (await gm('POST', '/sounds/youtube', { url: 'https://www.youtube.com/live/livestream1' })).body;
  const done = await waitJob(sse, job.id);
  sse.close();
  assert.equal(done.state, 'done', done.error);
  const radio = (await gm('GET', '/state')).body.sounds.find((s) => s.id === done.soundId);
  assert.equal(radio.kind, 'radio'); assert.equal(radio.loop, true);
  const url = `${srv.base}/api/t/${T.slug}/radio/${radio.id}`;
  assert.equal((await fetch(url, { headers: { Cookie: pip.cookie } })).status, 409); // off until the GM plays it
  await gm('POST', `/sounds/${radio.id}/play`);
  const listen = async () => {
    const ctl = new AbortController(), res = await fetch(url, { headers: { Cookie: pip.cookie }, signal: ctl.signal });
    assert.equal(res.headers.get('content-type'), 'audio/mpeg');
    const reader = res.body.getReader();
    return { ctl, reader, read: async (n) => { let got = 0; while (got < n) { const { value, done: end } = await reader.read(); if (end) return got; got += value.length; } return got; } };
  };
  const a = await listen(), b = await listen();
  assert.ok((await a.read(800)) >= 800); assert.ok((await b.read(800)) >= 800);
  const starts = () => (existsSync(ffLog) ? readFileSync(ffLog, 'utf8').trim().split('\n').filter(Boolean) : []);
  assert.equal(starts().length, 1, 'one ffmpeg for two listeners');
  assert.ok(starts().every((l) => l === 'start ok'), 'ffmpeg gets the address yt-dlp gave');
  // the fake ffmpeg stops after 1.5 s, like an expired stream address: it starts again by itself, the listeners keep listening
  await new Promise((r) => setTimeout(r, 4200));
  assert.ok(starts().length >= 2, 'restarted');
  assert.ok((await a.read(400)) >= 400);
  // the GM stops it: the streams end
  await gm('POST', `/sounds/${radio.id}/stop`);
  for (;;) { const { done: end } = await a.reader.read(); if (end) break; }
  b.ctl.abort();
  assert.equal((await fetch(url, { headers: { Cookie: pip.cookie } })).status, 409);
});

test('8 an old embedded YouTube sound cannot be played any more; downloading it keeps the same sound', async () => {
  // as stored by the previous version: a YouTube link, not live
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(srv.dataDir, 'foxy.db'));
  const tableId = db.prepare('SELECT id FROM game_tables WHERE slug = ?').get(T.slug).id;
  const id = Number(db.prepare("INSERT INTO sounds (table_id, name, url, loop, volume, created) VALUES (?, 'Old', 'https://www.youtube.com/watch?v=oldoldoldol', 0, 1, 1)").run(tableId).lastInsertRowid);
  db.close();
  const old = (await gm('GET', '/state')).body.sounds.find((s) => s.id === id);
  assert.equal(old.kind, 'youtube');
  assert.equal((await gm('POST', `/sounds/${id}/play`)).status, 409);
  const sse = await srv.events(`/admin/api/t/${T.slug}/events`);
  const job = (await gm('POST', '/sounds/youtube', { url: old.url, replace: id })).body;
  assert.equal((await waitJob(sse, job.id)).soundId, id);
  sse.close();
  const now = (await gm('GET', '/state')).body.sounds.find((s) => s.id === id);
  assert.equal(now.kind, 'file'); assert.equal(now.name, 'Old');
  assert.equal((await gm('POST', `/sounds/${id}/play`)).status, 200);
});
