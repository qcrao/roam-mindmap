import test from 'node:test';
import assert from 'node:assert/strict';
import { renderInline, isPlain, isComplex, plainText } from '../src/render.js';

test('plain detection', () => {
  assert.equal(isPlain('普通文字 hello 123'), true);
  assert.equal(isPlain('有 [[链接]]'), false);
  assert.equal(isPlain('a #tag'), false);
});

test('complex detection, TODO is not complex', () => {
  assert.equal(isComplex('{{[[TODO]]}} 买菜'), false);
  assert.equal(isComplex('{{embed: ((abc))}}'), true);
  assert.equal(isComplex('![](http://x/y.png)'), true);
  assert.equal(isComplex('$$x^2$$'), true);
});

test('escapes html', () => {
  assert.equal(renderInline('<b>x</b> & "y"'), '&lt;b&gt;x&lt;/b&gt; &amp; &quot;y&quot;');
});

test('page refs incl. nested, tags', () => {
  const h = renderInline('看 [[A [[B]]]] 和 #tag 以及 #[[多 词]]');
  assert.match(h, /rm-page-ref--link">A \[\[B\]\]</);
  assert.match(h, /rm-page-ref--tag">#tag</);
  assert.match(h, /rm-page-ref--tag">#多 词</);
  assert.equal(renderInline('a#b'), 'a#b', 'hash inside word is not a tag');
});

test('formatting and nesting', () => {
  assert.equal(renderInline('**粗 __斜__**'), '<strong class="rm-bold">粗 <em class="rm-italics">斜</em></strong>');
  assert.match(renderInline('^^亮^^ ~~删~~ `c**d`'), /rm-highlight">亮<.*rm-strikethrough">删<.*<code>c\*\*d<\/code>/);
  assert.equal(renderInline('**未闭合'), '**未闭合');
});

test('block refs resolve with depth limit', () => {
  const refs = { abcdefghi: '被引用 ((abcdefghi))' };
  const h = renderInline('见 ((abcdefghi))', (u) => refs[u]);
  assert.match(h, /rm-block-ref/);
  assert.ok(h.split('rm-block-ref').length - 1 === 3, 'stops recursing');
  assert.match(renderInline('((zzzzzzzzz))', () => null), /\(\(zzzzzzzzz\)\)/);
});

test('links and todo', () => {
  assert.match(renderInline('[文档](https://a.com) https://b.com/x'), /rm-alias--external">文档<.*rm-alias--external">https:\/\/b.com\/x</);
  assert.match(renderInline('{{[[TODO]]}} 写周报'), /mm-check">☐<\/span> 写周报/);
  assert.match(renderInline('{{DONE}} 完成'), /mm-check mm-done">☑/);
});

test('plainText', () => {
  assert.equal(plainText('[[A]] **b** #c'), 'A b c');
});
