'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { heightAt } = require('../src/terrain');

const GRID2 = { cols: 2, rows: 2, size: 10, heights: [0, 10, 20, 30] };

test('heightAt returns 0 without a terrain grid', () => {
  assert.equal(heightAt(null, 0, 0), 0);
  assert.equal(heightAt({ heights: null }, 0, 0), 0);
  assert.equal(heightAt({ cols: 1, rows: 1, heights: [5] }, 0, 0), 0);
});

test('heightAt samples the corners of the grid', () => {
  assert.equal(heightAt(GRID2, -5, -5), 0);
  assert.equal(heightAt(GRID2, 5, -5), 10);
  assert.equal(heightAt(GRID2, -5, 5), 20);
  assert.equal(heightAt(GRID2, 5, 5), 30);
});

test('heightAt interpolates between samples', () => {
  assert.equal(heightAt(GRID2, 0, 0), 15);
  assert.equal(heightAt(GRID2, 0, -5), 5);   // halfway between the two -Z corners
});

test('heightAt clamps outside the arena', () => {
  assert.equal(heightAt(GRID2, -100, -100), 0);
  assert.equal(heightAt(GRID2, 100, 100), 30);
});

test('heightAt honours terrain rotation', () => {
  assert.equal(heightAt({ ...GRID2, rot: 90 }, 0, 4), 19);
});

test('heightAt falls back to size 150 and treats gaps as 0', () => {
  const t = { cols: 2, rows: 2, heights: [null, 10, 20, 30] };
  assert.equal(heightAt(t, -75, -75), 0);
  assert.equal(heightAt(t, 75, 75), 30);
});
