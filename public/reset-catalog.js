(() => {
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

  if (typeof module !== 'undefined' && module.exports) module.exports = upcomingResets;
  else window.ResetwiseUpcomingResets = upcomingResets;
})();
