import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { EngineError } from './engine-error.mjs';

/** Reads the dimensions from the header, so oversized images are refused before any decoding. */
export function readImageSize(bytes, mimeType) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mimeType === 'image/png') {
    if (bytes.length < 33) throw new EngineError('CORRUPT_FILE');
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) throw new EngineError('CORRUPT_FILE');
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
    }
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    const segmentLength = view.getUint16(offset + 2);
    if (segmentLength < 2) throw new EngineError('CORRUPT_FILE');
    offset += 2 + segmentLength;
  }
  throw new EngineError('CORRUPT_FILE');
}

/** EXIF orientation (1-8) of a JPEG; 1 when absent or unreadable. */
export function readJpegOrientation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  try {
    while (view.getUint8(offset) === 0xff && view.getUint8(offset + 1) !== 0xda) {
      const marker = view.getUint8(offset + 1);
      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        offset += 2;
        continue;
      }
      const length = view.getUint16(offset + 2);
      if (length < 2) return 1;
      if (marker === 0xe1 && view.getUint32(offset + 4) === 0x45786966) {
        const tiff = offset + 10;
        const little = view.getUint16(tiff) === 0x4949;
        const ifd = tiff + view.getUint32(tiff + 4, little);
        const entries = view.getUint16(ifd, little);
        for (let i = 0; i < entries; i += 1) {
          const entry = ifd + 2 + i * 12;
          if (view.getUint16(entry, little) === 0x0112) {
            const value = view.getUint16(entry + 8, little);
            return value >= 1 && value <= 8 ? value : 1;
          }
        }
      }
      offset += 2 + length;
    }
  } catch {
    return 1;
  }
  return 1;
}

/** Decodes a JPEG/PNG into upright 8-bit RGBA (4 bytes/pixel) with transparency flattened on white. */
export function decodeToRgba(bytes, mimeType, maxPixels) {
  const { width, height } = readImageSize(bytes, mimeType);
  if (width * height > maxPixels) throw new EngineError('IMAGE_TOO_LARGE');
  if (width === 0 || height === 0) throw new EngineError('CORRUPT_FILE');

  let decoded;
  try {
    decoded =
      mimeType === 'image/png'
        ? PNG.sync.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
        : jpeg.decode(bytes, {
            useTArray: true,
            formatAsRGBA: true,
            tolerantDecoding: false,
            maxResolutionInMP: Math.ceil(maxPixels / 1_000_000),
            maxMemoryUsageInMB: 512,
          });
  } catch {
    throw new EngineError('CORRUPT_FILE');
  }
  if (decoded.width * decoded.height > maxPixels) throw new EngineError('IMAGE_TOO_LARGE');

  const rgba = decoded.data;
  const out = new Uint8Array(decoded.width * decoded.height * 4);
  for (let p = 0; p < out.length; p += 4) {
    const alpha = rgba[p + 3];
    if (alpha === 255) {
      out[p] = rgba[p];
      out[p + 1] = rgba[p + 1];
      out[p + 2] = rgba[p + 2];
    } else {
      const inv = 255 - alpha;
      out[p] = Math.round((rgba[p] * alpha + 255 * inv) / 255);
      out[p + 1] = Math.round((rgba[p + 1] * alpha + 255 * inv) / 255);
      out[p + 2] = Math.round((rgba[p + 2] * alpha + 255 * inv) / 255);
    }
    out[p + 3] = 255;
  }

  const image = { width: decoded.width, height: decoded.height, data: out };
  return mimeType === 'image/jpeg'
    ? applyOrientationRgba(image, readJpegOrientation(bytes))
    : image;
}

/** Converts an RGBA image to 8-bit grayscale luminance. */
export function rgbaToGray(image) {
  const { width, height, data } = image;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
    out[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  return { width, height, data: out };
}

function rotateRgba(image, degrees) {
  if (degrees === 0) return image;
  const { width, height, data } = image;
  const swap = degrees !== 180;
  const outWidth = swap ? height : width;
  const outHeight = swap ? width : height;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let tx = height - 1 - y;
      let ty = x;
      if (degrees === 180) {
        tx = width - 1 - x;
        ty = height - 1 - y;
      } else if (degrees === 270) {
        tx = y;
        ty = width - 1 - x;
      }
      const src = (y * width + x) * 4;
      const dst = (ty * outWidth + tx) * 4;
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
    }
  }
  return { width: outWidth, height: outHeight, data: out };
}

