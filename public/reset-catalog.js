(() => {
  function validCatalog(rows) {
    return Array.isArray(rows) && rows.every(row => row && typeof row.id === 'string'
      && /^https:\/\/x\.com\/thsottiaux\/status\/\d+$/.test(row.sourceUrl)
      && ['scheduled', 'withdrawn'].includes(row.status)
      && Number.isFinite(Date.parse(row.postedAt)) && Number.isFinite(Date.parse(row.resetAt)));
  }

  async function fetchCatalog(origin = '') {
    const url = origin + '/reset-announcements.json';
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('Cannot load reset announcements');
    const catalog = await response.json();
    if (!validCatalog(catalog) || !catalog.length) throw new Error('Invalid reset announcements');
    return catalog;
  }

  function upcomingResets(catalog, snapshot) {
    const latest = new Map();
    for (const notice of catalog) {
      const published = Date.parse(notice.postedAt);
      if (Math.floor(published / 60_000) <= snapshot && published >= (latest.get(notice.id)?.published ?? -Infinity)) {
        latest.set(notice.id, { notice, published });
      }
    }
    const byMinute = new Map();
    for (const { notice: { id, resetAt, status } } of latest.values()) {
      const at = Date.parse(resetAt) / 60_000;
      if (status === 'scheduled' && snapshot <= at && !byMinute.has(at)) {
        byMinute.set(at, { at, announcementId: id });
      }
    }
    return [...byMinute.values()].sort((left, right) => left.at - right.at);
  }

  upcomingResets.validCatalog = validCatalog;
  upcomingResets.load = fetchCatalog;

  if (typeof module !== 'undefined' && module.exports) module.exports = upcomingResets;
  else window.ResetwiseUpcomingResets = upcomingResets;
})();
