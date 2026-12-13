// The window includes the first active contact tick. Refined impacts count
// even when the ball has already moved away by the end of the tick.
(() => {
  function measure() {
    const distances = [];
    let touches = 0, entries = 0;
    return {
      add(distance, hit, entered) {
        if (distances.length === 90 || (!distances.length && !hit)) return;
        distances.push(distance);
        if (hit) touches++;
        if (entered || distances.length === 1) entries++;
      },
      get size() { return distances.length; },
      values() {
        const d = distances.slice().sort((a,b) => a-b), n = d.length;
        if (!n) return null;
        return { median: (d[Math.floor((n-1)/2)] + d[Math.floor(n/2)])/2,
          maximum: d[n-1], share: touches/n, frequency: entries*60/n, entries, touches };
      }
    };
  }
  const lab = { measure, restitution: [0.3,0.5,0.7], separation: [45.5,47,48] };
  if (typeof module !== 'undefined') module.exports = lab;
  else window.DribbleLab = lab;
})();
