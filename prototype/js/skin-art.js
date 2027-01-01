// Coordinates are relative to the centre of the token. Its inner radius is 100.
export const MAX_LAYERS = 6;

export const OUTLINE_STYLES = [
  { id: 'solid', label: 'Сплошная' },
  { id: 'double', label: 'Двойная' },
  { id: 'stitches', label: 'Стежки' },
  { id: 'diamonds', label: 'Ромбы' },
  { id: 'wave', label: 'Волна' },
  { id: 'teeth', label: 'Зубцы' }
];

export const SKIN_TEMPLATES = [
  { id: 'solid',   label: 'Лак',     primary: '#19B765', secondary: '#FFE555' },
  { id: 'racing',  label: 'Гонка',   primary: '#1744AD', secondary: '#FFF9ED' },
  { id: 'split',   label: 'Дуэт',    primary: '#FF5252', secondary: '#281B55' },
  { id: 'bars',    label: 'Полосы',  primary: '#E7FCFF', secondary: '#149DD1' },
  { id: 'panels',  label: 'Фланги',  primary: '#FFE343', secondary: '#CB263C' },
  { id: 'sash',    label: 'Лента',   primary: '#FF782C', secondary: '#311C48' },
  { id: 'checks',  label: 'Шашки',   primary: '#FFFCF2', secondary: '#212433' },
  { id: 'hoops',   label: 'Кольца',  primary: '#004F71', secondary: '#35F2D5' },
  { id: 'chevron', label: 'Шеврон',  primary: '#4C208F', secondary: '#FF68C7' },
  { id: 'bolt',    label: 'Молния',  primary: '#142447', secondary: '#FFDF27' },
  { id: 'star',    label: 'Звезда',  primary: '#E52C53', secondary: '#FFFAE5' },
  { id: 'wings',   label: 'Крылья',  primary: '#006044', secondary: '#BEF533' }
];

export const SKIN_SHAPES = [
  { id: 'circle',   label: 'Круг' },
  { id: 'square',   label: 'Квадрат' },
  { id: 'triangle', label: 'Треугольник' },
  { id: 'star',     label: 'Звезда' },
  { id: 'line',     label: 'Линия' },
  { id: 'stripes',  label: 'Полосы' },
  { id: 'checks',   label: 'Шашки' },
  { id: 'bolt',     label: 'Молния' }
];

function color(value, fallback) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : fallback;
}

function bounded(value, min, max, fallback = 0) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

// Only copy known fields. Legacy profiles have no skin and keep their old portrait.
export function normalizeSkin(raw) {
  const template = SKIN_TEMPLATES.find(t => t.id === raw?.template);
  if (!template) return null;

  const layers = [];
  if (Array.isArray(raw.layers)) {
    for (const layer of raw.layers) {
      if (!SKIN_SHAPES.some(s => s.id === layer?.shape)) continue;
      layers.push({
        shape: layer.shape,
        color: color(layer.color, template.secondary),
        size: bounded(layer.size, 10, 200, 100),
        x: bounded(layer.x, -100, 100),
        y: bounded(layer.y, -100, 100),
        rotation: bounded(layer.rotation, -180, 180)
      });
      if (layers.length === MAX_LAYERS) break;
    }
  }
  return {
    template: template.id,
    primary: color(raw.primary, template.primary),
    secondary: color(raw.secondary, template.secondary),
    outline: color(raw.outline, '#142447'),
    outlineWidth: bounded(raw.outlineWidth, 1, 5, 3),
    outlineStyle: OUTLINE_STYLES.some(style => style.id === raw.outlineStyle)
      ? raw.outlineStyle : 'solid',
    layers
  };
}

