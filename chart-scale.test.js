const assert = require('node:assert/strict');
const test = require('node:test');
const chartScale = require('./public/chart-scale.js');

const DAY = 24 * 60;
const START = Date.UTC(2026, 11, 1) / 60000;
const TOLERANCE = 1e-8;

function width(scale, interval) {
  return scale.position(interval.end) - scale.position(interval.start);
}

function period(from, to = from) {
  return { start: START + from, end: START + to };
}

test('touching and overlapping periods use a linear axis bounded by their union', () => {
  const periods = [period(60, 80), period(75, 100), period(100, 140), period(125)];
  const scale = chartScale(periods);
  assert.equal(scale.start, START + 60);
  assert.equal(scale.end, START + 140);
  assert.deepEqual(scale.folds, []);
  for (const percent of [0, 25, 50, 75, 100]) {
    assert.equal(scale.position(scale.start + 80 * percent / 100), percent);
  }
});

test('hour-long and multiday gaps occupy only narrow breaks between actual events', () => {
  const periods = [period(50, 110), period(170), period(4 * DAY, 4 * DAY + 120)];
  const scale = chartScale(periods);
  assert.equal(scale.start, periods[0].start);
  assert.equal(scale.end, periods[2].end);
  assert.equal(scale.folds.length, 2);
  for (const [index, fold] of scale.folds.entries()) {
    assert.equal(fold.start, periods[index].end);
    assert.equal(fold.end, periods[index + 1].start);
    assert.ok(width(scale, fold) > 0 && width(scale, fold) <= 3 + TOLERANCE);
  }
  assert.ok(Math.abs(width(scale, periods[2]) - 2 * width(scale, periods[0])) < TOLERANCE);
});

test('all breaks together use at most 12% and every draggable minute round trips', () => {
  const periods = Array.from({ length: 8 }, (_, index) => period(7 * DAY * index, 7 * DAY * index + 120));
  const scale = chartScale(periods);
  assert.equal(scale.folds.length, periods.length - 1);
  const breakWidth = scale.folds.reduce((total, fold) => total + width(scale, fold), 0);
  assert.ok(breakWidth <= 12 + TOLERANCE);
  for (const period of periods) {
    for (let minute = period.start; minute < period.end; minute++) {
      assert.equal(scale.minuteAt(scale.position(minute)), minute);
    }
  }
  assert.equal(scale.minuteAt(100), scale.end - 1);
});

test('a single event stays centered on its minute, including coincident events', () => {
  const event = period(217);
  for (const periods of [[event], [event, event]]) {
    const scale = chartScale(periods);
    assert.equal(scale.start, event.start);
    assert.equal(scale.end, event.end);
    assert.deepEqual(scale.folds, []);
    assert.equal(scale.position(event.start), 50);
    for (const percent of [0, 50, 100]) assert.equal(scale.minuteAt(percent), event.start);
  }
});

test('a timeline of distinct point events keeps every event visible in chronological order', () => {
  const periods = [period(0), period(60), period(61), period(30 * DAY)];
  const scale = chartScale(periods);
  const positions = periods.map(event => scale.position(event.start));
  assert.equal(positions[0], 0);
  assert.ok(Math.abs(positions.at(-1) - 100) < TOLERANCE);
  for (let i = 1; i < positions.length; i++) assert.ok(positions[i] > positions[i - 1]);
});

test('a minute between wide draggable windows never expands into a visible blank band', () => {
  const scale = chartScale([period(0, DAY), period(DAY + 1, 3 * DAY)]);
  assert.ok(scale.position(START + DAY + 1) - scale.position(START + DAY) < 0.05);
});
