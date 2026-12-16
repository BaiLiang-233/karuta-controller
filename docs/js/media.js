/**
 * 媒体处理：图片压缩与音频时长探测。
 * 单张卡牌编辑器与批量导入共用同一套规格，避免两处行为不一致。
 */

/** 单张图片上限，与编辑器保持一致 */
const IMAGE_MAX_BYTES = 24 * 1024 * 1024;
/** 卡图统一压缩到 4:5 的 800×1000 JPEG */
const IMAGE_TARGET = { width: 800, height: 1000, quality: 0.86, background: '#efe6d5' };

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法读取这张图片'));
    img.src = url;
  });
}

/**
 * 把任意图片文件压成 800×1000 的 JPEG，居中裁切多余部分。
 * @param {File|Blob} file
 * @returns {Promise<Blob>}
 */
export async function normalizeImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件');
  if (file.size > IMAGE_MAX_BYTES) throw new Error('图片过大（上限 24 MB）');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const { width: targetW, height: targetH, quality, background } = IMAGE_TARGET;
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, targetW, targetH);
    const scale = Math.max(targetW / img.naturalWidth, targetH / img.naturalHeight);
    const srcW = targetW / scale;
    const srcH = targetH / scale;
    const sx = (img.naturalWidth - srcW) / 2;
    const sy = (img.naturalHeight - srcH) / 2;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, srcW, srcH, 0, 0, targetW, targetH);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error('图片压缩失败');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 读取音频时长（毫秒）。读不到时返回 0，不抛错。
 * @param {string} url
 * @returns {Promise<number>}
 */
export function probeAudio(url) {
  return new Promise((resolve) => {
    const audio = new Audio();
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      audio.src = '';
      resolve(value);
    };
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => {
      finish(Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0);
    });
    audio.addEventListener('error', () => finish(0));
    audio.src = url;
    setTimeout(() => finish(0), 5000);
  });
}
