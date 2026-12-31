// Processamento de mídia no aparelho:
// - Fotos: redimensiona, aplica a "luz" (com fallback pixel-a-pixel para Safari antigo),
//   preenche fundo claro para PNGs transparentes, comprime e extrai a cor de aura.
// - Vídeos (inclusive > 1 GB!): extrai um frame de capa (poster), duração e cor de aura
//   sem carregar o arquivo inteiro na memória, com fallback estilizado para codecs raros.

export const LIGHTS = [
  { id: 'original', name: 'Natural', css: 'none' },
  { id: 'brasa', name: 'Brasa', css: 'saturate(1.35) contrast(1.08) sepia(0.18) hue-rotate(-8deg)' },
  { id: 'neblina', name: 'Neblina', css: 'brightness(1.08) contrast(0.86) saturate(0.78)' },
  { id: 'mare', name: 'Maré', css: 'saturate(1.12) hue-rotate(14deg) contrast(1.05) brightness(1.02)' },
  { id: 'poente', name: 'Poente', css: 'sepia(0.35) saturate(1.45) brightness(1.03)' },
  { id: 'grafite', name: 'Grafite', css: 'grayscale(1) contrast(1.18)' },
];

export const lightCss = (id) => (LIGHTS.find((l) => l.id === id) || LIGHTS[0]).css;

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
const HEIC_EXT_RE = /\.(heic|heif)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv|avi|3gp|ogv)$/i;

export function isHeicFile(file) {
  if (!file) return false;
  return /heic|heif/i.test(file.type || '') || HEIC_EXT_RE.test(file.name || '');
}

/** Detecta se o arquivo é 'image', 'video' ou null (suporta file.type vazio no Windows/WhatsApp). */
export function detectMediaType(file) {
  if (!file) return null;
  const type = (file.type || '').toLowerCase();
  const name = file.name || '';
  if (type.startsWith('video/') || VIDEO_EXT_RE.test(name)) return 'video';
  if (type.startsWith('image/') || IMAGE_EXT_RE.test(name) || HEIC_EXT_RE.test(name)) return 'image';
  return null;
}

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
      reject(new Error('Não consegui abrir essa foto neste navegador.'));
    };
    img.src = url;
  });
}

function clampByte(n) {
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

/** Fallback pixel-a-pixel caso o navegador (ex.: iOS Safari < 17.2) não suporte ctx.filter. */
function applyPixelLight(ctx, w, h, lightId) {
  if (lightId === 'original') return;
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];
    if (lightId === 'grafite') {
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      const c = (y - 128) * 1.18 + 128;
      r = g = b = c;
    } else if (lightId === 'brasa') {
      r = (r * 1.12 - 128) * 1.08 + 128;
      g = (g * 1.02 - 128) * 1.08 + 128;
      b = (b * 0.88 - 128) * 1.08 + 128;
    } else if (lightId === 'neblina') {
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      r = (y + (r - y) * 0.78 - 128) * 0.86 + 138;
      g = (y + (g - y) * 0.78 - 128) * 0.86 + 138;
      b = (y + (b - y) * 0.78 - 128) * 0.86 + 138;
    } else if (lightId === 'mare') {
      r = r * 0.96;
      g = g * 1.04;
      b = b * 1.1;
    } else if (lightId === 'poente') {
      const tr = 0.393 * r + 0.769 * g + 0.189 * b;
      const tg = 0.349 * r + 0.686 * g + 0.168 * b;
      const tb = 0.272 * r + 0.534 * g + 0.131 * b;
      r = r * 0.6 + tr * 0.45;
      g = g * 0.65 + tg * 0.38;
      b = b * 0.65 + tb * 0.3;
    }
    d[i] = clampByte(r);
    d[i + 1] = clampByte(g);
    d[i + 2] = clampByte(b);
  }
  ctx.putImageData(imgData, 0, 0);
}

function renderCanvas(source, sw0, sh0, maxSide, lightId, ratio) {
  let sw = sw0;
  let sh = sh0;
  let sx = 0;
  let sy = 0;
  if (ratio) {
    if (sw / sh > ratio) {
      const nw = sh * ratio;
      sx = (sw - nw) / 2;
      sw = nw;
    } else {
      const nh = sw / ratio;
      sy = (sh - nh) / 2;
      sh = nh;
    }
  }
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  // Fundo papel quente evita bordas pretas em PNGs transparentes ao converter para JPEG.
  ctx.fillStyle = '#fffdf9';
  ctx.fillRect(0, 0, w, h);
  const css = lightCss(lightId);
  const supportsFilter = 'filter' in ctx;
  if (css !== 'none' && supportsFilter) ctx.filter = css;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
  if (css !== 'none' && !supportsFilter) applyPixelLight(ctx, w, h, lightId);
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

/** Cor de "aura": média ponderada pela saturação e opacidade. */
function extractAura(canvas) {
  const c = document.createElement('canvas');
  c.width = 24;
  c.height = 24;
  const ctx = c.getContext('2d');
  ctx.drawImage(canvas, 0, 0, 24, 24);
  const data = ctx.getImageData(0, 0, 24, 24).data;
  let r = 0, g = 0, b = 0, wsum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3] / 255;
    if (alpha < 0.05) continue;
    const [, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    const w = alpha * (0.15 + s * (1 - Math.abs(l - 0.5) * 2));
    r += data[i] * w; g += data[i + 1] * w; b += data[i + 2] * w; wsum += w;
  }
  if (!wsum) return '#d95d39';
  const [h, s, l] = rgbToHsl(r / wsum, g / wsum, b / wsum);
  return hslToHex(h, Math.min(0.72, Math.max(0.32, s * 1.25)), Math.min(0.58, Math.max(0.42, l)));
}

