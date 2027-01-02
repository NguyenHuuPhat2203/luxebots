export class QrError extends Error {
  override name: string = "QrError";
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

const EC_LEVEL_M_FORMAT: number = 0b00;
const QUIET_ZONE: number = 4;
const N3_PATTERN_A: number = 0b10111010000;
const N3_PATTERN_B: number = 0b00001011101;

function totalDataCodewords(spec: VersionSpec): number {
  return spec.totalCw - spec.ecPerBlock * spec.numBlocks;
}

function maxByteCapacity(spec: VersionSpec): number {
  const countBits: number = spec.version <= 9 ? 8 : 16;
  return Math.floor((totalDataCodewords(spec) * 8 - 4 - countBits) / 8);
}

function selectVersion(byteLen: number): VersionSpec {
  if (byteLen === 0) throw new QrError("QR input must not be empty");
  for (const spec of VERSIONS_M) {
    if (byteLen <= maxByteCapacity(spec)) return spec;
  }
  const last: VersionSpec = VERSIONS_M[VERSIONS_M.length - 1];
  const max: number = maxByteCapacity(last);
  throw new QrError(
    `QR input too large (${byteLen} bytes; max ${max} bytes for Version ${last.version}-M)`,
  );
}

function gfMul(x: number, y: number): number {
  let z: number = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function rsGenerator(degree: number): Uint8Array {
  const coeffs: Uint8Array = new Uint8Array(degree);
  coeffs[degree - 1] = 1;
  let root: number = 1;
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
  const rem: Uint8Array = new Uint8Array(gen.length);
  for (const byte of data) {
    const factor: number = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[rem.length - 1] = 0;
    for (let i = 0; i < gen.length; i++) {
      rem[i] ^= gfMul(gen[i], factor);
    }
  }
  return rem;
}

function packBitsToCodewords(bits: readonly number[], dataCwCount: number): Uint8Array {
  const out: Uint8Array = new Uint8Array(dataCwCount);
  const byteCount: number = bits.length >>> 3;
  for (let i = 0; i < byteCount; i++) {
    let byte: number = 0;
    for (let bit = 0; bit < 8; bit++) byte = (byte << 1) | bits[i * 8 + bit];
    out[i] = byte;
  }
  for (let i = byteCount; i < dataCwCount; i++) {
    out[i] = (i - byteCount) % 2 === 0 ? 0xec : 0x11;
  }
  return out;
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataCwCount: number = totalDataCodewords(spec);
  const capacityBits: number = dataCwCount * 8;
  const bits: number[] = [];

  const pushBits = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const byte of bytes) pushBits(byte, 8);

  const termBits: number = Math.min(4, capacityBits - bits.length);
  pushBits(0, termBits);
  const alignBits: number = (8 - (bits.length % 8)) % 8;
  pushBits(0, alignBits);

  return packBitsToCodewords(bits, dataCwCount);
}

function interleaveBlocks(dataCw: Uint8Array, spec: VersionSpec): Uint8Array {
  const { totalCw, ecPerBlock, numBlocks } = spec;
  const numLong: number = totalCw % numBlocks;
  const numShort: number = numBlocks - numLong;
  const shortDataLen: number = Math.floor(totalCw / numBlocks) - ecPerBlock;
  const maxDataLen: number = shortDataLen + (numLong > 0 ? 1 : 0);
  const gen: Uint8Array = rsGenerator(ecPerBlock);

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset: number = 0;
  for (let blockIndex = 0; blockIndex < numBlocks; blockIndex++) {
    const len: number = blockIndex < numShort ? shortDataLen : shortDataLen + 1;
    const block: Uint8Array = dataCw.subarray(offset, offset + len);
    offset += len;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, gen));
  }

  const out: Uint8Array = new Uint8Array(totalCw);
  let cursor: number = 0;
  for (let i = 0; i < maxDataLen; i++) {
    for (let blockIndex = 0; blockIndex < numBlocks; blockIndex++) {
      if (i < dataBlocks[blockIndex].length) out[cursor++] = dataBlocks[blockIndex][i];
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let blockIndex = 0; blockIndex < numBlocks; blockIndex++) {
      out[cursor++] = ecBlocks[blockIndex][i];
    }
  }
  return out;
}

