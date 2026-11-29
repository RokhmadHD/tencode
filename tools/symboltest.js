// Hermetic tests for Lang.symbols() in web/lang.js. Run: node tools/symboltest.js
'use strict';
const assert = require('assert');
const Lang = require('../web/lang.js');

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error('FAIL ' + name + '\n' + (e && e.stack || e)); process.exit(1); } };

// Helper to compare arrays of objects
const deepSort = (arr) => arr.map(s => JSON.stringify(s)).sort();

t('Lang.symbols exists and is a function', () => {
  assert.strictEqual(typeof Lang.symbols, 'function');
});

t('unknown langId returns empty array', () => {
  assert.deepStrictEqual(Lang.symbols('fn foo() {}', 'unknown'), []);
  assert.deepStrictEqual(Lang.symbols('', 'nope'), []);
});

t('empty input returns empty array', () => {
  assert.deepStrictEqual(Lang.symbols('', 'rust'), []);
  assert.deepStrictEqual(Lang.symbols('', 'javascript'), []);
  assert.deepStrictEqual(Lang.symbols('', 'python'), []);
  assert.deepStrictEqual(Lang.symbols('', 'go'), []);
  assert.deepStrictEqual(Lang.symbols('', 'markdown'), []);
});

/* ===== Rust parser ===== */
t('Rust: fn, struct, enum, impl, trait, const, static', () => {
  const code = `
fn main() {}
pub fn foo() {}
struct Point { x: i32 }
enum Color { Red, Green }
impl Point {}
trait Draw {}
const MAX: i32 = 100;
static GREETING: &str = "hi";
`;
  const syms = Lang.symbols(code, 'rust');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'main', line: 1, col: 0 },
    { kind: 'function', name: 'foo', line: 2, col: 0 },
    { kind: 'struct', name: 'Point', line: 3, col: 0 },
    { kind: 'enum', name: 'Color', line: 4, col: 0 },
    { kind: 'impl', name: 'Point', line: 5, col: 0 },
    { kind: 'trait', name: 'Draw', line: 6, col: 0 },
    { kind: 'constant', name: 'MAX', line: 7, col: 0 },
    { kind: 'constant', name: 'GREETING', line: 8, col: 0 },
  ]);
});

t('Rust: ignores declarations in comments', () => {
  const code = `
// fn fake() {}
fn real() {}
/* struct Fake {} */
struct Real {}
`;
  const syms = Lang.symbols(code, 'rust');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'real', line: 2, col: 0 },
    { kind: 'struct', name: 'Real', line: 4, col: 0 },
  ]);
});

t('Rust: ignores declarations in strings', () => {
  const code = `
fn real() {}
let s = "struct Fake {}";
`;
  const syms = Lang.symbols(code, 'rust');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'real', line: 1, col: 0 },
  ]);
});

/* ===== JavaScript/TypeScript parser ===== */
t('JS: function, class, const, let, var', () => {
  const code = `
function hello() {}
class Person {}
const x = 1;
let y = 2;
var z = 3;
`;
  const syms = Lang.symbols(code, 'javascript');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'hello', line: 1, col: 0 },
    { kind: 'class', name: 'Person', line: 2, col: 0 },
    { kind: 'constant', name: 'x', line: 3, col: 0 },
    { kind: 'variable', name: 'y', line: 4, col: 0 },
    { kind: 'variable', name: 'z', line: 5, col: 0 },
  ]);
});

t('JS: arrow functions', () => {
  const code = `
const add = (a, b) => a + b;
const greet = name => \`Hello \${name}\`;
let mul = (x, y) => x * y;
var sub = (a, b) => a - b;
const obj = { method: () => {} };
const noArrow = 42;
`;
  const syms = Lang.symbols(code, 'javascript');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'add', line: 1, col: 0 },
    { kind: 'function', name: 'greet', line: 2, col: 0 },
    { kind: 'function', name: 'mul', line: 3, col: 0 },
    { kind: 'function', name: 'sub', line: 4, col: 0 },
    { kind: 'constant', name: 'obj', line: 5, col: 0 },
    { kind: 'constant', name: 'noArrow', line: 6, col: 0 },
  ]);
});

t('JS: ignores declarations in comments', () => {
  const code = `
// function fake() {}
function real() {}
/* class Fake {} */
class Real {}
`;
  const syms = Lang.symbols(code, 'javascript');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'real', line: 2, col: 0 },
    { kind: 'class', name: 'Real', line: 4, col: 0 },
  ]);
});

