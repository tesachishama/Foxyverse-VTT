// Pass 5 part C §6.12: images in texts, rendered by markdown() (minimal fake DOM, as in inline.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';

const node = (tag) => ({ tag, nodeType: 1, className: '', attrs: {}, kids: [], on: {},
  setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, f) { this.on[k] = f; }, append(...k) { this.kids.push(...k); } });
globalThis.document = { createElement: node, createTextNode: (text) => ({ nodeType: 3, text }) };
globalThis.localStorage = { getItem: () => null, setItem() {} };
const { markdown, setKnownRollTypes } = await import('../public/lib.js');
setKnownRollTypes({ stats: [], rollTypes: [{ id: 'pdmg', aliases: [] }], quickRolls: [] });

test('6.12 markdown shows an image line from our uploads, and nothing else as an image', () => {
  const src = '/uploads/' + 'b'.repeat(64) + '.webp';
  const md = markdown(`Before\n![The cave](${src})\n![x](https://evil.example/a.png)\n- item`, () => {});
  const imgs = md.kids.filter((k) => k.tag === 'img');
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].attrs.src, src); assert.equal(imgs[0].attrs.alt, 'The cave'); assert.equal(imgs[0].className, 'md-img');
  assert.deepEqual(md.kids.map((k) => k.tag), ['p', 'img', 'p', 'ul']); // the outside link stays a paragraph of text
  const p = md.kids[2]; assert.equal(p.kids.map((k) => (typeof k === 'string' ? k : k.text ?? '')).join(''), '![x](https://evil.example/a.png)');
});
