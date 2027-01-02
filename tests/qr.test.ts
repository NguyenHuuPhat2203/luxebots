import assert from "node:assert/strict";
import { test } from "node:test";
import { QrError, type QrMatrix, qrMatrix, qrSvg } from "../src/std/qr.ts";

const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
];

const VERSION_M_BLOCKS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [26, 10, 1],
  [44, 16, 1],
  [70, 26, 1],
  [100, 18, 2],
  [134, 24, 2],
  [172, 16, 4],
  [196, 18, 4],
  [242, 22, 4],
  [292, 22, 5],
  [346, 26, 5],
  [404, 30, 5],
  [466, 22, 8],
  [532, 22, 9],
  [581, 24, 9],
  [655, 24, 10],
  [733, 28, 10],
  [815, 28, 11],
  [901, 26, 13],
];

function isDarkFinderModule(deltaRow: number, deltaCol: number): boolean {
  if (deltaRow < 0 || deltaRow > 6 || deltaCol < 0 || deltaCol > 6) return false;
  if (deltaRow === 0 || deltaRow === 6 || deltaCol === 0 || deltaCol === 6) return true;
  return deltaRow >= 2 && deltaRow <= 4 && deltaCol >= 2 && deltaCol <= 4;
}

function assertFinderAndSeparator(matrix: QrMatrix, topRow: number, leftCol: number): void {
  for (let deltaRow = -1; deltaRow <= 7; deltaRow++) {
    for (let deltaCol = -1; deltaCol <= 7; deltaCol++) {
      const row: number = topRow + deltaRow;
      const col: number = leftCol + deltaCol;
      if (row < 0 || row >= matrix.size || col < 0 || col >= matrix.size) continue;
      assert.equal(
        matrix.modules[row][col],
        isDarkFinderModule(deltaRow, deltaCol),
        `finder/separator mismatch at (${row}, ${col})`,
      );
    }
  }
}

function assertAlignmentAt(matrix: QrMatrix, centerY: number, centerX: number): void {
  for (let deltaY = -2; deltaY <= 2; deltaY++) {
    for (let deltaX = -2; deltaX <= 2; deltaX++) {
      const dist: number = Math.max(Math.abs(deltaX), Math.abs(deltaY));
      assert.equal(
        matrix.modules[centerY + deltaY][centerX + deltaX],
        dist !== 1,
        `alignment mismatch at (${centerY + deltaY}, ${centerX + deltaX}) for v${matrix.version}`,
      );
    }
  }
}

function assertAlignmentPatterns(matrix: QrMatrix): void {
  const centers: readonly number[] = ALIGNMENT_CENTERS[matrix.version];
  const last: number = centers.length - 1;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const overlapsFinder: boolean =
        (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
      if (!overlapsFinder) assertAlignmentAt(matrix, centers[i], centers[j]);
    }
  }
}

function bchRemainder(value: number, dataBits: number, poly: number, remBits: number): number {
  let rem: number = value << remBits;
  for (let bit = dataBits + remBits - 1; bit >= remBits; bit--) {
    if ((rem & (1 << bit)) !== 0) rem ^= poly << (bit - remBits);
  }
  return rem;
}

function readFormatInfo(matrix: QrMatrix): { ecLevel: number; mask: number } {
  const { size, modules } = matrix;
  let copy1: number = 0;
  for (let i = 0; i <= 5; i++) copy1 |= (modules[i][8] ? 1 : 0) << i;
  copy1 |= (modules[7][8] ? 1 : 0) << 6;
  copy1 |= (modules[8][8] ? 1 : 0) << 7;
  copy1 |= (modules[8][7] ? 1 : 0) << 8;
  for (let i = 9; i < 15; i++) copy1 |= (modules[8][14 - i] ? 1 : 0) << i;

  let copy2: number = 0;
  for (let i = 0; i < 8; i++) copy2 |= (modules[8][size - 1 - i] ? 1 : 0) << i;
  for (let i = 8; i < 15; i++) copy2 |= (modules[size - 15 + i][8] ? 1 : 0) << i;

  assert.equal(copy1, copy2, "format info copies must match");
  const unmasked: number = copy1 ^ 0x5412;
  const data: number = unmasked >>> 10;
  const rem: number = unmasked & 0x3ff;
  assert.equal(rem, bchRemainder(data, 5, 0x537, 10), "format info BCH(15,5) check failed");
  return { ecLevel: (data >>> 3) & 0x3, mask: data & 0x7 };
}

