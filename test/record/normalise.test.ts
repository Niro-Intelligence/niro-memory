/**
 * Tests for: record/normalise
 * Type: Unit
 * Covers:
 *   - the canonical form for each language in design 7.2
 *   - generics erased, parameter types reduced, whitespace removed
 *   - `#` folded to `.`, `::` deliberately preserved
 *   - symbol_key derivation and leaf extraction
 * Known gaps:
 *   - case folding for case-insensitive languages, deliberately not implemented (design open question 6)
 * Added: 2026-08-15
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPlausibleSymbol, leafOf, normaliseSymbol } from '../../src/record/normalise.ts';

test('normalise: two sessions writing the same method produce the same string', () => {
  // An agent writes `OrderService#retryPayment` in March and another writes
  // `OrderService . retryPayment ( java.lang.String )` in September. If those two do not
  // normalise to one string, the September lookup silently finds nothing and the record
  // may as well not exist. This is the single reason this module exists.
  const a = normaliseSymbol('com.foo.OrderService#retryPayment(java.lang.String)');
  const b = normaliseSymbol('com.foo.OrderService . retryPayment ( String )');
  assert.equal(a.symbol, b.symbol);
  assert.equal(a.symbol, 'com.foo.OrderService.retryPayment(String)');
});

test('normalise: generic arguments are erased so List<String> matches List', () => {
  // Someone changes `List<String>` to `List<CharSequence>` in a signature. The method is the
  // same method, so the record must stay attached rather than reporting the symbol gone.
  assert.equal(normaliseSymbol('Foo.bar(List<String>,Map<String,Integer>)').symbol, 'Foo.bar(List,Map)');
});

test('normalise: parameter types keep array and varargs suffixes', () => {
  // `bar(String)` and `bar(String[])` are different overloads. Losing the suffix would merge
  // two records that describe different methods.
  assert.equal(normaliseSymbol('Foo.bar(com.foo.Bar[])').symbol, 'Foo.bar(Bar[])');
  assert.equal(normaliseSymbol('Foo.bar(String...)').symbol, 'Foo.bar(String...)');
});

test('normalise: Rust keeps :: while Ruby-style # becomes a dot', () => {
  // The language cannot be inferred from the string alone. `#` is unambiguous because no
  // language in the canonical table uses it, so folding it is safe. `::` is meaningful in
  // Rust, so touching it would corrupt every Rust anchor.
  assert.equal(normaliseSymbol('crate::module::Type::method()').symbol, 'crate::module::Type::method()');
  assert.equal(normaliseSymbol('Module::Class#method(String)').symbol, 'Module::Class.method(String)');
});

test('normalise: a TypeScript module path survives intact', () => {
  // Languages without packages use `path::Symbol`. The path half contains dots (`order.ts`)
  // and must not be mistaken for a package separator when finding the leaf.
  const r = normaliseSymbol('src/services/order.ts::OrderService.retryPayment()');
  assert.equal(r.symbol, 'src/services/order.ts::OrderService.retryPayment()');
  assert.equal(r.leaf, 'retryPayment');
});

test('normalise: a class or constant has no parentheses and is its own key', () => {
  // Not everything anchored is callable. A record about a class must not gain empty
  // parentheses, which would make it a different string from what a later lookup writes.
  const r = normaliseSymbol('com.foo.OrderService');
  assert.equal(r.symbol, 'com.foo.OrderService');
  assert.equal(r.symbol_key, 'com.foo.OrderService');
  assert.equal(r.leaf, 'OrderService');
});

test('normalise: symbol_key drops the parameter list so a changed signature still matches', () => {
  // Someone adds a parameter. Step two of the fallback in design 7.5 relies on the key
  // matching, which is what turns "symbol gone" into "signature changed".
  const before = normaliseSymbol('com.example.ParseCoordinator.parseChangedFiles(BuildContext)');
  const after = normaliseSymbol('com.example.ParseCoordinator.parseChangedFiles(BuildContext,Set)');
  assert.notEqual(before.symbol, after.symbol);
  assert.equal(before.symbol_key, after.symbol_key);
});

test('normalise: an empty parameter list is preserved as ()', () => {
  assert.equal(normaliseSymbol('aio.pipeline.Coordinator.parse( )').symbol, 'aio.pipeline.Coordinator.parse()');
});

test('leafOf: finds the final identifier through packages, modules and scopes', () => {
  assert.equal(leafOf('github.com/n/aio/pipeline.Coordinator.ParseChanged'), 'ParseChanged');
  assert.equal(leafOf('crate::module::Type::method'), 'method');
  assert.equal(leafOf('single'), 'single');
});

test('isPlausibleSymbol: rejects strings that cannot be a symbol', () => {
  // A shape check only. It cannot know whether the symbol exists; that is checked against
  // the file. Its job is to stop obviously broken input reaching the store.
  assert.equal(isPlausibleSymbol('com.foo.Bar.baz(String)'), true);
  assert.equal(isPlausibleSymbol('a method with spaces'), false);
  assert.equal(isPlausibleSymbol(''), false);
});
