// Pure-logic tests for web/ai.js (chat helpers, markdown, compaction, diff rows). Run: node tools/aitest.js
'use strict';
const assert = require('assert');
const path = require('path');

const root = path.join(__dirname, '..', 'web');
// ai.js is a UMD closed over `window`; a stub global is enough for the pure helpers
global.window = {};
global.window.LineDiff = require(path.join(root, 'linediff.js'));
require(path.join(root, 'ai.js'));
const AI = global.window.AISidebar;
assert.ok(AI && AI.__test, 'AISidebar.__test missing');
const { parseMarkdown, parseInline, extractCode, compactMessages, estimateTokens, diffRows, selectionLabel, pickFence } = AI.__test;

let n = 0;
const t = (name, fn) => { fn(); n++; };

t('estimateTokens: ~4 chars per token with 10% margin', () => {
  assert.strictEqual(estimateTokens(''), 0);
  assert.strictEqual(estimateTokens('abcd'), 2);            // ceil(4/4*1.1)
  assert.strictEqual(estimateTokens('a'.repeat(100)), 28);  // ceil(25*1.1)
  assert.strictEqual(estimateTokens(null), 0);
});

t('parseMarkdown: headings, paragraphs, lists, code fences', () => {
  const md = '# Title\n\nIntro **bold**.\n\n- one\n- two\n\n1. first\n2. second\n\n```js\nconst a = 1;\n```\nTail';
  const frags = parseMarkdown(md);
  assert.deepStrictEqual(frags.map((f) => f.type),
    ['heading', 'paragraph', 'list', 'list', 'code', 'paragraph']);
  assert.strictEqual(frags[0].level, 1);
  assert.strictEqual(frags[0].text, 'Title');
  assert.strictEqual(frags[2].ordered, false);
  assert.deepStrictEqual(frags[2].items, ['one', 'two']);
  assert.strictEqual(frags[3].ordered, true);
  assert.strictEqual(frags[4].lang, 'js');
  assert.strictEqual(frags[4].content, 'const a = 1;');
});

t('parseMarkdown: blockquote, hr, unterminated fence, empty input', () => {
  const q = parseMarkdown('> quoted\n> more\n\n---\n');
  assert.deepStrictEqual(q.map((f) => f.type), ['quote', 'hr']);
  assert.strictEqual(q[0].text, 'quoted\nmore');
  const open = parseMarkdown('```\nstill code');
  assert.deepStrictEqual(open, [{ type: 'code', lang: '', content: 'still code' }]);
  assert.deepStrictEqual(parseMarkdown(''), []);
});

t('parseMarkdown: CRLF normalised', () => {
  const f = parseMarkdown('# A\r\n\r\ntext\r\n');
  assert.strictEqual(f[0].text, 'A');
  assert.strictEqual(f[1].text, 'text');
});

t('parseInline: strong, em, code, link, plain text', () => {
  const toks = parseInline('a **b** _c_ `d` [e](https://x.y) f');
  assert.deepStrictEqual(toks.map((x) => x.type), ['text', 'strong', 'text', 'em', 'text', 'code', 'text', 'link', 'text']);
  assert.strictEqual(toks[1].text, 'b');
  assert.strictEqual(toks[3].text, 'c');
  assert.strictEqual(toks[5].text, 'd');
  assert.strictEqual(toks[7].text, 'e');
  assert.strictEqual(toks[7].href, 'https://x.y');
  assert.strictEqual(toks[8].text, ' f');
});

t('parseInline: unmatched markers stay text', () => {
  const toks = parseInline('2 * 3 and a_b');
  assert.strictEqual(toks.map((x) => x.type).join(','), 'text');
});

t('pickFence: stays at 3 unless the code has longer runs', () => {
  assert.strictEqual(pickFence('a = 1'), '```');
  assert.strictEqual(pickFence('x = "```"'), '````');
  assert.strictEqual(pickFence('x = "`````"'), '``````');
});