function assertVersionInfo(matrix: QrMatrix): void {
  if (matrix.version < 7) return;
  const { size, modules } = matrix;
  let topRight: number = 0;
  let bottomLeft: number = 0;
  for (let i = 0; i < 18; i++) {
    const row: number = Math.floor(i / 3);
    const col: number = size - 11 + (i % 3);
    if (modules[row][col]) topRight |= 1 << i;
    if (modules[col][row]) bottomLeft |= 1 << i;
  }
  assert.equal(topRight, bottomLeft, "version info copies must match");
  const decodedVersion: number = topRight >>> 12;
  assert.equal(decodedVersion, matrix.version);
  assert.equal(
    topRight & 0xfff,
    bchRemainder(matrix.version, 6, 0x1f25, 12),
    "version info BCH(18,6) check failed",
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

function evalPoly(coeffs: Uint8Array, x: number): number {
  let acc: number = 0;
  for (const coeff of coeffs) acc = gfMul(acc, x) ^ coeff;
  return acc;
}

function maskBit(mask: number, row: number, col: number): boolean {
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
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      throw new Error(`unexpected mask ${mask}`);
  }
}

function markRect(
  mask: boolean[][],
  rowStart: number,
  rowEnd: number,
  colStart: number,
  colEnd: number,
): void {
  for (let row = rowStart; row < rowEnd; row++) {
    for (let col = colStart; col < colEnd; col++) mask[row][col] = true;
  }
}

function markAlignmentMask(mask: boolean[][], version: number): void {
  const centers: readonly number[] = ALIGNMENT_CENTERS[version];
  const last: number = centers.length - 1;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const overlapsFinder: boolean =
        (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
      if (!overlapsFinder) {
        markRect(mask, centers[i] - 2, centers[i] + 3, centers[j] - 2, centers[j] + 3);
      }
    }
  }
}

function functionMaskFor(version: number, size: number): boolean[][] {
  const mask: boolean[][] = Array.from({ length: size }, (): boolean[] =>
    Array<boolean>(size).fill(false),
  );
  markRect(mask, 0, 9, 0, 9);
  markRect(mask, 0, 9, size - 8, size);
  markRect(mask, size - 8, size, 0, 9);
  for (let i = 0; i < size; i++) {
    mask[6][i] = true;
    mask[i][6] = true;
  }
  markAlignmentMask(mask, version);
  if (version >= 7) {
    markRect(mask, 0, 6, size - 11, size - 8);
    markRect(mask, size - 11, size - 8, 0, 6);
  }
  return mask;
}

function extractColumnPairBits(
  matrix: QrMatrix,
  isFunction: boolean[][],
  mask: number,
  right: number,
  upward: boolean,
  rawBits: number[],
): void {
  for (let vert = 0; vert < matrix.size; vert++) {
    const row: number = upward ? matrix.size - 1 - vert : vert;
    for (let j = 0; j < 2; j++) {
      const col: number = right - j;
      if (!isFunction[row][col]) {
        const bit: boolean = matrix.modules[row][col] !== maskBit(mask, row, col);
        rawBits.push(bit ? 1 : 0);
      }
    }
  }
}

function extractRawBits(matrix: QrMatrix, isFunction: boolean[][], mask: number): number[] {
  const rawBits: number[] = [];
  let upward: boolean = true;
  for (let right = matrix.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    extractColumnPairBits(matrix, isFunction, mask, right, upward, rawBits);
    upward = !upward;
  }
  return rawBits;
}

function verifyBlockSyndromes(
  dataBlocks: readonly Uint8Array[],
  ecBlocks: readonly Uint8Array[],
  version: number,
  ecPerBlock: number,
): void {
  for (let blockIndex = 0; blockIndex < dataBlocks.length; blockIndex++) {
    const full: Uint8Array = new Uint8Array(dataBlocks[blockIndex].length + ecPerBlock);
    full.set(dataBlocks[blockIndex], 0);
    full.set(ecBlocks[blockIndex], dataBlocks[blockIndex].length);
    let root: number = 1;
    for (let rootIndex = 0; rootIndex < ecPerBlock; rootIndex++) {
      assert.equal(
        evalPoly(full, root),
        0,
        `v${version} block ${blockIndex} RS syndrome ${rootIndex} non-zero`,
      );
      root = gfMul(root, 0x02);
    }
  }
}

