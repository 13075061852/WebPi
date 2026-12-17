const siteMedia = (() => {
  'use strict';

  const asTime = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
  const localMovies = new Map();

  // The basic Python preview server lacks byte ranges. Buffer its local file once
  // on demand to allow immediate chapter seeking. Deployed sites stream normally.
  async function prepareSource(url) {
    if (location.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(location.hostname)) return url;
    if (!localMovies.has(url)) {
      localMovies.set(url, fetch(url, { signal: AbortSignal.timeout(12000) }).then(async response => {
        if (!response.ok) throw new Error('Video unavailable');
        return URL.createObjectURL(await response.blob());
      }).catch(error => {
        localMovies.delete(url);
        throw error;
      }));
    }
    return localMovies.get(url);
  }

  return { asTime, prepareSource };
})();
