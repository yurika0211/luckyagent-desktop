import test from 'node:test';
import assert from 'node:assert/strict';
import { clampDim, fitWithin, parseFont, parseOpacity, DEFAULT_OPACITY, DEFAULT_DIM, MAX_DIM } from './appearance.ts';

test('dim follows the Android range: 0–70, default 12', () => {
  assert.equal(clampDim(undefined), DEFAULT_DIM);
  assert.equal(clampDim('abc'), DEFAULT_DIM);
  assert.equal(clampDim('30'), 30);
  assert.equal(clampDim(-5), 0);
  assert.equal(clampDim(90), MAX_DIM);
  assert.equal(clampDim(0), 0);
});

test('images shrink to the longest edge and never grow', () => {
  assert.deepEqual(fitWithin(4000, 3000, 1920), { width: 1920, height: 1440 });
  assert.deepEqual(fitWithin(1000, 4000, 256), { width: 64, height: 256 });
  assert.deepEqual(fitWithin(200, 100, 256), { width: 200, height: 100 });
});

test('font defaults to serif like Android; only "sans" switches', () => {
  assert.equal(parseFont(''), 'serif');
  assert.equal(parseFont('garbage'), 'serif');
  assert.equal(parseFont('sans'), 'sans');
});

test('opacity uses Android defaults and clamps stored values', () => {
  assert.deepEqual(parseOpacity(''), DEFAULT_OPACITY);
  assert.deepEqual(parseOpacity('not json'), DEFAULT_OPACITY);
  const got = parseOpacity('{"chrome":30,"card":150,"drawer":-4,"bubble":"x"}');
  assert.equal(got.chrome, 30);
  assert.equal(got.card, 100);
  assert.equal(got.drawer, 0);
  assert.equal(got.bubble, DEFAULT_OPACITY.bubble);
  assert.equal(got.composer, DEFAULT_OPACITY.composer);
});