function mirrorRgba(image) {
  const { width, height, data } = image;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const src = (y * width + x) * 4;
      const dst = (y * width + (width - 1 - x)) * 4;
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
    }
  }
  return { width, height, data: out };
}

function applyOrientationRgba(image, orientation) {
  const mirrored = [2, 4, 5, 7].includes(orientation);
  const degrees = { 3: 180, 4: 180, 5: 270, 6: 90, 7: 90, 8: 270 }[orientation] ?? 0;
  return rotateRgba(mirrored ? mirrorRgba(image) : image, degrees);
}

/** Decodes a JPEG/PNG into 8-bit grayscale, with transparency flattened on white. */
export function decodeToGray(bytes, mimeType, maxPixels) {
  const { width, height } = readImageSize(bytes, mimeType);
  if (width * height > maxPixels) throw new EngineError('IMAGE_TOO_LARGE');
  if (width === 0 || height === 0) throw new EngineError('CORRUPT_FILE');

  let decoded;
  try {
    decoded =
      mimeType === 'image/png'
        ? PNG.sync.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
        : jpeg.decode(bytes, {
            useTArray: true,
            formatAsRGBA: true,
            tolerantDecoding: false,
            maxResolutionInMP: Math.ceil(maxPixels / 1_000_000),
            maxMemoryUsageInMB: 512,
          });
  } catch {
    throw new EngineError('CORRUPT_FILE');
  }
  if (decoded.width * decoded.height > maxPixels) throw new EngineError('IMAGE_TOO_LARGE');

  const rgba = decoded.data;
  const data = new Uint8Array(decoded.width * decoded.height);
  for (let i = 0, p = 0; i < data.length; i += 1, p += 4) {
    const alpha = rgba[p + 3];
    const luma = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
    data[i] = alpha === 255 ? luma : (luma * alpha + 255 * (255 - alpha)) / 255;
  }
  const image = { width: decoded.width, height: decoded.height, data };
  return mimeType === 'image/jpeg' ? applyOrientation(image, readJpegOrientation(bytes)) : image;
}

/** Rotates clockwise by 0, 90, 180 or 270 degrees. */
export function rotateGray(image, degrees) {
  if (degrees === 0) return image;
  const { width, height, data } = image;
  const swap = degrees !== 180;
  const outWidth = swap ? height : width;
  const outHeight = swap ? width : height;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let tx = height - 1 - y;
      let ty = x;
      if (degrees === 180) {
        tx = width - 1 - x;
        ty = height - 1 - y;
      } else if (degrees === 270) {
        tx = y;
        ty = width - 1 - x;
      }
      out[ty * outWidth + tx] = data[y * width + x];
    }
  }
  return { width: outWidth, height: outHeight, data: out };
}

function mirrorGray(image) {
  const data = new Uint8Array(image.data.length);
  for (let y = 0; y < image.height; y += 1) {
    const row = y * image.width;
    for (let x = 0; x < image.width; x += 1) {
      data[row + x] = image.data[row + image.width - 1 - x];
    }
  }
  return { ...image, data };
}

function applyOrientation(image, orientation) {
  const mirrored = [2, 4, 5, 7].includes(orientation);
  const degrees = { 3: 180, 4: 180, 5: 270, 6: 90, 7: 90, 8: 270 }[orientation] ?? 0;
  return rotateGray(mirrored ? mirrorGray(image) : image, degrees);
}

/** Area-average downscale or bilinear upscale. */
function resizeGray(image, scale) {
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (scale < 1) {
        const x0 = Math.floor(x / scale);
        const y0 = Math.floor(y / scale);
        const x1 = Math.min(image.width, Math.max(x0 + 1, Math.floor((x + 1) / scale)));
        const y1 = Math.min(image.height, Math.max(y0 + 1, Math.floor((y + 1) / scale)));
        let sum = 0;
        for (let sy = y0; sy < y1; sy += 1) {
          for (let sx = x0; sx < x1; sx += 1) sum += image.data[sy * image.width + sx];
        }
        out[y * width + x] = sum / ((x1 - x0) * (y1 - y0));
      } else {
        const fx = Math.min(image.width - 1, x / scale);
        const fy = Math.min(image.height - 1, y / scale);
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const x1 = Math.min(image.width - 1, x0 + 1);
        const y1 = Math.min(image.height - 1, y0 + 1);
        const dx = fx - x0;
        const dy = fy - y0;
        const top =
          image.data[y0 * image.width + x0] * (1 - dx) + image.data[y0 * image.width + x1] * dx;
        const bottom =
          image.data[y1 * image.width + x0] * (1 - dx) + image.data[y1 * image.width + x1] * dx;
        out[y * width + x] = top * (1 - dy) + bottom * dy;
      }
    }
  }
  return { width, height, data: out };
}