/** Gera capa estilizada quando o navegador não consegue decodificar o arquivo (ex.: vídeo MKV ou foto HEIC enviada ao Drive). */
export function createFallbackPoster(label = 'Arquivo original', kind = 'video', ratio = 16 / 10) {
  const w = 960;
  const h = Math.round(w / ratio);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#231f1b');
  grad.addColorStop(1, '#3b2b22');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Órbita decorativa
  ctx.strokeStyle = 'rgba(255, 253, 249, 0.16)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(w / 2, h / 2 - 14, 130, 56, -0.45, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#d95d39';
  ctx.beginPath();
  ctx.arc(w / 2, h / 2 - 14, 34, 0, Math.PI * 2);
  ctx.fill();

  if (kind === 'video') {
    ctx.fillStyle = '#fffdf9';
    ctx.beginPath();
    ctx.moveTo(w / 2 - 9, h / 2 - 26);
    ctx.lineTo(w / 2 + 14, h / 2 - 14);
    ctx.lineTo(w / 2 - 9, h / 2 - 2);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = 'rgba(255, 253, 249, 0.88)';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  const shortLabel = label.length > 44 ? `${label.slice(0, 41)}…` : label;
  ctx.fillText(shortLabel, w / 2, h / 2 + 64);

  return { image: encode(canvas, 0.82), aura: '#d95d39' };
}

export async function processImage(file, lightId = 'original', { ratio, clamp, maxBytes = 620000 } = {}) {
  if (detectMediaType(file) !== 'image') throw new Error('Escolha um arquivo de imagem.');
  if (isHeicFile(file)) {
    throw new Error('Fotos HEIC (iPhone) não podem ser convertidas neste navegador. Ative "Salvar no Google Drive" ou converta para JPG/PNG.');
  }
  const img = await loadImage(file);
  if (!ratio && clamp) {
    const r = img.naturalWidth / img.naturalHeight;
    if (r < clamp[0]) ratio = clamp[0];
    else if (r > clamp[1]) ratio = clamp[1];
  }
  for (const side of [1080, 880, 720]) {
    const canvas = renderCanvas(img, img.naturalWidth, img.naturalHeight, side, lightId, ratio);
    let q = 0.84;
    let url = encode(canvas, q);
    while (url.length > maxBytes && q > 0.45) {
      q -= 0.1;
      url = encode(canvas, q);
    }
    if (url.length <= maxBytes) return { image: url, aura: extractAura(canvas) };
  }
  throw new Error('Essa imagem ficou pesada demais. Tente salvar no Google Drive.');
}

/** Extrai capa (poster <= 380 KB), cor de aura e duração de um vídeo (inclusive > 1 GB!). */
export function extractVideoPreview(file, { ratio } = {}) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };

    const timer = setTimeout(() => {
      done({ ...createFallbackPoster(file.name || 'Vídeo', 'video', ratio || 16 / 10), duration: 0 });
    }, 9000);

    video.onerror = () => {
      done({ ...createFallbackPoster(file.name || 'Vídeo', 'video', ratio || 16 / 10), duration: 0 });
    };

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
      const targetTime = duration > 0 ? Math.min(1.2, duration * 0.15) : 0;
      try {
        video.currentTime = targetTime;
      } catch {
        done({ ...createFallbackPoster(file.name || 'Vídeo', 'video', ratio || 16 / 10), duration });
      }
    };

    video.onseeked = () => {
      const duration = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
      if (!video.videoWidth || !video.videoHeight) {
        return done({ ...createFallbackPoster(file.name || 'Vídeo', 'video', ratio || 16 / 10), duration });
      }
      try {
        const canvas = renderCanvas(video, video.videoWidth, video.videoHeight, 960, 'original', ratio);
        let q = 0.8;
        let poster = encode(canvas, q);
        while (poster.length > 380000 && q > 0.45) {
          q -= 0.1;
          poster = encode(canvas, q);
        }
        done({ image: poster, aura: extractAura(canvas), duration });
      } catch {
        done({ ...createFallbackPoster(file.name || 'Vídeo', 'video', ratio || 16 / 10), duration });
      }
    };

    video.src = url;
  });
}
