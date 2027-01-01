import { renderPlayerShowcaseCanvas } from './renderer.js';
import { saveSkin, SAVED_SKIN_LIMIT } from './profile.js';
import {
  SKIN_TEMPLATES, SKIN_SHAPES, OUTLINE_STYLES, MAX_LAYERS, normalizeSkin, drawSkinShape
} from './skin-art.js';

const PALETTE = [
  ['#FFFAE5', 'Белый'], ['#142447', 'Тёмно-синий'], ['#E52C53', 'Красный'],
  ['#FF782C', 'Оранжевый'], ['#FFDF27', 'Жёлтый'], ['#19B765', 'Зелёный'],
  ['#35F2D5', 'Бирюзовый'], ['#2283FF', 'Синий'], ['#9750EF', 'Фиолетовый'],
  ['#FF68C7', 'Розовый']
];

function button(parent, label, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('aria-label', label);
  btn.addEventListener('click', onClick);
  parent.append(btn);
  return btn;
}

function pressed(btn, active) {
  btn.setAttribute('aria-pressed', String(active));
}

function drawIcon(canvas, shape, color) {
  const ctx = canvas.getContext('2d');
  canvas.width = canvas.height = 80;
  ctx.translate(40, 40);
  const scale = ['checks', 'line', 'stripes'].includes(shape) ? 0.36 : 0.55;
  ctx.scale(scale, scale);
  ctx.fillStyle = color;
  drawSkinShape(ctx, shape);
}

