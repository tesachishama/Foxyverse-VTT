// inline(): **bold** and [type formula|label] roll buttons, as in spell descriptions. Minimal fake DOM (lib.js builds with h()).
import test from 'node:test';
import assert from 'node:assert/strict';

const node = (tag) => ({ tag, nodeType: 1, className: '', attrs: {}, kids: [], on: {},
  setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, f) { this.on[k] = f; }, append(...k) { this.kids.push(...k); } });
globalThis.document = { createElement: node, createTextNode: (text) => ({ nodeType: 3, text }) };
globalThis.localStorage = { getItem: () => null, setItem() {} };
const { inline, setKnownRollTypes } = await import('../public/lib.js');
setKnownRollTypes({ stats: [{ id: 'str', aliases: ['for'] }], rollTypes: [{ id: 'pdmg', aliases: [] }], quickRolls: [] });
const text = (n) => (typeof n === 'string' ? n : n.kids.map((k) => (k.nodeType === 3 ? k.text : text(k))).join(''));

test('inline renders a spell description: text, **bold** and two roll buttons that send their command', () => {
  const effect = 'Frappe la cible : **brûlure**\n[pdmg 2d30 | physique] puis [for +2|Résister] ; [zzz 1] reste du texte.';
  const rolled = [];
  const out = inline(effect, (c) => rolled.push(c));
  const buttons = out.filter((n) => n.tag === 'button');
  assert.equal(buttons.length, 2);
  assert.deepEqual(buttons.map(text), ['physique', 'Résister']);
  assert.equal(out.find((n) => n.tag === 'strong') && text(out.find((n) => n.tag === 'strong')), 'brûlure');
  assert.equal(out[0], 'Frappe la cible : ');
  assert.ok(out.some((n) => typeof n === 'string' && n.startsWith('\n')), 'line breaks are kept (shown with pre-wrap)');
  assert.ok(out.some((n) => typeof n === 'string' && n.includes('[zzz 1]')), 'an unknown roll type stays plain text');
  buttons.forEach((b) => b.on.click());
  assert.deepEqual(rolled, ['/pdmg 2d30|physique', '/for +2|Résister']);
  assert.equal(buttons[0].attrs.type, 'button');
});

test('ROADMAP 4 §2.7: *italic*, **bold**, __underline__ (nested too); formulas keep their "*"', async () => {
  const { markdown } = await import('../public/lib.js');
  const tags = (out) => out.filter((n) => typeof n !== 'string').map((n) => n.tag);
  assert.deepEqual(tags(inline('a *b* c **d** e __f__', () => {})), ['em', 'strong', 'u']);
  const nested = inline('**bold *and italic* too**', () => {}).find((n) => n.tag === 'strong');
  assert.ok(nested && nested.kids.some((k) => k.tag === 'em'));
  assert.deepEqual(tags(inline('2*3 + 4*5', () => {})), []);                       // multiplications
  assert.deepEqual(tags(inline('[fingers]*2 ou [arms]*2', () => {})), []);         // slot expressions
  assert.deepEqual(inline('/pdmg 2*3 *x*', () => {}), ['/pdmg 2*3 *x*']);          // a command stays plain
  const btn = inline('[pdmg 2*3*4 | *coup*]', () => {}).find((n) => n.tag === 'button');
  assert.equal(text(btn), '*coup*');                                               // inside a roll button: as typed
  assert.equal(btn.attrs.title, '/pdmg 2*3*4|*coup*');
  assert.deepEqual(tags(inline('snake_case_name and a__b__c', () => {})), []);    // no underline inside words
  // blocks: headings, bullet and numbered lists (numbering keeps its start)
  const md = markdown('# T\n- a\n- b\n3. c\n4. d\ntext', () => {});
  assert.deepEqual(md.kids.map((k) => k.tag), ['h4', 'ul', 'ol', 'p']);
  assert.equal(md.kids[2].attrs.start, '3');
});

test('pass 5 §1.13: ***bold and italic***; **_x_**, *__x__* and formulas break nothing', () => {
  const shape = (n) => (typeof n === 'string' ? n : `<${n.tag}>${n.kids.map((k) => (k.nodeType === 3 ? k.text : shape(k))).join('')}</${n.tag}>`);
  const r = (s) => inline(s, () => {}).map(shape).join('');
  assert.equal(r('a ***both*** b'), 'a <strong><em>both</em></strong> b');
  assert.equal(r('***x***'), '<strong><em>x</em></strong>');
  assert.equal(r('**bold *and italic***'), '<strong>bold <em>and italic</em></strong>');
  assert.equal(r('**_x_**'), '<strong>_x_</strong>');                 // "_" is no mark here: kept as typed, bold all the same
  assert.equal(r('*__x__*'), '<em><u>x</u></em>');
  assert.equal(r('__*x*__'), '<u><em>x</em></u>');
  assert.equal(r('2*3*4'), '2*3*4');
  assert.equal(r('[fingers]*2'), '[fingers]*2');
  assert.equal(r('2***3***4'), '2***3***4');
  assert.equal(r('**a** and *b* and ***c***'), '<strong>a</strong> and <em>b</em> and <strong><em>c</em></strong>');
  assert.equal(r('*** not marks ***'), '*** not marks ***');
});
