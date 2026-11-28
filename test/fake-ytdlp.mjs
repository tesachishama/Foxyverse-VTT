// A stand-in for yt-dlp in the tests (YTDLP_CMD): no network. Video ids: "livestream1" is live, "toobigvideo" fails, the others are videos.
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
const args = process.argv.slice(2), url = args[args.length - 1], id = /v=([\w-]{11})/.exec(url)?.[1] ?? '';
if (args.includes('--version')) { console.log('2099.01.01'); process.exit(0); }
if (args.includes('-U')) { console.log('yt-dlp is up to date (2099.01.01)'); process.exit(0); }
if (args.includes('-J')) { console.log(JSON.stringify({ id, title: `Fake ${id}`, is_live: id === 'livestream1', live_status: id === 'livestream1' ? 'is_live' : 'not_live', duration: 61 })); process.exit(0); }
if (args.includes('-g')) { console.log('https://example.invalid/stream.m3u8'); process.exit(0); }
if (args.includes('-x')) {
  if (id === 'toobigvideo') { console.error('ERROR: File is larger than max-filesize'); process.exit(1); }
  const out = args[args.indexOf('-o') + 1];
  for (const p of [0, 25.5, 50, 100]) console.log(`[download]  ${p.toFixed(1)}% of 1.00MiB at 1.00MiB/s ETA 00:01`);
  const file = join(dirname(out), 'audio.m4a');
  writeFileSync(file, Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), Buffer.from(id), Buffer.alloc(200, 1)]));
  process.exit(0);
}
console.error('ERROR: unexpected arguments ' + args.join(' '));
process.exit(2);