t('JS: ignores declarations in strings', () => {
  const code = `
function real() {}
const s = "function fake() {}";
const t = 'class Fake {}';
const u = \`function fake2() {}\`;
`;
  const syms = Lang.symbols(code, 'javascript');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'real', line: 1, col: 0 },
    { kind: 'constant', name: 's', line: 2, col: 0 },
    { kind: 'constant', name: 't', line: 3, col: 0 },
    { kind: 'constant', name: 'u', line: 4, col: 0 },
  ]);
});

t('TS: uses same parser as JS', () => {
  const code = `
function hello(): void {}
class Person {}
const x: number = 1;
`;
  const syms = Lang.symbols(code, 'typescript');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'hello', line: 1, col: 0 },
    { kind: 'class', name: 'Person', line: 2, col: 0 },
    { kind: 'constant', name: 'x', line: 3, col: 0 },
  ]);
});

/* ===== Python parser ===== */
t('Python: def, class', () => {
  const code = `def hello():
    pass

class Person:
    def __init__(self):
        pass
`;
  const syms = Lang.symbols(code, 'python');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'hello', line: 0, col: 0 },
    { kind: 'class', name: 'Person', line: 3, col: 0 },
    { kind: 'function', name: '__init__', line: 4, col: 4 },
  ]);
});

t('Python: ignores declarations in comments', () => {
  const code = `
# def fake():
def real():
    pass
`;
  const syms = Lang.symbols(code, 'python');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'real', line: 2, col: 0 },
  ]);
});

t('Python: ignores declarations in strings', () => {
  const code = `
def real():
    pass
s = "def fake():"
t = '''class Fake:'''
`;
  const syms = Lang.symbols(code, 'python');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'real', line: 1, col: 0 },
  ]);
});

/* ===== Go parser ===== */
t('Go: func, method, type struct/interface, const', () => {
  const code = `
package main

func main() {}
func (p *Point) Move() {}
type Point struct {}
type Reader interface {}
const MaxSize = 100
`;
  const syms = Lang.symbols(code, 'go');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'main', line: 3, col: 0 },
    { kind: 'method', name: 'Move', line: 4, col: 0 },
    { kind: 'struct', name: 'Point', line: 5, col: 0 },
    { kind: 'interface', name: 'Reader', line: 6, col: 0 },
    { kind: 'constant', name: 'MaxSize', line: 7, col: 0 },
  ]);
});

t('Go: ignores declarations in comments', () => {
  const code = `
// func fake() {}
func real() {}
/* type Fake struct {} */
type Real struct {}
`;
  const syms = Lang.symbols(code, 'go');
  assert.deepStrictEqual(syms, [
    { kind: 'function', name: 'real', line: 2, col: 0 },
    { kind: 'struct', name: 'Real', line: 4, col: 0 },
  ]);
});

/* ===== Markdown parser ===== */
t('Markdown: headings with levels', () => {
  const code = `
# Title
## Section
### Subsection
#### Deep
##### Deeper
###### Deepest
`;
  const syms = Lang.symbols(code, 'markdown');
  assert.deepStrictEqual(syms, [
    { kind: 'heading', name: 'Title', line: 1, col: 0, level: 1 },
    { kind: 'heading', name: 'Section', line: 2, col: 0, level: 2 },
    { kind: 'heading', name: 'Subsection', line: 3, col: 0, level: 3 },
    { kind: 'heading', name: 'Deep', line: 4, col: 0, level: 4 },
    { kind: 'heading', name: 'Deeper', line: 5, col: 0, level: 5 },
    { kind: 'heading', name: 'Deepest', line: 6, col: 0, level: 6 },
  ]);
});

t('Markdown: ignores non-headings', () => {
  const code = `
Paragraph text
- list item
**bold** text
`;
  const syms = Lang.symbols(code, 'markdown');
  assert.deepStrictEqual(syms, []);
});

t('Markdown: handles indented headings', () => {
  const code = `  ## Indented Heading`;
  const syms = Lang.symbols(code, 'markdown');
  assert.deepStrictEqual(syms, [
    { kind: 'heading', name: 'Indented Heading', line: 0, col: 2, level: 2 },
  ]);
});

console.log('symboltest: ' + n + ' checks passed');
