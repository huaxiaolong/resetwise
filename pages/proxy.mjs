export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/') || pathname === '/reset-announcements.json') {
      return env.API.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