t('parseMarkdown: a longer fence keeps inner 3-backtick lines', () => {
  const frags = parseMarkdown('````markdown\n```js\nx\n```\n````');
  assert.deepStrictEqual(frags, [{ type: 'code', lang: 'markdown', content: '```js\nx\n```' }]);
});

t('extractCode: longer fences close on a matching run', () => {
  const md = 'text\n`````js\nconst s = "```";\n`````\nafter';
  assert.strictEqual(extractCode(md), 'const s = "```";');
});

t('extractCode: first fence only, trailing newline trimmed', () => {
  assert.strictEqual(extractCode('see\n```py\nprint(1)\n```\nafter'), 'print(1)');
  assert.strictEqual(extractCode('no code here'), null);
  assert.strictEqual(extractCode('```\n\n```'), '');
});

t('compactMessages: keeps the newest 3 turns and summarizes the rest', () => {
  const msgs = [];
  for (let i = 0; i < 10; i++) msgs.push({ role: i % 2 ? 'assistant' : 'user', content: `message ${i} ` + 'x'.repeat(400) });
  const res = compactMessages(msgs, 3, 500);
  assert.strictEqual(res.compacted, 4);
  assert.strictEqual(res.messages.length, 7);
  assert.strictEqual(res.messages[0].role, 'system');
  assert.ok(res.messages[0].compacted);
  assert.ok(res.messages[0].content.includes('4 messages'));
  assert.ok(res.messages[0].content.length <= 700);
  assert.strictEqual(res.messages[1].content, msgs[4].content);
  assert.deepStrictEqual(compactMessages(msgs.slice(0, 4), 3), { messages: msgs.slice(0, 4), compacted: 0, summary: '' });
});

t('compactMessages: never mutates its input', () => {
  const msgs = Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: `m${i}` }));
  const copy = JSON.parse(JSON.stringify(msgs));
  compactMessages(msgs);
  assert.deepStrictEqual(msgs, copy);
});

t('diffRows: unified context / delete / add rows', () => {
  const rows = diffRows('a\nb\nc', 'a\nB\nc');
  assert.deepStrictEqual(rows.map((r) => r.kind), ['ctx', 'del', 'add', 'ctx']);
  assert.deepStrictEqual(rows.map((r) => r.text), ['a', 'b', 'B', 'c']);
});

t('diffRows: pure add, pure delete, no change', () => {
  assert.deepStrictEqual(diffRows('a', 'a\nb').map((r) => r.kind), ['ctx', 'add']);
  assert.deepStrictEqual(diffRows('a\nb', 'a').map((r) => r.kind), ['ctx', 'del']);
  const same = diffRows('a\nb', 'a\nb');
  assert.deepStrictEqual(same.map((r) => r.kind), ['ctx', 'ctx']);
});

t('diffRows: replacement at the top and bottom', () => {
  assert.deepStrictEqual(diffRows('x\ny', 'z\ny').map((r) => r.kind), ['del', 'add', 'ctx']);
  assert.deepStrictEqual(diffRows('x\ny', 'x\nz').map((r) => r.kind), ['ctx', 'del', 'add']);
});

t('diffRows: empty selection becomes pure additions', () => {
  const rows = diffRows('', 'new line');
  assert.deepStrictEqual(rows.map((r) => r.kind), ['del', 'add']);
  assert.strictEqual(rows[1].text, 'new line');
});

t('selectionLabel: basename with 1-based inclusive line range', () => {
  assert.strictEqual(selectionLabel({ path: '/a/b.rs', startLine: 3, endLine: 7 }), 'b.rs:4-8');
  assert.strictEqual(selectionLabel({ name: 'x.js', startLine: 0, endLine: 0 }), 'x.js:1-1');
  assert.strictEqual(selectionLabel({ startLine: 1, endLine: 1 }), 'selection:2-2');
  assert.strictEqual(selectionLabel({ path: 'C:/src/a.js', startLine: 0, endLine: 2 }), 'a.js:1-3');
});

console.log(`aitest: ${n} groups passed`);
