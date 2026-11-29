// Universal VTT maps (.uvtt, .dd2vtt from Dungeondraft, .df2vtt from DungeonFog): one JSON file with the map image (base64), the grid,
// the walls (line_of_sight, objects_line_of_sight) and the doors (portals). Coordinates are in grid cells from map_origin.
// Pure: no file, no database. Walls come in tangible and opaque; doors are doors (a closed door blocks everything), open or closed as saved.
import { makeWall } from '../public/walls.js';

const IMAGE_TYPES = [
  ['png', (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
  ['jpg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
];
const fin = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const r10 = (v) => Math.round(v * 10) / 10;

/**
 * json: the parsed file. Returns { grid, width, height, walls, doors, image: { buf, ext } | null } (pixels), or throws with a readable message.
 * maxWalls: a safety cap.
 */
export function parseUvtt(json, { maxWalls = 4000 } = {}) { // 4000: what a scene keeps (server/index.js cleanWalls)
  if (!json || typeof json !== 'object') throw new Error('Not a Universal VTT file');
  const res = json.resolution ?? {};
  const ppg = fin(res.pixels_per_grid);
  if (!ppg || ppg < 10 || ppg > 500) throw new Error('Not a Universal VTT file (no valid "pixels_per_grid")');
  const ox = fin(res.map_origin?.x) ?? 0, oy = fin(res.map_origin?.y) ?? 0;
  const cellsX = fin(res.map_size?.x), cellsY = fin(res.map_size?.y);
  const px = (p) => { const x = fin(p?.x), y = fin(p?.y); return x == null || y == null ? null : { x: r10((x - ox) * ppg), y: r10((y - oy) * ppg) }; };
  const walls = [];
  const segment = (a, b, door = false, open = false) => {
    if (!a || !b || (a.x === b.x && a.y === b.y) || walls.length >= maxWalls) return;
    const w = makeWall(a.x, a.y, b.x, b.y, { move: true, sight: true }, door); // walls: tangible and opaque
    if (door && open) w[5] = 1;
    walls.push(w);
  };
  for (const key of ['line_of_sight', 'objects_line_of_sight']) {
    for (const line of Array.isArray(json[key]) ? json[key] : []) {
      if (!Array.isArray(line)) continue;
      const pts = line.map(px);
      for (let i = 1; i < pts.length; i++) segment(pts[i - 1], pts[i]);
    }
  }
  let doors = 0;
  for (const p of Array.isArray(json.portals) ? json.portals : []) {
    const [a, b] = Array.isArray(p?.bounds) ? p.bounds.map(px) : [];
    const before = walls.length;
    segment(a, b, true, p?.closed === false);
    if (walls.length > before) doors++;
  }
  let image = null;
  if (typeof json.image === 'string' && json.image.length) {
    const buf = Buffer.from(json.image.replace(/^data:[^,]*,/, ''), 'base64');
    const ext = IMAGE_TYPES.find(([, test]) => test(buf))?.[0];
    if (!ext) throw new Error('The map image in this file is not a PNG, JPEG or WebP');
    image = { buf, ext };
  }
  return { grid: Math.round(ppg), width: cellsX ? Math.round(cellsX * ppg) : 0, height: cellsY ? Math.round(cellsY * ppg) : 0, walls, doors, image };
}