// The outer edge stays circular. Decorations extend towards the centre so
// the team band, hitbox and kick indicator stay clear.
export function drawSkinOutline(ctx, skin, x, y, outer) {
  const { outline: color, outlineWidth: width, outlineStyle: style } = skin;
  const radius = outer - width / 2;
  const turn = 2 * Math.PI;
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, turn);
  ctx.strokeStyle = color;
  ctx.lineWidth = width + 0.5;
  ctx.stroke();

  if (style === 'wave' || style === 'teeth') {
    const count = style === 'wave' ? 10 : 16;
    const step = turn / count;
    const valley = outer - width + 0.6;
    const depth = 2.4 + width * 0.45;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      ctx.moveTo(valley, 0);
      const endX = valley * Math.cos(step);
      const endY = valley * Math.sin(step);
      const tip = valley - depth;
      if (style === 'wave') {
        const control = tip * 2 - valley * Math.cos(step / 2);
        ctx.quadraticCurveTo(control * Math.cos(step / 2), control * Math.sin(step / 2), endX, endY);
      } else {
        ctx.lineTo(tip * Math.cos(step / 2), tip * Math.sin(step / 2));
        ctx.lineTo(endX, endY);
      }
      ctx.arc(0, 0, valley, step, 0, true);
      ctx.rotate(step);
    }
    ctx.fill();
  } else if (style !== 'solid') {
    const rgb = parseInt(color.slice(1), 16);
    const light = (rgb >> 16) * 0.3 + ((rgb >> 8) & 255) * 0.59 + (rgb & 255) * 0.11;
    const accent = light > 155 ? '#152039' : '#FFF4C7';
    ctx.beginPath();
    if (style === 'diamonds') {
      const half = Math.max(1.2, width * 0.55);
      for (let i = 0; i < 12; i++) {
        ctx.moveTo(radius - half, 0);
        ctx.lineTo(radius, -4.4);
        ctx.lineTo(radius + half, 0);
        ctx.lineTo(radius, 4.4);
        ctx.closePath();
        ctx.rotate(turn / 12);
      }
      ctx.fillStyle = accent;
      ctx.fill();
    } else {
      ctx.arc(0, 0, radius, 0, turn);
      ctx.lineWidth = Math.max(0.7, width * 0.33);
      if (style === 'stitches') {
        const pitch = turn * radius / 16;
        ctx.setLineDash([pitch * 0.52, pitch * 0.48]);
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(1, width * 0.55);
      }
      ctx.strokeStyle = accent;
      ctx.stroke();
    }
  }
  ctx.restore();
}

function polygon(ctx, points) {
  ctx.beginPath();
  ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.closePath();
  ctx.fill();
}

function disc(ctx, radius) {
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, 2 * Math.PI);
  ctx.fill();
}

const SHIELD = [-71,-52, 0,-82, 71,-52, 63,24, 43,57, 0,85, -43,57, -63,24];
const STAR = [0,-66, 18,-23, 64,-20, 29,10, 40,54, 0,30, -40,54, -29,10, -64,-20, -18,-23];
const BOLT = [-5,-61, 37,-61, 7,-13, 46,-13, -31,66, -11,12, -45,12];

// Shared by the shape toolbar and actual layers. Caller sets the fill and transform.
export function drawSkinShape(ctx, shapeId) {
  switch (shapeId) {
    case 'circle': disc(ctx, 55); break;
    case 'square': ctx.fillRect(-50, -50, 100, 100); break;
    case 'triangle': polygon(ctx, [0,-60, 64,50, -64,50]); break;
    case 'star': polygon(ctx, STAR); break;
    case 'line': ctx.fillRect(-100, -9, 200, 18); break;
    case 'stripes':
      for (let x = -90; x < 100; x += 40) ctx.fillRect(x, -100, 20, 200);
      break;
    case 'checks': {
      const cell = 100 / 3;
      ctx.beginPath();
      for (let row = 0; row < 6; row++) {
        for (let col = row % 2; col < 6; col += 2) {
          ctx.rect((col - 3) * cell, (row - 3) * cell, cell, cell);
        }
      }
      ctx.fill();
      break;
    }
    case 'bolt': polygon(ctx, BOLT); break;
  }
}

