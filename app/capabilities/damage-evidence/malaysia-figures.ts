import { inflateSync } from 'node:zlib';

// Only for the two SHA-256-pinned originals in malaysia-2015.ts. Both charts
// are embedded DeviceRGB images with 8-bit channels and no PDF predictor.
const figures = {
  'my-2015-study': {
    offset: 703219,
    length: 90836,
    width: 1000,
    height: 554,
    columns: [889, 911, 935],
    ticksX: 84,
    first: 83,
    last: 122,
    ticks: [
      23, 24, 85, 86, 148, 149, 210, 211, 271, 272, 334, 335, 396, 397, 458,
      459, 521, 522,
    ],
  },
  'my-2015-thesis': {
    offset: 3217550,
    length: 17197,
    width: 565,
    height: 275,
    columns: [495, 510, 525],
    ticksX: 47,
    first: 49,
    last: 66,
    ticks: [23, 78, 132, 187, 242],
  },
} as const;

function dimensions(key: keyof typeof figures) {
  const { first, last, ticks } = figures[key];
  const n = ticks.length;
  // The paper uses a pair of adjacent pixel rows per tick.
  const scale =
    n === 5
      ? ticks[n - 1]! - ticks[0]
      : (ticks[n - 1]! + ticks[n - 2]! - ticks[0] - ticks[1]) / 2;
  return { segment: last - first + 1, scale };
}

export const studyFigure = dimensions('my-2015-study');
export const thesisFigure = dimensions('my-2015-thesis');

/** Recheck the Malaysia segment and axis independently of PDF metadata or text. */
export function verifyMalaysiaFigure(source: string, raw: Uint8Array) {
  if (source !== 'my-2015-study' && source !== 'my-2015-thesis') return;
  const { offset, length, width, height, columns, ticksX, first, last, ticks } =
    figures[source];
  const maxOutputLength = width * height * 3;
  const image = inflateSync(raw.subarray(offset, offset + length), {
    maxOutputLength,
  });
  if (image.length !== maxOutputLength)
    throw new Error('Unexpected Malaysia chart size.');
  const pixel = (x: number, y: number) => {
    const i = (y * width + x) * 3;
    return [image[i]!, image[i + 1]!, image[i + 2]!] as const;
  };
  for (let y = 0; y < height; y++) {
    const black = Math.max(...pixel(ticksX, y)) < 135;
    if (black !== ticks.some((row) => row === y))
      throw new Error('Malaysia chart axis mismatch.');
    for (const x of columns) {
      const [r, g, b] = pixel(x, y);
      const purple = r > 90 && r < 170 && g < 55 && b > 95 && b < 170;
      if (purple !== (y >= first && y <= last))
        throw new Error('Malaysia chart segment mismatch.');
    }
  }
}
