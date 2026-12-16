// Sheet lists (ROADMAP 3 §2.6). Pure (no DOM): the page and the tests share it.
import { sheetKind } from './creatures.js';

/** A player character: at least one player slot has the edit right on the sheet (same rule as the server's "player's token"). */
export const isPC = (actor) => Object.values(actor?.perms ?? {}).includes('edit');
/**
 * The GM's sheet list in three automatic sections (0.6.6): player characters, the others (NPCs), and the creature models. Each by name.
 * The copies of creatures (one per token on the map) are in none: they open from their token.
 */
export function splitSheets(actors) {
  const byName = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });
  const list = [...(actors ?? [])].sort(byName), of = (k) => list.filter((a) => sheetKind(a) === k);
  return { pcs: of('pc'), npcs: of('npc'), creatures: of('creature') };
}