function bchRemainder(value: number, dataBits: number, poly: number, remBits: number): number {
  let rem: number = value << remBits;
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
  const size: number = modules.length;
  const data: number = (EC_LEVEL_M_FORMAT << 3) | mask;
  const bits: number = ((data << 10) | bchRemainder(data, 5, 0x537, 10)) ^ 0x5412;

  for (let i = 0; i <= 5; i++) setFunction(modules, isFunction, i, 8, ((bits >>> i) & 1) !== 0);
  setFunction(modules, isFunction, 7, 8, ((bits >>> 6) & 1) !== 0);
  setFunction(modules, isFunction, 8, 8, ((bits >>> 7) & 1) !== 0);
  setFunction(modules, isFunction, 8, 7, ((bits >>> 8) & 1) !== 0);
  for (let i = 9; i < 15; i++) {
    setFunction(modules, isFunction, 8, 14 - i, ((bits >>> i) & 1) !== 0);
  }

  for (let i = 0; i < 8; i++) {
    setFunction(modules, isFunction, 8, size - 1 - i, ((bits >>> i) & 1) !== 0);
  }
  for (let i = 8; i < 15; i++) {
    setFunction(modules, isFunction, size - 15 + i, 8, ((bits >>> i) & 1) !== 0);
  }
  setFunction(modules, isFunction, size - 8, 8, true);
}

function drawVersionBits(modules: boolean[][], isFunction: boolean[][], version: number): void {
  if (version < 7) return;
  const size: number = modules.length;
  const bits: number = (version << 12) | bchRemainder(version, 6, 0x1f25, 12);
  for (let i = 0; i < 18; i++) {
    const dark: boolean = ((bits >>> i) & 1) !== 0;
    const row: number = Math.floor(i / 3);
    const col: number = size - 11 + (i % 3);
    setFunction(modules, isFunction, row, col, dark);
    setFunction(modules, isFunction, col, row, dark);
  }
}

function drawFinderAt(
  modules: boolean[][],
  isFunction: boolean[][],
  centerY: number,
  centerX: number,
): void {
  const size: number = modules.length;
  for (let deltaY = -4; deltaY <= 4; deltaY++) {
    for (let deltaX = -4; deltaX <= 4; deltaX++) {
      const row: number = centerY + deltaY;
      const col: number = centerX + deltaX;
      if (row >= 0 && row < size && col >= 0 && col < size) {
        const dist: number = Math.max(Math.abs(deltaX), Math.abs(deltaY));
        setFunction(modules, isFunction, row, col, dist !== 2 && dist !== 4);
      }
    }
  }
}

function drawAlignmentAt(
  modules: boolean[][],
  isFunction: boolean[][],
  centerY: number,
  centerX: number,
): void {
  for (let deltaY = -2; deltaY <= 2; deltaY++) {
    for (let deltaX = -2; deltaX <= 2; deltaX++) {
      const dist: number = Math.max(Math.abs(deltaX), Math.abs(deltaY));
      setFunction(modules, isFunction, centerY + deltaY, centerX + deltaX, dist !== 1);
    }
  }
}

function drawAlignmentPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  centers: readonly number[],
): void {
  const last: number = centers.length - 1;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const overlapsFinder: boolean =
        (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
      if (!overlapsFinder) drawAlignmentAt(modules, isFunction, centers[i], centers[j]);
    }
  }
}

function drawFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  spec: VersionSpec,
): void {
  const size: number = modules.length;
  for (let i = 0; i < size; i++) {
    setFunction(modules, isFunction, 6, i, i % 2 === 0);
    setFunction(modules, isFunction, i, 6, i % 2 === 0);
  }
  const finderCenters: readonly (readonly [number, number])[] = [
    [3, 3],
    [3, size - 4],
    [size - 4, 3],
  ];
  for (const [centerY, centerX] of finderCenters) {
    drawFinderAt(modules, isFunction, centerY, centerX);
  }
  drawAlignmentPatterns(modules, isFunction, spec.align);
  drawFormatBits(modules, isFunction, 0);
  drawVersionBits(modules, isFunction, spec.version);
}

function nextCodewordBit(codewords: Uint8Array, bitIndex: number): boolean {
  if (bitIndex >= codewords.length * 8) return false;
  return ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) !== 0;
}

