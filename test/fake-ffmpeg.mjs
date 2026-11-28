// A stand-in for ffmpeg in the tests (FFMPEG_CMD): writes MP3-looking bytes until killed, or for FAKE_FFMPEG_LIFE ms.
// Each start is counted in FAKE_FFMPEG_LOG (one line per start), so a test can check there is one ffmpeg per radio.
import { appendFileSync } from 'node:fs';
if (process.env.FAKE_FFMPEG_LOG) appendFileSync(process.env.FAKE_FFMPEG_LOG, `start ${process.argv.slice(2).join(' ').includes('-i https://example.invalid/stream.m3u8') ? 'ok' : 'bad'}\n`);
const timer = setInterval(() => process.stdout.write(Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(400, 7)])), 40);
const life = Number(process.env.FAKE_FFMPEG_LIFE) || 0;
if (life) setTimeout(() => { clearInterval(timer); process.exit(0); }, life);
process.on('SIGTERM', () => process.exit(0));
