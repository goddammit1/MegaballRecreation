// Centralized visual theme & custom-asset configuration for Megaball.
// Edit colors, proportions, or drop custom PNG/SVG sprites into prototype/assets/
// and reference them in `assets` below to restyle goals, pitch, players, ball, and HUD!

export const THEMES = {
  stadium: {
    id: 'stadium',
    name: 'Стадион (Эталон)',
    goalStyle: 'metal', // 'metal' | 'wood'

    // Stadium surround & pitch grass (matched to 1080p Megaball stadium reference)
    pitch: {
      backdrop: '#3e7322',
      apronInner: '#82be44',
      apronOuter: '#548e29',
      stripeLight: '#a6df5b',
      stripeDark: '#99d450',
      wearColor: 'rgba(112, 162, 42, 0.24)',
      lineColor: '#ffffff',
      lineShadow: 'rgba(30, 75, 10, 0.16)',
      gkBlueLine: '#0888ff',
      gkBlueFill: 'rgba(8, 136, 255, 0.05)',
      gkRedLine: '#e81e25',
      gkRedFill: 'rgba(232, 30, 37, 0.05)',
      floodlightGlow: 'rgba(255, 252, 210, 0.14)',
      vignetteEdge: 'rgba(10, 35, 5, 0.22)',
      showBenchZone: true
    },

    // Standing 2.5D/3D goal perspective & materials
    goals: {
      // Elevation projection of the standing front crossbar relative to ground posts:
      // Outward X (away from field center) + Upward Y (toward top of screen)
      postHeightX: 44,
      postHeightY: 42,
      // Slight elevation & backward lean of the rear net top bar
      backTopShiftX: 8,
      backTopShiftY: 36,

      outlineColor: '#22262c',
      pipeLight: '#f1f5f9',
      pipeMid: '#cbd5e1',
      pipeDark: '#8692a2',
      bluePadLight: '#36a8ff',
      bluePadMid: '#0c7ce8',
      bluePadDark: '#074e9e',
      redPadLight: '#ff4b4b',
      redPadMid: '#dc1e26',
      redPadDark: '#8f1117',
      netStroke: 'rgba(255, 255, 255, 0.88)',
      netBackStroke: 'rgba(240, 248, 255, 0.56)',
      netShadow: 'rgba(18, 48, 8, 0.24)',
      floorTint: 'rgba(22, 52, 12, 0.10)'
    },

    // Players, bold yellow kick ring, and vivid sprint comet trail
    players: {
      blueRing: '#1888ff',
      blueRingDark: '#0a4da6',
      blueFillTop: '#3da0ff',
      blueFillBot: '#144291',
      redRing: '#e81e25',
      redRingDark: '#8f0f14',
      redFillTop: '#f44336',
      redFillBot: '#8b141a',

      // Bold yellow kick halo (matched to reference thickness!)
      kickRingColor: '#ffea00',
      kickRingGlow: 'rgba(255, 234, 0, 0.65)',
      kickRingWidth: 12.5,
      superRingColor: '#ffd000',
      superRingInner: '#fff799',
      superRingGlow: 'rgba(255, 185, 0, 0.85)',
      superRingWidth: 15.5,

      // Vivid tapered sprint comet trail (replaces stamina circle!)
      blueTrailCore: [10, 155, 255],
      blueTrailHot: [120, 225, 255],
      redTrailCore: [238, 20, 26],
      redTrailHot: [255, 115, 95],
      trailMaxLen: 128,

      nameplateColor: '#111827',
      nameplateStroke: 'rgba(255, 255, 255, 0.72)'
    },

    ball: {
      light: '#ffffff',
      mid: '#eceff4',
      shade: '#b6c0ce',
      patch: '#1d2430',
      outline: '#11161f',
      shadow: 'rgba(12, 34, 6, 0.30)'
    },

    // Optional drop-in custom PNG/SVG image overrides (leave null for procedural canvas art).
    // Example: place your file in prototype/assets/goal_left.png and set goalLeft: './assets/goal_left.png'
    assets: {
      pitchBackground: null, // Full field + surround art (1854x954 logical coords or 16:9)
      pitchOverlay: null,    // Screen-edge stadium/frame decorations drawn over apron
      goalLeftBack: null,    // Optional sprite behind players for left goal
      goalLeftFront: null,   // Optional sprite above players (crossbar/roof) for left goal
      goalRightBack: null,
      goalRightFront: null,
      ballSprite: null,      // Optional custom ball PNG (square, transparent background)
      avatars: {
        // Optional circular portrait PNGs by presetId or player name:
        // kerzhakov: './assets/avatar_kerzhakov.png',
        // buffon: './assets/avatar_buffon.png',
        // dida: './assets/avatar_dida.png'
      }
    }
  },

  jungle: {
    id: 'jungle',
    name: 'Джунгли (Деревянные ворота)',
    goalStyle: 'wood',

    pitch: {
      backdrop: '#447626',
      apronInner: '#8cc547',
      apronOuter: '#5d952d',
      stripeLight: '#aae25d',
      stripeDark: '#9cd752',
      wearColor: 'rgba(120, 168, 45, 0.24)',
      lineColor: '#ffffff',
      lineShadow: 'rgba(30, 75, 10, 0.16)',
      gkBlueLine: '#1592ff',
      gkBlueFill: 'rgba(21, 146, 255, 0.05)',
      gkRedLine: '#e82328',
      gkRedFill: 'rgba(232, 35, 40, 0.05)',
      floodlightGlow: 'rgba(255, 245, 185, 0.16)',
      vignetteEdge: 'rgba(20, 46, 8, 0.24)',
      showBenchZone: false
    },

    goals: {
      postHeightX: 44,
      postHeightY: 42,
      backTopShiftX: 8,
      backTopShiftY: 36,

      outlineColor: '#3d1908',
      pipeLight: '#c86a2b',
      pipeMid: '#9c4818',
      pipeDark: '#6b2c0c',
      bluePadLight: '#36a8ff',
      bluePadMid: '#0c7ce8',
      bluePadDark: '#074e9e',
      redPadLight: '#ff4b4b',
      redPadMid: '#dc1e26',
      redPadDark: '#8f1117',
      netStroke: 'rgba(255, 252, 240, 0.86)',
      netBackStroke: 'rgba(245, 240, 220, 0.54)',
      netShadow: 'rgba(25, 48, 8, 0.26)',
      floorTint: 'rgba(32, 52, 14, 0.11)'
    },

    players: {
      blueRing: '#1888ff',
      blueRingDark: '#0a4da6',
      blueFillTop: '#3da0ff',
      blueFillBot: '#144291',
      redRing: '#e81e25',
      redRingDark: '#8f0f14',
      redFillTop: '#f44336',
      redFillBot: '#8b141a',

      kickRingColor: '#ffea00',
      kickRingGlow: 'rgba(255, 234, 0, 0.65)',
      kickRingWidth: 12.5,
      superRingColor: '#ffd000',
      superRingInner: '#fff799',
      superRingGlow: 'rgba(255, 185, 0, 0.85)',
      superRingWidth: 15.5,

      blueTrailCore: [10, 155, 255],
      blueTrailHot: [120, 225, 255],
      redTrailCore: [238, 20, 26],
      redTrailHot: [255, 115, 95],
      trailMaxLen: 128,

      nameplateColor: '#111827',
      nameplateStroke: 'rgba(255, 255, 255, 0.72)'
    },

    ball: {
      light: '#ffffff',
      mid: '#eceff4',
      shade: '#b6c0ce',
      patch: '#1d2430',
      outline: '#11161f',
      shadow: 'rgba(12, 34, 6, 0.30)'
    },

    assets: {
      pitchBackground: null,
      pitchOverlay: null,
      goalLeftBack: null,
      goalLeftFront: null,
      goalRightBack: null,
      goalRightFront: null,
      ballSprite: null,
      avatars: {}
    }
  }
};

export function createAssetStore(onLoad) {
  const cache = new Map();
  return {
    get(src) {
      if (!src) return null;
      let entry = cache.get(src);
      if (!entry) {
        const img = new Image();
        entry = { img, loaded: false, failed: false };
        img.onload = () => {
          entry.loaded = true;
          onLoad?.();
        };
        img.onerror = () => { entry.failed = true; };
        img.src = src;
        cache.set(src, entry);
      }
      return entry.loaded && !entry.failed ? entry.img : null;
    }
  };
}