function colorRow(parent, label, onChange) {
  const row = document.createElement('div');
  row.className = 'skin-colors';
  const caption = document.createElement('span');
  caption.textContent = label;
  row.append(caption);
  const swatches = PALETTE.map(([hex, name]) => {
    const btn = button(row, label + ' · ' + name, () => onChange(hex));
    btn.title = name;
    btn.style.backgroundColor = hex;
    return btn;
  });
  const picker = document.createElement('input');
  picker.type = 'color';
  picker.title = label + ' · Свой цвет';
  picker.setAttribute('aria-label', picker.title);
  picker.addEventListener('input', () => onChange(picker.value.toUpperCase()));
  row.append(picker);
  const hex = document.createElement('input');
  hex.type = 'text';
  hex.maxLength = 7;
  hex.spellcheck = false;
  hex.autocomplete = 'off';
  hex.title = label + ' · HEX (#RRGGBB)';
  hex.setAttribute('aria-label', hex.title);
  hex.addEventListener('focus', () => hex.select());
  hex.addEventListener('input', () => {
    const code = hex.value.replace(/^#/, '').toUpperCase();
    const valid = /^[0-9A-F]{6}$/.test(code);
    hex.setAttribute('aria-invalid', String(!valid));
    if (valid) onChange('#' + code);
  });
  hex.addEventListener('blur', () => {
    hex.value = picker.value.toUpperCase();
    hex.removeAttribute('aria-invalid');
  });
  hex.addEventListener('keydown', e => {
    if (e.key === 'Enter') hex.blur();
  });
  row.append(hex);
  parent.append(row);
  return value => {
    row.hidden = !value;
    if (!value) return;
    const custom = !PALETTE.some(([hex]) => hex === value);
    if (picker.value.toUpperCase() !== value) picker.value = value;
    if (document.activeElement !== hex) hex.value = value;
    picker.classList.toggle('custom', custom);
    picker.style.setProperty('--custom-color', value);
    swatches.forEach((btn, i) => pressed(btn, PALETTE[i][0] === value));
  };
}

function slider(parent, caption, min, max, unit, onChange) {
  const label = document.createElement('label');
  const value = document.createElement('b');
  const input = document.createElement('input');
  input.type = 'range';
  input.min = min;
  input.max = max;
  input.setAttribute('aria-label', caption);
  input.addEventListener('input', () => onChange(input.valueAsNumber));
  label.append(caption, value, input);
  parent.append(label);
  return number => {
    input.value = number;
    input.style.setProperty('--fill', (number - min) * 100 / (max - min) + '%');
    value.textContent = number + unit;
  };
}

export function createSkinEditor(profile, onSaved) {
  const el = id => document.getElementById('skin-' + id);
  const dialog = el('editor');
  const gameTitle = document.title;
  const preview = el('preview');
  const teams = dialog.querySelectorAll('[data-team]');
  const modes = dialog.querySelectorAll('[data-mode]');
  let draft = null;
  let selected = -1;
  let team = 'blue';
  let mode = 'templates';
  let previewRadius = 0;
  let drag = null;
  const activeLayer = () => draft?.layers[selected];

  function paint(canvas, skin, side = team, fit = 'badge') {
    return renderPlayerShowcaseCanvas(canvas, profile.theme, {
      name: profile.name, presetId: profile.presetId, fit, skin, team: side
    });
  }

  const designs = SKIN_TEMPLATES.map(template => {
    const base = normalizeSkin({ template: template.id });
    const btn = button(el('designs'), template.label, () => {
      // The template is a background. Preserve any shapes the player added.
      draft = draft
        ? { ...draft, template: base.template, primary: base.primary, secondary: base.secondary }
        : normalizeSkin(base);
      refresh();
    });
    const canvas = document.createElement('canvas');
    btn.append(canvas);
    return { btn, canvas, base };
  });

  const saved = Array.from({ length: SAVED_SKIN_LIMIT + 1 }, (_, index) => {
    const btn = button(el('saved'), index ? 'Скин ' + index : 'Классика', () => {
      loadDraft(index ? profile.savedSkins[index - 1] : null);
    });
    const canvas = document.createElement('canvas');
    btn.append(canvas);
    return { btn, canvas };
  });

  function paintSamples() {
    if (!dialog.open) return;
    if (mode === 'templates') designs.forEach(({ canvas, base }) => paint(canvas, base));
    if (mode === 'layers') paintShapes();
    saved.forEach(({ btn, canvas }, i) => {
      const skin = i ? profile.savedSkins[i - 1] : null;
      btn.disabled = i > 0 && !skin;
      if (btn.disabled) {
        btn.title = 'Здесь появятся три последних сохранённых скина';
      } else {
        btn.title = btn.getAttribute('aria-label');
        paint(canvas, skin || null);
      }
    });
    updatePreview();
  }

  function loadDraft(skin) {
    // Normalize into a new object so all dismiss paths can simply discard changes.
    draft = normalizeSkin(skin);
    selected = (draft?.layers.length || 0) - 1;
    if (!draft) chooseMode('templates');
    else refresh();
  }

  function chooseMode(next) {
    mode = next;
    modes.forEach(btn => {
      const active = btn.dataset.mode === mode;
      pressed(btn, active);
      document.getElementById(btn.getAttribute('aria-controls')).hidden = !active;
    });
    refresh();
    paintSamples();
  }

  modes.forEach(btn => btn.addEventListener('click', () => chooseMode(btn.dataset.mode)));
  teams.forEach(btn => btn.addEventListener('click', () => {
    team = btn.dataset.team;
    teams.forEach(item => pressed(item, item === btn));
    paintSamples();
  }));

  const setPrimary = colorRow(el('base-colors'), 'Основа', color => {
    draft.primary = color;
    refresh();
  });
  const setSecondary = colorRow(el('base-colors'), 'Узор', color => {
    draft.secondary = color;
    refresh();
  });
  const setLayerColor = colorRow(el('layer-color'), 'Цвет', color => {
    activeLayer().color = color;
    refresh();
  });
  const rims = OUTLINE_STYLES.map(({ id, label }) => {
    const btn = button(el('rims'), label, () => {
      draft.outlineStyle = id;
      refresh();
    });
    const canvas = document.createElement('canvas');
    btn.append(canvas);
    return { btn, canvas, id };
  });

  const setOutline = colorRow(el('rim-color'), 'Цвет', color => {
    draft.outline = color;
    refresh();
  });
  const setWidth = slider(el('rim-size'), 'Толщина обводки', 1, 5, '', width => {
    draft.outlineWidth = width;
    refresh();
  });

  // Pick a colour distinct from both halves of the kit and the top layer.
  function nextColor() {
    const rgb = hex => hex.slice(1).match(/../g).map(channel => parseInt(channel, 16));
    const background = [draft.primary, draft.layers.at(-1)?.color];
    if (draft.template !== 'solid') background.push(draft.secondary);
    const colors = background.filter(Boolean).map(rgb);
    let best, score = -1;
    for (const [hex] of PALETTE) {
      const [r, g, b] = rgb(hex);
      const distance = Math.min(...colors.map(([x, y, z]) =>
        (x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2));
      if (distance > score) { best = hex; score = distance; }
    }
    return best;
  }

  function nextLayer(shape, color) {
    return { shape, color, size: 100, x: 0, y: 0, rotation: 0 };
  }

  const shapes = SKIN_SHAPES.map(({ id, label }) => {
    const btn = button(el('shapes'), 'Добавить · ' + label, () => {
      if (draft.layers.length >= MAX_LAYERS) return;
      draft.layers.push(nextLayer(id, nextColor()));
      selected = draft.layers.length - 1;
      refresh();
    });
    const canvas = document.createElement('canvas');
    btn.append(canvas);
    return { btn, canvas, id };
  });

  function paintShapes() {
    if (mode !== 'layers' || !dialog.open) return;
    const full = draft.layers.length === MAX_LAYERS;
    const color = nextColor();
    const below = full ? draft.layers.slice(0, -1) : draft.layers;
    shapes.forEach(({ btn, canvas, id }) => {
      btn.disabled = full;
      // At the limit keep the toolbar readable, without drawing a seventh layer.
      paint(canvas, { ...draft, layers: [...below, nextLayer(id, color)] });
    });
  }

  const layers = Array.from({ length: MAX_LAYERS }, (_, index) => {
    const btn = button(el('layers'), 'Слой ' + (index + 1), () => {
      selected = index;
      refresh();
    });
    const canvas = document.createElement('canvas');
    btn.append(String(index + 1), canvas);
    return { btn, canvas };
  });

  function moveLayer(delta) {
    const stack = draft.layers;
    const [layer] = stack.splice(selected, 1);
    selected += delta;
    stack.splice(selected, 0, layer);
    refresh();
  }

  el('back').addEventListener('click', () => moveLayer(-1));
  el('front').addEventListener('click', () => moveLayer(1));
  el('delete').addEventListener('click', () => {
    draft.layers.splice(selected, 1);
    selected = Math.min(selected, draft.layers.length - 1);
    refresh();
  });

  const ranges = [
    ['size', 'Размер', 10, 200, '%'], ['rotation', 'Поворот', -180, 180, '°'],
    ['x', 'По горизонтали', -100, 100, ''], ['y', 'По вертикали', -100, 100, '']
  ].map(([key, caption, min, max, unit]) => {
    const update = slider(el('ranges'), caption, min, max, unit, number => {
      activeLayer()[key] = number;
      updatePreview();
    });
    return layer => update(layer[key]);
  });
  el('ranges').addEventListener('change', paintShapes);

  function updatePreview() {
    const layer = activeLayer();
    if (mode === 'layers' && layer) ranges.forEach(update => update(layer));
    if (mode === 'outline') {
      paint(el('compare-blue'), draft, 'blue', 'preview');
      paint(el('compare-red'), draft, 'red', 'preview');
      rims.forEach(({ btn, canvas, id }) => {
        pressed(btn, id === draft.outlineStyle);
        paint(canvas, { ...draft, outlineStyle: id });
      });
    }
    const key = JSON.stringify(draft);
    saved.forEach(({ btn }, i) => {
      const skin = i ? profile.savedSkins[i - 1] : null;
      pressed(btn, JSON.stringify(skin) === key);
    });
    previewRadius = paint(preview, draft, team, 'preview');
  }

  function refresh() {
    const count = draft?.layers.length || 0;
    const layer = activeLayer();
    preview.classList.toggle('movable', mode === 'layers' && !!layer);
    modes.forEach(btn => { btn.disabled = !draft && btn.dataset.mode !== 'templates'; });
    if (mode === 'templates') {
      designs.forEach(({ btn, base }) => pressed(btn, base.template === draft?.template));
      setPrimary(draft?.primary);
      setSecondary(draft?.template === 'solid' ? null : draft?.secondary);
      el('base-colors').hidden = !draft;
      el('classic-note').hidden = !!draft;
    } else if (mode === 'outline') {
      setOutline(draft.outline);
      setWidth(draft.outlineWidth);
    } else {
      const full = count >= MAX_LAYERS;
      el('counter').textContent = (full ? 'Лимит · ' : '') + count + ' / ' + MAX_LAYERS;
      paintShapes();
      layers.forEach(({ btn, canvas }, i) => {
        const item = draft?.layers[i];
        btn.disabled = !item;
        pressed(btn, i === selected);
        if (item) {
          btn.setAttribute('aria-label', 'Слой ' + (i + 1) + ' · ' + SKIN_SHAPES.find(s => s.id === item.shape).label);
          drawIcon(canvas, item.shape, item.color);
        } else btn.setAttribute('aria-label', 'Пустой слой ' + (i + 1));
      });
      el('back').disabled = selected <= 0;
      el('front').disabled = !layer || selected === count - 1;
      el('delete').disabled = !layer;
      el('empty').hidden = !!layer;
      el('properties').hidden = !layer;
      setLayerColor(layer?.color);
    }
    updatePreview();
  }

  preview.addEventListener('pointerdown', e => {
    if (mode !== 'layers' || !activeLayer() || e.button !== 0 || drag) return;
    preview.setPointerCapture(e.pointerId);
    const { x, y } = activeLayer();
    drag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, x, y,
      scale: 100 / previewRadius };
  });
  preview.addEventListener('pointermove', e => {
    if (e.pointerId !== drag?.id || !activeLayer()) return;
    const clamp = v => Math.max(-100, Math.min(100, Math.round(v)));
    activeLayer().x = clamp(drag.x + (e.clientX - drag.startX) * drag.scale);
    activeLayer().y = clamp(drag.y + (e.clientY - drag.startY) * drag.scale);
    updatePreview();
  });
  preview.addEventListener('lostpointercapture', () => {
    drag = null;
    paintShapes();
  });

  function close() {
    if (dialog.open) dialog.close();
    drag = null;
  }

  el('reset').addEventListener('click', () => loadDraft(null));
  el('cancel').addEventListener('click', close);
  el('close').addEventListener('click', close);
  dialog.addEventListener('close', () => {
    if (!dialog.open) document.title = gameTitle;
  });
  dialog.addEventListener('click', e => {
    if (e.target === dialog) close();
  });
  el('save').addEventListener('click', () => {
    if (!saveSkin(profile, draft)) {
      el('error').textContent = 'Не удалось записать скин. Проверь хранилище браузера.';
      el('error').hidden = false;
      return;
    }
    close();
    onSaved();
  });
  new ResizeObserver(paintSamples).observe(preview);

  return {
    get open() { return dialog.open; },
    close,
    show(compare = false) {
      team = 'blue';
      teams.forEach(btn => pressed(btn, btn.dataset.team === team));
      el('error').hidden = true;
      dialog.showModal();
      document.title = el('title').textContent.trim() + ' — ' + gameTitle;
      const example = compare ? { template: 'solid', primary: '#FFFAE5' } : null;
      loadDraft(profile.skin || example);
      chooseMode(compare ? 'outline' : 'templates');
      dialog.querySelector('.skin-body').scrollTop = 0;
    }
  };
}