/** Shrinks an image to a pixel budget; smaller images stay as they are. */
export function shrinkGray(image, maxPixels) {
  const pixels = image.width * image.height;
  return pixels <= maxPixels ? image : resizeGray(image, Math.sqrt(maxPixels / pixels));
}

/** Divides by the local background so shadows and dim lighting do not hide text. */
function flattenLighting(image) {
  const { width, height, data } = image;
  const block = 32;
  const cols = Math.ceil(width / block);
  const rows = Math.ceil(height / block);
  const background = new Float32Array(cols * rows);
  const histogram = new Uint32Array(256);
  for (let by = 0; by < rows; by += 1) {
    for (let bx = 0; bx < cols; bx += 1) {
      histogram.fill(0);
      let count = 0;
      const yEnd = Math.min(height, (by + 2) * block);
      const xEnd = Math.min(width, (bx + 2) * block);
      for (let y = Math.max(0, (by - 1) * block); y < yEnd; y += 2) {
        for (let x = Math.max(0, (bx - 1) * block); x < xEnd; x += 2) {
          histogram[data[y * width + x]] += 1;
          count += 1;
        }
      }
      // The 80th percentile is paper, even in a dense text block.
      let seen = 0;
      let level = 255;
      while (level > 0 && seen + histogram[level] < count * 0.2) {
        seen += histogram[level];
        level -= 1;
      }
      background[by * cols + bx] = Math.max(level, 40);
    }
  }
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y += 1) {
    const gy = Math.min(rows - 1, Math.max(0, y / block - 0.5));
    const y0 = Math.floor(gy);
    const y1 = Math.min(rows - 1, y0 + 1);
    const dy = gy - y0;
    for (let x = 0; x < width; x += 1) {
      const gx = Math.min(cols - 1, Math.max(0, x / block - 0.5));
      const x0 = Math.floor(gx);
      const x1 = Math.min(cols - 1, x0 + 1);
      const dx = gx - x0;
      const top = background[y0 * cols + x0] * (1 - dx) + background[y0 * cols + x1] * dx;
      const bottom = background[y1 * cols + x0] * (1 - dx) + background[y1 * cols + x1] * dx;
      const value = (data[y * width + x] * 245) / (top * (1 - dy) + bottom * dy);
      out[y * width + x] = value > 255 ? 255 : value;
    }
  }
  return { width, height, data: out };
}

/** Brings an image to a size Tesseract reads well, within the pixel budget, with even lighting. */
export function prepareForOcr(image, { minWidth, maxPixels }) {
  let scale = 1;
  const shortSide = Math.min(image.width, image.height);
  if (shortSide < minWidth) scale = Math.min(3, minWidth / shortSide);
  const pixels = image.width * image.height * scale * scale;
  if (pixels > maxPixels) scale *= Math.sqrt(maxPixels / pixels);
  const sized = Math.abs(scale - 1) < 0.02 ? image : resizeGray(image, scale);
  return flattenLighting(sized);
}

/** Binary PGM: lossless, trivial to write, and read natively by Leptonica. */
export function toPgm(image) {
  return Buffer.concat([
    Buffer.from(`P5\n${image.width} ${image.height}\n255\n`, 'latin1'),
    image.data,
  ]);
}

/**
 * True if the text lines seem to run vertically: across lines, brightness alternates between text
 * and the gaps between rows, so the direction with the sharper profile is the one lines stack in.
 */
export function looksSideways({ width, height, data }) {
  const rows = new Float64Array(height);
  const columns = new Float64Array(width);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const ink = 255 - data[y * width + x];
      rows[y] += ink / width;
      columns[x] += ink / height;
    }
  }
  const sharpness = (profile) => {
    let sum = 0;
    for (let i = 4; i < profile.length; i += 1) sum += (profile[i] - profile[i - 4]) ** 2;
    return sum / profile.length;
  };
  return sharpness(columns) > sharpness(rows);
}