function fillCodewordColumnPair(
  modules: boolean[][],
  isFunction: boolean[][],
  codewords: Uint8Array,
  right: number,
  upward: boolean,
  startBit: number,
): number {
  const size: number = modules.length;
  let bitIndex: number = startBit;
  for (let vert = 0; vert < size; vert++) {
    const row: number = upward ? size - 1 - vert : vert;
    for (let j = 0; j < 2; j++) {
      const col: number = right - j;
      if (!isFunction[row][col]) {
        modules[row][col] = nextCodewordBit(codewords, bitIndex);
        bitIndex++;
      }
    }
  }
  return bitIndex;
}

function drawCodewords(modules: boolean[][], isFunction: boolean[][], codewords: Uint8Array): void {
  let bitIndex: number = 0;
  let upward: boolean = true;
  for (let right = modules.length - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    bitIndex = fillCodewordColumnPair(modules, isFunction, codewords, right, upward, bitIndex);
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
  const size: number = modules.length;
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!isFunction[row][col] && maskMatches(mask, row, col)) {
        modules[row][col] = !modules[row][col];
      }
    }
  }
}

function scoreLine(size: number, bitAt: (index: number) => boolean): number {
  let penalty: number = 0;
  let runColor: boolean = bitAt(0);
  let runLen: number = 1;
  let windowBits: number = runColor ? 1 : 0;
  for (let i = 1; i < size; i++) {
    const bit: boolean = bitAt(i);
    if (bit === runColor) {
      runLen++;
    } else {
      if (runLen >= 5) penalty += runLen - 2;
      runColor = bit;
      runLen = 1;
    }
    windowBits = ((windowBits << 1) | (bit ? 1 : 0)) & 0x7ff;
    if (i >= 10 && (windowBits === N3_PATTERN_A || windowBits === N3_PATTERN_B)) penalty += 40;
  }
  if (runLen >= 5) penalty += runLen - 2;
  return penalty;
}

function blockPenalty(modules: boolean[][]): number {
  const size: number = modules.length;
  let penalty: number = 0;
  for (let row = 0; row < size - 1; row++) {
    for (let col = 0; col < size - 1; col++) {
      const color: boolean = modules[row][col];
      if (
        color === modules[row][col + 1] &&
        color === modules[row + 1][col] &&
        color === modules[row + 1][col + 1]
      ) {
        penalty += 3;
      }
    }
  }
  return penalty;
}

function balancePenalty(modules: boolean[][]): number {
  const size: number = modules.length;
  let dark: number = 0;
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (modules[row][col]) dark++;
    }
  }
  const total: number = size * size;
  const steps: number = Math.floor(Math.abs(dark * 20 - total * 10) / total);
  return steps * 10;
}

function penaltyScore(modules: boolean[][]): number {
  const size: number = modules.length;
  let penalty: number = 0;
  for (let row = 0; row < size; row++) {
    penalty += scoreLine(size, (col) => modules[row][col]);
  }
  for (let col = 0; col < size; col++) {
    penalty += scoreLine(size, (row) => modules[row][col]);
  }
  return penalty + blockPenalty(modules) + balancePenalty(modules);
}

export function qrMatrix(text: string): QrMatrix {
  const bytes: Uint8Array = new TextEncoder().encode(text);
  const spec: VersionSpec = selectVersion(bytes.length);
  const size: number = spec.version * 4 + 17;

  const dataCw: Uint8Array = encodeDataCodewords(bytes, spec);
  const codewords: Uint8Array = interleaveBlocks(dataCw, spec);

  const modules: boolean[][] = Array.from({ length: size }, (): boolean[] =>
    Array<boolean>(size).fill(false),
  );
  const isFunction: boolean[][] = Array.from({ length: size }, (): boolean[] =>
    Array<boolean>(size).fill(false),
  );

  drawFunctionPatterns(modules, isFunction, spec);
  drawCodewords(modules, isFunction, codewords);

  let bestMask: number = 0;
  let bestPenalty: number = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(modules, isFunction, mask);
    drawFormatBits(modules, isFunction, mask);
    const score: number = penaltyScore(modules);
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

export function qrSvg(text: string): string {
  const { size, modules } = qrMatrix(text);
  const total: number = size + QUIET_ZONE * 2;
  const parts: string[] = [];

  for (let y = 0; y < size; y++) {
    const row: readonly boolean[] = modules[y];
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