function deinterleaveAndVerifyBlocks(
  codewords: Uint8Array,
  version: number,
  spec: readonly [number, number, number],
): Uint8Array {
  const [totalCw, ecPerBlock, numBlocks] = spec;
  const numLong: number = totalCw % numBlocks;
  const numShort: number = numBlocks - numLong;
  const shortDataLen: number = Math.floor(totalCw / numBlocks) - ecPerBlock;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let blockIndex = 0; blockIndex < numBlocks; blockIndex++) {
    dataBlocks.push(new Uint8Array(blockIndex < numShort ? shortDataLen : shortDataLen + 1));
    ecBlocks.push(new Uint8Array(ecPerBlock));
  }

  let cursor: number = 0;
  for (let i = 0; i < shortDataLen + (numLong > 0 ? 1 : 0); i++) {
    for (let blockIndex = 0; blockIndex < numBlocks; blockIndex++) {
      if (i < dataBlocks[blockIndex].length) dataBlocks[blockIndex][i] = codewords[cursor++];
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let blockIndex = 0; blockIndex < numBlocks; blockIndex++) {
      ecBlocks[blockIndex][i] = codewords[cursor++];
    }
  }
  assert.equal(cursor, totalCw);
  verifyBlockSyndromes(dataBlocks, ecBlocks, version, ecPerBlock);

  const totalData: number = dataBlocks.reduce((acc, blk) => acc + blk.length, 0);
  const dataCodewords: Uint8Array = new Uint8Array(totalData);
  let offset: number = 0;
  for (const blk of dataBlocks) {
    dataCodewords.set(blk, offset);
    offset += blk.length;
  }
  return dataCodewords;
}

function parseByteModeText(dataCodewords: Uint8Array, version: number): string {
  const totalData: number = dataCodewords.length;
  const readBits = (pos: number, len: number): number => {
    let val: number = 0;
    for (let i = 0; i < len; i++) {
      const bitIndex: number = pos + i;
      const bit: number = (dataCodewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
      val = (val << 1) | bit;
    }
    return val;
  };

  let bitPos: number = 0;
  const mode: number = readBits(bitPos, 4);
  bitPos += 4;
  assert.equal(mode, 0b0100, "expected Byte mode (0100)");
  const countBits: number = version <= 9 ? 8 : 16;
  const byteLen: number = readBits(bitPos, countBits);
  bitPos += countBits;

  const outBytes: Uint8Array = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    outBytes[i] = readBits(bitPos, 8);
    bitPos += 8;
  }

  const termLen: number = Math.min(4, totalData * 8 - bitPos);
  assert.equal(readBits(bitPos, termLen), 0, "terminator bits must be 0");
  bitPos += termLen;
  const alignPad: number = (8 - (bitPos % 8)) % 8;
  assert.equal(readBits(bitPos, alignPad), 0, "byte-boundary pad bits must be 0");
  bitPos += alignPad;
  let padIdx: number = 0;
  while (bitPos < totalData * 8) {
    assert.equal(readBits(bitPos, 8), padIdx % 2 === 0 ? 0xec : 0x11, "unexpected pad codeword");
    bitPos += 8;
    padIdx++;
  }

  return new TextDecoder().decode(outBytes);
}

function decodeAndVerifyQr(matrix: QrMatrix): { text: string; dataCodewords: Uint8Array } {
  const { ecLevel, mask } = readFormatInfo(matrix);
  assert.equal(ecLevel, 0b00, "expected ECC Level M (00)");
  assertVersionInfo(matrix);

  const isFunction: boolean[][] = functionMaskFor(matrix.version, matrix.size);
  const spec: readonly [number, number, number] = VERSION_M_BLOCKS[matrix.version];
  const totalCw: number = spec[0];
  const rawBits: number[] = extractRawBits(matrix, isFunction, mask);

  const codewords: Uint8Array = new Uint8Array(totalCw);
  for (let i = 0; i < totalCw; i++) {
    let byte: number = 0;
    for (let bit = 0; bit < 8; bit++) byte = (byte << 1) | rawBits[i * 8 + bit];
    codewords[i] = byte;
  }
  for (let i = totalCw * 8; i < rawBits.length; i++) {
    assert.equal(rawBits[i], 0, `remainder bit ${i - totalCw * 8} must be 0`);
  }

  const dataCodewords: Uint8Array = deinterleaveAndVerifyBlocks(codewords, matrix.version, spec);
  return { text: parseByteModeText(dataCodewords, matrix.version), dataCodewords };
}

