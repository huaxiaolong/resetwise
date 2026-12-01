(() => {
  'use strict';

  // Periods are sorted by start and include every draggable range shown on the chart.
  function chartScale(periods) {
    const start = periods[0].start;
    let end = start;
    const folds = [];
    for (const period of periods) {
      if (period.start > end) folds.push({ start: end, end: period.start });
      end = Math.max(end, period.end);
    }
    if (start === end) return { start, end, folds, position: () => 50, minuteAt: () => start };

    const gapMinutes = folds.reduce((total, fold) => total + (fold.end - fold.start), 0);
    const unfoldedMinutes = end - start - gapMinutes;
    // Reserve a separator per gap. With only point events, space them by event order.
    const breakMinutes = unfoldedMinutes && folds.length
      ? unfoldedMinutes * Math.min(0.03, 0.12 / folds.length) : 1;
    let length = unfoldedMinutes;
    for (const fold of folds) {
      const duration = fold.end - fold.start;
      const visible = Math.min(duration, breakMinutes);
      fold.saved = duration - visible;
      length += visible;
    }
    function position(at) {
      let offset = at - start;
      for (const fold of folds) {
        if (at <= fold.start) break;
        offset -= fold.saved * Math.min(1, (at - fold.start) / (fold.end - fold.start));
      }
      return offset * 100 / length;
    }
    function minuteAt(percent) {
      let low = start;
      let high = end - 1;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (position(mid + 0.5) < percent) low = mid + 1;
        else high = mid;
      }
      return low;
    }
    return { start, end, folds: folds.filter(fold => fold.saved > 0), position, minuteAt };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = chartScale;
  else window.ResetwiseChartScale = chartScale;
})();
