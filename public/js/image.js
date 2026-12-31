// Processamento de imagem no aparelho: redimensiona, aplica a "luz" (filtro),
// comprime e extrai a cor de aura. Assim o servidor recebe um arquivo leve.

export const LIGHTS = [
  { id: 'original', name: 'Natural', css: 'none' },
  { id: 'brasa', name: 'Brasa', css: 'saturate(1.35) contrast(1.08) sepia(0.18) hue-rotate(-8deg)' },
  { id: 'neblina', name: 'Neblina', css: 'brightness(1.08) contrast(0.86) saturate(0.78)' },
  { id: 'mare', name: 'Maré', css: 'saturate(1.12) hue-rotate(14deg) contrast(1.05) brightness(1.02)' },
  { id: 'poente', name: 'Poente', css: 'sepia(0.35) saturate(1.45) brightness(1.03)' },
  { id: 'grafite', name: 'Grafite', css: 'grayscale(1) contrast(1.18)' },
];

export const lightCss = (id) => (LIGHTS.find((l) => l.id === id) || LIGHTS[0]).css;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Não consegui ler essa imagem.'));
    };
    img.src = url;
  });
}

function render(img, maxSide, css, ratio) {
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  let sx = 0;
  let sy = 0;
  if (ratio) {
    // recorte central (ex.: 9:16 para ecos)
    const target = ratio;
    if (sw / sh > target) {
      const nw = sh * target;
      sx = (sw - nw) / 2;
      sw = nw;
    } else {
      const nh = sw / target;
      sy = (sh - nh) / 2;
      sh = nh;
    }
  }
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.round(sw * scale);
  const h = Math.round(sh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (css !== 'none' && 'filter' in ctx) ctx.filter = css;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  return canvas;
}

function encode(canvas, q) {
  let url = canvas.toDataURL('image/webp', q);
  if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/jpeg', q);
  return url;
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hslToHex(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** Cor de "aura": média ponderada pela saturação, ajustada para ficar viva. */
function extractAura(canvas) {
  const c = document.createElement('canvas');
  c.width = 24;
  c.height = 24;
  const ctx = c.getContext('2d');
  ctx.drawImage(canvas, 0, 0, 24, 24);
  const data = ctx.getImageData(0, 0, 24, 24).data;
  let r = 0, g = 0, b = 0, wsum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    const w = 0.15 + s * (1 - Math.abs(l - 0.5) * 2);
    r += data[i] * w; g += data[i + 1] * w; b += data[i + 2] * w; wsum += w;
  }
  const [h, s, l] = rgbToHsl(r / wsum, g / wsum, b / wsum);
  return hslToHex(h, Math.min(0.72, Math.max(0.32, s * 1.25)), Math.min(0.58, Math.max(0.42, l)));
}

export async function processImage(file, lightId = 'original', { ratio, clamp } = {}) {
  if (!file.type.startsWith('image/')) throw new Error('Escolha um arquivo de imagem.');
  const img = await loadImage(file);
  const css = lightCss(lightId);
  if (!ratio && clamp) {
    const r = img.naturalWidth / img.naturalHeight;
    if (r < clamp[0]) ratio = clamp[0];
    else if (r > clamp[1]) ratio = clamp[1];
  }
  for (const side of [1080, 880, 720]) {
    const canvas = render(img, side, css, ratio);
    let q = 0.84;
    let url = encode(canvas, q);
    while (url.length > 620000 && q > 0.45) {
      q -= 0.1;
      url = encode(canvas, q);
    }
    if (url.length <= 620000) return { image: url, aura: extractAura(canvas) };
  }
  throw new Error('Essa imagem ficou pesada demais. Tente outra.');
}