test("test_qrMatrix_encodes_short_utf8_and_full_pair_urls_with_valid_finder_and_timing_patterns", () => {
  const cases: readonly { label: string; input: string; expectedVersion: number }[] = [
    { label: "short ascii", input: "hello", expectedVersion: 1 },
    { label: "vietnamese utf8", input: "Đăng nhập", expectedVersion: 1 },
    {
      label: "full pair url (~243 bytes)",
      input: `https://mobile.example.com/#pair=${"A".repeat(210)}`,
      expectedVersion: 11,
    },
    { label: "v12 max capacity (287 bytes)", input: "Z".repeat(287), expectedVersion: 12 },
    {
      label: "real #pair= url with tailnet host (~320 bytes)",
      input: `https://mobile.example.com/#pair=${"A".repeat(287)}`,
      expectedVersion: 13,
    },
    { label: "v18 max capacity (560 bytes)", input: "Z".repeat(560), expectedVersion: 18 },
  ];

  for (const testCase of cases) {
    const matrix: QrMatrix = qrMatrix(testCase.input);
    assert.equal(matrix.version, testCase.expectedVersion, `${testCase.label}: unexpected version`);
    assert.equal(matrix.size, matrix.version * 4 + 17, `${testCase.label}: unexpected size`);
    assert.equal(matrix.modules.length, matrix.size);
    for (const row of matrix.modules) assert.equal(row.length, matrix.size);

    assertFinderAndSeparator(matrix, 0, 0);
    assertFinderAndSeparator(matrix, 0, matrix.size - 7);
    assertFinderAndSeparator(matrix, matrix.size - 7, 0);

    for (let i = 8; i < matrix.size - 8; i++) {
      assert.equal(
        matrix.modules[6][i],
        i % 2 === 0,
        `${testCase.label}: row timing mismatch at col ${i}`,
      );
      assert.equal(
        matrix.modules[i][6],
        i % 2 === 0,
        `${testCase.label}: col timing mismatch at row ${i}`,
      );
    }

    assert.equal(
      matrix.modules[matrix.size - 8][8],
      true,
      `${testCase.label}: dark module must be true`,
    );

    assertAlignmentPatterns(matrix);
    assertVersionInfo(matrix);
    const decoded = decodeAndVerifyQr(matrix);
    assert.equal(decoded.text, testCase.input, `${testCase.label}: decoded payload mismatch`);
  }

  assert.throws(() => qrMatrix(""), QrError);
  assert.throws(() => qrMatrix("x".repeat(561)), QrError);
  assert.throws(() => qrMatrix("x".repeat(700)), QrError);
});

test("test_qrMatrix_round_trips_byte_mode_and_reed_solomon_syndromes_across_all_18_versions", () => {
  const capacities: readonly number[] = [
    14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560,
  ];
  for (let i = 0; i < capacities.length; i++) {
    const version: number = i + 1;
    const len: number = capacities[i];
    const text: string = `v${version}:`.padEnd(len, "0123456789abcdef");
    const matrix: QrMatrix = qrMatrix(text);
    assert.equal(matrix.version, version, `expected version ${version} for ${len} bytes`);
    assertAlignmentPatterns(matrix);
    const { text: decoded } = decodeAndVerifyQr(matrix);
    assert.equal(decoded, text, `round-trip mismatch on version ${version}`);
  }

  const hello = decodeAndVerifyQr(qrMatrix("hello"));
  assert.deepEqual(
    [...hello.dataCodewords],
    [
      0x40, 0x56, 0x86, 0x56, 0xc6, 0xc6, 0xf0, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11,
      0xec,
    ],
  );
});

test("test_qrSvg_produces_valid_self_contained_svg_with_quiet_zone", () => {
  const url: string = `https://mobile.example.com/#pair=${"B".repeat(210)}`;
  const matrix: QrMatrix = qrMatrix(url);
  const svg: string = qrSvg(url);
  const total: number = matrix.size + 8;

  assert.ok(svg.startsWith("<svg "), "must start with <svg");
  assert.ok(svg.endsWith("</svg>"), "must end with </svg>");
  assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes(`viewBox="0 0 ${total} ${total}"`));
  assert.ok(svg.includes(`<rect width="${total}" height="${total}" fill="#ffffff"/>`));
  assert.ok(svg.includes('<path fill="#000000" d="'));
  assert.equal(svg.toLowerCase().includes("<script"), false, "SVG must not contain scripts");
  assert.equal(svg, qrSvg(url), "qrSvg must be deterministic");

  const darkCoords: number[][] = [...svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((match) => [
    Number(match[1]),
    Number(match[2]),
  ]);
  let expectedDark: number = 0;
  for (let row = 0; row < matrix.size; row++) {
    for (let col = 0; col < matrix.size; col++) {
      if (matrix.modules[row][col]) expectedDark++;
    }
  }
  assert.equal(darkCoords.length, expectedDark, "SVG dark module count must match matrix");
  for (const [x, y] of darkCoords) {
    assert.ok(x >= 4 && x < matrix.size + 4, `x=${x} violated 4-module quiet zone`);
    assert.ok(y >= 4 && y < matrix.size + 4, `y=${y} violated 4-module quiet zone`);
    assert.equal(
      matrix.modules[y - 4][x - 4],
      true,
      `SVG module at (${x},${y}) not dark in matrix`,
    );
  }

  assert.throws(() => qrSvg(""), QrError);
});
