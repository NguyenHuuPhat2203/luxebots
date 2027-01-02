/**
 * Pure ISO 18004 QR code matrix and SVG encoder (Byte mode, ECC Level M, Versions 1-18).
 * Supports up to 560 UTF-8 bytes with zero imports and zero third-party dependencies.
 */

export class QrError extends Error {
  override name = "QrError";
}

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly modules: readonly (readonly boolean[])[];
}

interface VersionSpec {
  readonly version: number;
  readonly totalCw: number;
  readonly ecPerBlock: number;
  readonly numBlocks: number;
  readonly align: readonly number[];
}

// ISO 18004 Table 9 & Annex E for ECC Level M, Versions 1-18 (max Byte capacity: 560 bytes).
const VERSIONS_M: readonly VersionSpec[] = [
  { version: 1, totalCw: 26, ecPerBlock: 10, numBlocks: 1, align: [] },
  { version: 2, totalCw: 44, ecPerBlock: 16, numBlocks: 1, align: [6, 18] },
  { version: 3, totalCw: 70, ecPerBlock: 26, numBlocks: 1, align: [6, 22] },
  { version: 4, totalCw: 100, ecPerBlock: 18, numBlocks: 2, align: [6, 26] },
  { version: 5, totalCw: 134, ecPerBlock: 24, numBlocks: 2, align: [6, 30] },
  { version: 6, totalCw: 172, ecPerBlock: 16, numBlocks: 4, align: [6, 34] },
  { version: 7, totalCw: 196, ecPerBlock: 18, numBlocks: 4, align: [6, 22, 38] },
  { version: 8, totalCw: 242, ecPerBlock: 22, numBlocks: 4, align: [6, 24, 42] },
  { version: 9, totalCw: 292, ecPerBlock: 22, numBlocks: 5, align: [6, 26, 46] },
  { version: 10, totalCw: 346, ecPerBlock: 26, numBlocks: 5, align: [6, 28, 50] },
  { version: 11, totalCw: 404, ecPerBlock: 30, numBlocks: 5, align: [6, 30, 54] },
  { version: 12, totalCw: 466, ecPerBlock: 22, numBlocks: 8, align: [6, 32, 58] },
  { version: 13, totalCw: 532, ecPerBlock: 22, numBlocks: 9, align: [6, 34, 62] },
  { version: 14, totalCw: 581, ecPerBlock: 24, numBlocks: 9, align: [6, 26, 46, 66] },
  { version: 15, totalCw: 655, ecPerBlock: 24, numBlocks: 10, align: [6, 26, 48, 70] },
  { version: 16, totalCw: 733, ecPerBlock: 28, numBlocks: 10, align: [6, 26, 50, 74] },
  { version: 17, totalCw: 815, ecPerBlock: 28, numBlocks: 11, align: [6, 30, 54, 78] },
  { version: 18, totalCw: 901, ecPerBlock: 26, numBlocks: 13, align: [6, 30, 56, 82] },
];

const EC_LEVEL_M_FORMAT = 0b00;
const QUIET_ZONE = 4;
const N3_PATTERN_A = 0b10111010000;
const N3_PATTERN_B = 0b00001011101;

function totalDataCodewords(spec: VersionSpec): number {
  return spec.totalCw - spec.ecPerBlock * spec.numBlocks;
}

function maxByteCapacity(spec: VersionSpec): number {
  const countBits = spec.version <= 9 ? 8 : 16;
  return Math.floor((totalDataCodewords(spec) * 8 - 4 - countBits) / 8);
}

function selectVersion(byteLen: number): VersionSpec {
  if (byteLen === 0) throw new QrError("QR input must not be empty");
  for (const spec of VERSIONS_M) {
    if (byteLen <= maxByteCapacity(spec)) return spec;
  }
  const last = VERSIONS_M[VERSIONS_M.length - 1];
  const max = maxByteCapacity(last);
  throw new QrError(
    `QR input too large (${byteLen} bytes; max ${max} bytes for Version ${last.version}-M)`,
  );
}

/** GF(256) multiplication modulo primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d). */
function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