function drawTemplate(ctx, { template, primary, secondary }) {
  ctx.fillStyle = primary;
  ctx.fillRect(-100, -100, 200, 200);
  ctx.fillStyle = secondary;
  ctx.save();
  switch (template) {
    case 'racing':
      ctx.fillRect(-25, -100, 50, 200);
      ctx.fillRect(-44, -100, 10, 200);
      ctx.fillRect(34, -100, 10, 200);
      break;
    case 'split':
      ctx.fillRect(0, -100, 100, 200);
      break;
    case 'bars':
      for (let y = -92; y <= 60; y += 76) ctx.fillRect(-100, y, 200, 32);
      break;
    case 'panels':
      for (let side = 0; side < 2; side++) {
        polygon(ctx, [24,-100, 100,-100, 100,100, 31,100, 60,26, 60,-20]);
        ctx.scale(-1, 1);
      }
      break;
    case 'bolt':
      // Staggered rays flank a faceted lightning mark.
      polygon(ctx, [-90,12, -48,-44, -63,1]);
      polygon(ctx, [90,-12, 48,44, 63,-1]);
      ctx.scale(1.3, 1.3);
      polygon(ctx, BOLT);
      ctx.fillStyle = 'rgba(36,20,0,0.18)';
      polygon(ctx, [-31,66, 7,-13, 46,-13]);
      break;
    case 'sash':
      ctx.rotate(-Math.PI / 4);
      ctx.fillRect(-100, -24, 200, 48);
      ctx.fillRect(-100, -43, 200, 9);
      ctx.fillRect(-100, 34, 200, 9);
      break;
    case 'star':
      polygon(ctx, SHIELD);
      ctx.fillStyle = primary;
      ctx.scale(0.84, 0.84);
      polygon(ctx, SHIELD);
      ctx.fillStyle = secondary;
      polygon(ctx, STAR);
      break;
    case 'checks':
      ctx.rotate(Math.PI / 12);
      drawSkinShape(ctx, 'checks');
      break;
    case 'wings':
      for (let side = 0; side < 2; side++) {
        polygon(ctx, [0,28, 43,-40, 99,-40, 80,-14, 54,-14, 49,-5, 75,-5, 58,16, 36,16, 0,66]);
        ctx.scale(-1, 1);
      }
      polygon(ctx, [0,-58, 23,-29, 0,6, -23,-29]);
      break;
    case 'hoops':
      disc(ctx, 83);
      ctx.fillStyle = primary;
      disc(ctx, 66);
      ctx.fillStyle = secondary;
      disc(ctx, 45);
      ctx.fillStyle = primary;
      disc(ctx, 28);
      ctx.fillStyle = secondary;
      disc(ctx, 12);
      break;
    case 'chevron':
      for (let i = 0; i < 3; i++) {
        polygon(ctx, [-100,-122, 0,-62, 100,-122, 100,-89, 0,-29, -100,-89]);
        ctx.translate(0, 68);
      }
      break;
  }
  ctx.restore();
}

// The medallion renderer owns the circular clip, facing marker and team ring.
export function drawSkin(ctx, skin, x, y, radius) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(radius / 100, radius / 100);
  drawTemplate(ctx, skin);
  for (const layer of skin.layers) {
    ctx.save();
    ctx.translate(layer.x, layer.y);
    ctx.rotate(layer.rotation * Math.PI / 180);
    ctx.scale(layer.size / 100, layer.size / 100);
    ctx.fillStyle = layer.color;
    drawSkinShape(ctx, layer.shape);
    ctx.restore();
  }

  const gloss = ctx.createRadialGradient(-24, -34, 6, 0, 0, 100);
  gloss.addColorStop(0, 'rgba(255,255,255,0.16)');
  gloss.addColorStop(0.64, 'rgba(255,255,255,0)');
  gloss.addColorStop(1, 'rgba(6,14,32,0.24)');
  ctx.fillStyle = gloss;
  ctx.fillRect(-100, -100, 200, 200);
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.beginPath();
  ctx.ellipse(-10, -57, 65, 28, -0.18, 0, 2 * Math.PI);
  ctx.fill();
  ctx.restore();
}