/** Monic Reed-Solomon generator polynomial coefficients (leading x^degree term omitted). */
function rsGenerator(degree: number): Uint8Array {
  const coeffs = new Uint8Array(degree);
  coeffs[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      coeffs[j] = gfMul(coeffs[j], root);
      if (j + 1 < degree) coeffs[j] ^= coeffs[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return coeffs;
}

function rsRemainder(data: Uint8Array, gen: Uint8Array): Uint8Array {
  const rem = new Uint8Array(gen.length);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[rem.length - 1] = 0;
    for (let i = 0; i < gen.length; i++) {
      rem[i] ^= gfMul(gen[i], factor);
    }
  }
  return rem;
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataCwCount = totalDataCodewords(spec);
  const capacityBits = dataCwCount * 8;
  const bits: number[] = [];

  const pushBits = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator (0100) + character count (8 bits for V1-V9, 16 bits for V10-V18)
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  // Terminator (up to 4 zero bits) and zero-pad to byte boundary
  const termBits = Math.min(4, capacityBits - bits.length);
  pushBits(0, termBits);
  const alignBits = (8 - (bits.length % 8)) % 8;
  pushBits(0, alignBits);

  const out = new Uint8Array(dataCwCount);
  const byteCount = bits.length >>> 3;
  for (let i = 0; i < byteCount; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b];
    out[i] = byte;
  }

  // Fill remaining capacity with alternating ISO 18004 pad bytes 0xEC / 0x11
  for (let i = byteCount; i < dataCwCount; i++) {
    out[i] = (i - byteCount) % 2 === 0 ? 0xec : 0x11;
  }
  return out;
}

function interleaveBlocks(dataCw: Uint8Array, spec: VersionSpec): Uint8Array {
  const { totalCw, ecPerBlock, numBlocks } = spec;
  const numLong = totalCw % numBlocks;
  const numShort = numBlocks - numLong;
  const shortDataLen = Math.floor(totalCw / numBlocks) - ecPerBlock;
  const maxDataLen = shortDataLen + (numLong > 0 ? 1 : 0);
  const gen = rsGenerator(ecPerBlock);

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < numBlocks; b++) {
    const len = b < numShort ? shortDataLen : shortDataLen + 1;
    const block = dataCw.subarray(offset, offset + len);
    offset += len;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, gen));
  }

  const out = new Uint8Array(totalCw);
  let cursor = 0;
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < dataBlocks[b].length) out[cursor++] = dataBlocks[b][i];
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) {
      out[cursor++] = ecBlocks[b][i];
    }
  }
  return out;
}

function bchRemainder(value: number, dataBits: number, poly: number, remBits: number): number {
  let rem = value << remBits;
  for (let bit = dataBits + remBits - 1; bit >= remBits; bit--) {
    if ((rem & (1 << bit)) !== 0) rem ^= poly << (bit - remBits);
  }
  return rem;
}

function setFunction(
  modules: boolean[][],
  isFunction: boolean[][],
  row: number,
  col: number,
  dark: boolean,
): void {
  modules[row][col] = dark;
  isFunction[row][col] = true;
}

function drawFormatBits(modules: boolean[][], isFunction: boolean[][], mask: number): void {
  const size = modules.length;
  const data = (EC_LEVEL_M_FORMAT << 3) | mask;
  const bits = ((data << 10) | bchRemainder(data, 5, 0x537, 10)) ^ 0x5412;

  // First copy around top-left finder
  for (let i = 0; i <= 5; i++) setFunction(modules, isFunction, i, 8, ((bits >>> i) & 1) !== 0);
  setFunction(modules, isFunction, 7, 8, ((bits >>> 6) & 1) !== 0);
  setFunction(modules, isFunction, 8, 8, ((bits >>> 7) & 1) !== 0);
  setFunction(modules, isFunction, 8, 7, ((bits >>> 8) & 1) !== 0);
  for (let i = 9; i < 15; i++) {
    setFunction(modules, isFunction, 8, 14 - i, ((bits >>> i) & 1) !== 0);
  }

  // Second copy split across top-right and bottom-left finders
  for (let i = 0; i < 8; i++) {
    setFunction(modules, isFunction, 8, size - 1 - i, ((bits >>> i) & 1) !== 0);
  }
  for (let i = 8; i < 15; i++) {
    setFunction(modules, isFunction, size - 15 + i, 8, ((bits >>> i) & 1) !== 0);
  }
  // Always-dark module at (4*version + 9, 8) = (size - 8, 8)
  setFunction(modules, isFunction, size - 8, 8, true);
}

function drawVersionBits(modules: boolean[][], isFunction: boolean[][], version: number): void {
  if (version < 7) return;
  const size = modules.length;
  const bits = (version << 12) | bchRemainder(version, 6, 0x1f25, 12);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) !== 0;
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    setFunction(modules, isFunction, a, b, dark);
    setFunction(modules, isFunction, b, a, dark);
  }
}

function drawFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  spec: VersionSpec,
): void {
  const size = modules.length;

  // Alternating timing patterns on row 6 and col 6
  for (let i = 0; i < size; i++) {
    setFunction(modules, isFunction, 6, i, i % 2 === 0);
    setFunction(modules, isFunction, i, 6, i % 2 === 0);
  }

  // Three 7x7 finder patterns with 1-module white separators
  const finderCenters: readonly (readonly [number, number])[] = [
    [3, 3],
    [3, size - 4],
    [size - 4, 3],
  ];
  for (const [cy, cx] of finderCenters) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const r = cy + dy;
        const c = cx + dx;
        if (r >= 0 && r < size && c >= 0 && c < size) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFunction(modules, isFunction, r, c, dist !== 2 && dist !== 4);
        }
      }
    }
  }

  // 5x5 alignment patterns (skipping the three positions overlapping finder patterns)
  const centers = spec.align;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue;
      }
      const cy = centers[i];
      const cx = centers[j];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFunction(modules, isFunction, cy + dy, cx + dx, dist !== 1);
        }
      }
    }
  }

  // Reserve format info strips and draw version info blocks
  drawFormatBits(modules, isFunction, 0);
  drawVersionBits(modules, isFunction, spec.version);
}

function drawCodewords(modules: boolean[][], isFunction: boolean[][], codewords: Uint8Array): void {
  const size = modules.length;
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column 6
    for (let vert = 0; vert < size; vert++) {
      const row = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        if (!isFunction[row][col]) {
          let dark = false;
          if (bitIndex < totalBits) {
            dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) !== 0;
            bitIndex++;
          }
          modules[row][col] = dark;
        }
      }
    }
    upward = !upward;
  }
}

function maskMatches(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function applyMask(modules: boolean[][], isFunction: boolean[][], mask: number): void {
  const size = modules.length;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunction[r][c] && maskMatches(mask, r, c)) {
        modules[r][c] = !modules[r][c];
      }
    }
  }
}

/** ISO 18004 Section 7.8.3.1 penalty score across rules N1-N4. */
function penaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let penalty = 0;

  // N1 (runs >= 5) and N3 (1:1:3:1:1 finder-like runs) along rows
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    let window = runColor ? 1 : 0;
    for (let c = 1; c < size; c++) {
      const bit = modules[r][c];
      if (bit === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += runLen - 2;
        runColor = bit;
        runLen = 1;
      }
      window = ((window << 1) | (bit ? 1 : 0)) & 0x7ff;
      if (c >= 10 && (window === N3_PATTERN_A || window === N3_PATTERN_B)) penalty += 40;
    }
    if (runLen >= 5) penalty += runLen - 2;
  }

  // N1 and N3 along columns
  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c];
    let runLen = 1;
    let window = runColor ? 1 : 0;
    for (let r = 1; r < size; r++) {
      const bit = modules[r][c];
      if (bit === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += runLen - 2;
        runColor = bit;
        runLen = 1;
      }
      window = ((window << 1) | (bit ? 1 : 0)) & 0x7ff;
      if (r >= 10 && (window === N3_PATTERN_A || window === N3_PATTERN_B)) penalty += 40;
    }
    if (runLen >= 5) penalty += runLen - 2;
  }

  // N2 (2x2 same-color blocks)
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = modules[r][c];
      if (
        color === modules[r][c + 1] &&
        color === modules[r + 1][c] &&
        color === modules[r + 1][c + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // N4 (dark/light balance around 50%)
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) dark++;
    }
  }
  const total = size * size;
  const k = Math.floor(Math.abs(dark * 20 - total * 10) / total);
  penalty += k * 10;

  return penalty;
}

/** Encode UTF-8 text into a standard ISO 18004 Byte-mode ECC-M QR matrix (Versions 1-18). */
export function qrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  const size = spec.version * 4 + 17;

  const dataCw = encodeDataCodewords(bytes, spec);
  const codewords = interleaveBlocks(dataCw, spec);

  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunction = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  drawFunctionPatterns(modules, isFunction, spec);
  drawCodewords(modules, isFunction, codewords);

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(modules, isFunction, mask);
    drawFormatBits(modules, isFunction, mask);
    const score = penaltyScore(modules);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestMask = mask;
    }
    applyMask(modules, isFunction, mask);
  }

  applyMask(modules, isFunction, bestMask);
  drawFormatBits(modules, isFunction, bestMask);

  return { version: spec.version, size, modules };
}

/** Render UTF-8 text as a self-contained SVG QR code with a 4-module white quiet zone. */
export function qrSvg(text: string): string {
  const { size, modules } = qrMatrix(text);
  const total = size + QUIET_ZONE * 2;
  const parts: string[] = [];

  for (let y = 0; y < size; y++) {
    const row = modules[y];
    for (let x = 0; x < size; x++) {
      if (row[x]) parts.push(`M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`);
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
    `shape-rendering="crispEdges" role="img" aria-label="QR code">` +
    `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
    `<path fill="#000000" d="${parts.join("")}"/></svg>`
  );
}
