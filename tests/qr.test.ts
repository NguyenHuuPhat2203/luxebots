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

// ISO 18004 Table 9 for ECC Level M, Versions 1-18: [totalCodewords, ecPerBlock, numBlocks]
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

function assertFinderAndSeparator(m: QrMatrix, topRow: number, leftCol: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = topRow + dr;
      const c = leftCol + dc;
      if (r < 0 || r >= m.size || c < 0 || c >= m.size) continue;
      const expected =
        dr >= 0 &&
        dr <= 6 &&
        dc >= 0 &&
        dc <= 6 &&
        (dr === 0 ||
          dr === 6 ||
          dc === 0 ||
          dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      assert.equal(m.modules[r][c], expected, `finder/separator mismatch at (${r}, ${c})`);
    }
  }
}

function assertAlignmentPatterns(m: QrMatrix): void {
  const centers = ALIGNMENT_CENTERS[m.version];
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const overlapsFinder =
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0);
      if (overlapsFinder) continue;
      const cy = centers[i];
      const cx = centers[j];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          assert.equal(
            m.modules[cy + dy][cx + dx],
            dist !== 1,
            `alignment mismatch at (${cy + dy}, ${cx + dx}) for v${m.version}`,
          );
        }
      }
    }
  }
}

function bchRemainder(value: number, dataBits: number, poly: number, remBits: number): number {
  let rem = value << remBits;
  for (let bit = dataBits + remBits - 1; bit >= remBits; bit--) {
    if ((rem & (1 << bit)) !== 0) rem ^= poly << (bit - remBits);
  }
  return rem;
}

function readFormatInfo(m: QrMatrix): { ecLevel: number; mask: number } {
  const { size, modules } = m;
  let copy1 = 0;
  for (let i = 0; i <= 5; i++) copy1 |= (modules[i][8] ? 1 : 0) << i;
  copy1 |= (modules[7][8] ? 1 : 0) << 6;
  copy1 |= (modules[8][8] ? 1 : 0) << 7;
  copy1 |= (modules[8][7] ? 1 : 0) << 8;
  for (let i = 9; i < 15; i++) copy1 |= (modules[8][14 - i] ? 1 : 0) << i;

  let copy2 = 0;
  for (let i = 0; i < 8; i++) copy2 |= (modules[8][size - 1 - i] ? 1 : 0) << i;
  for (let i = 8; i < 15; i++) copy2 |= (modules[size - 15 + i][8] ? 1 : 0) << i;

  assert.equal(copy1, copy2, "format info copies must match");
  const unmasked = copy1 ^ 0x5412;
  const data = unmasked >>> 10;
  const rem = unmasked & 0x3ff;
  assert.equal(rem, bchRemainder(data, 5, 0x537, 10), "format info BCH(15,5) check failed");
  return { ecLevel: (data >>> 3) & 0x3, mask: data & 0x7 };
}

function assertVersionInfo(m: QrMatrix): void {
  if (m.version < 7) return;
  const { size, modules } = m;
  let topRight = 0;
  let bottomLeft = 0;
  for (let i = 0; i < 18; i++) {
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    if (modules[a][b]) topRight |= 1 << i;
    if (modules[b][a]) bottomLeft |= 1 << i;
  }
  assert.equal(topRight, bottomLeft, "version info copies must match");
  const decodedVersion = topRight >>> 12;
  assert.equal(decodedVersion, m.version);
  assert.equal(
    topRight & 0xfff,
    bchRemainder(m.version, 6, 0x1f25, 12),
    "version info BCH(18,6) check failed",
  );
}

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function evalPoly(coeffs: Uint8Array, x: number): number {
  let acc = 0;
  for (const c of coeffs) acc = gfMul(acc, x) ^ c;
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

function functionMaskFor(version: number, size: number): boolean[][] {
  const fn = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  // Finders + separators + format strips + dark module
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) fn[r][c] = true;
  }
  for (let r = 0; r < 9; r++) {
    for (let c = size - 8; c < size; c++) fn[r][c] = true;
  }
  for (let r = size - 8; r < size; r++) {
    for (let c = 0; c < 9; c++) fn[r][c] = true;
  }
  // Timing patterns
  for (let i = 0; i < size; i++) {
    fn[6][i] = true;
    fn[i][6] = true;
  }
  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version];
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue;
      }
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) fn[centers[i] + dy][centers[j] + dx] = true;
      }
    }
  }
  // Version info blocks
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        fn[i][size - 11 + j] = true;
        fn[size - 11 + j][i] = true;
      }
    }
  }
  return fn;
}

/** Independent ISO 18004 Byte-mode ECC-M decoder + Reed-Solomon syndrome verifier. */
function decodeAndVerifyQr(m: QrMatrix): { text: string; dataCodewords: Uint8Array } {
  const { ecLevel, mask } = readFormatInfo(m);
  assert.equal(ecLevel, 0b00, "expected ECC Level M (00)");
  assertVersionInfo(m);

  const fn = functionMaskFor(m.version, m.size);
  const [totalCw, ecPerBlock, numBlocks] = VERSION_M_BLOCKS[m.version];
  const rawBits: number[] = [];
  let upward = true;
  for (let right = m.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < m.size; vert++) {
      const row = upward ? m.size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        if (!fn[row][col]) {
          const bit = m.modules[row][col] !== maskBit(mask, row, col);
          rawBits.push(bit ? 1 : 0);
        }
      }
    }
    upward = !upward;
  }

  const codewords = new Uint8Array(totalCw);
  for (let i = 0; i < totalCw; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | rawBits[i * 8 + b];
    codewords[i] = byte;
  }
  // Remainder bits (if any) must be 0
  for (let i = totalCw * 8; i < rawBits.length; i++) {
    assert.equal(rawBits[i], 0, `remainder bit ${i - totalCw * 8} must be 0`);
  }

  // De-interleave blocks
  const numLong = totalCw % numBlocks;
  const numShort = numBlocks - numLong;
  const shortDataLen = Math.floor(totalCw / numBlocks) - ecPerBlock;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < numBlocks; b++) {
    dataBlocks.push(new Uint8Array(b < numShort ? shortDataLen : shortDataLen + 1));
    ecBlocks.push(new Uint8Array(ecPerBlock));
  }

  let cursor = 0;
  for (let i = 0; i < shortDataLen + (numLong > 0 ? 1 : 0); i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < dataBlocks[b].length) dataBlocks[b][i] = codewords[cursor++];
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) {
      ecBlocks[b][i] = codewords[cursor++];
    }
  }
  assert.equal(cursor, totalCw);

  // Verify every Reed-Solomon block has zero syndrome at alpha^0 .. alpha^{ecPerBlock-1}
  for (let b = 0; b < numBlocks; b++) {
    const full = new Uint8Array(dataBlocks[b].length + ecPerBlock);
    full.set(dataBlocks[b], 0);
    full.set(ecBlocks[b], dataBlocks[b].length);
    let root = 1;
    for (let r = 0; r < ecPerBlock; r++) {
      assert.equal(evalPoly(full, root), 0, `v${m.version} block ${b} RS syndrome ${r} non-zero`);
      root = gfMul(root, 0x02);
    }
  }

  // Concatenate data blocks and parse Byte mode payload
  const totalData = dataBlocks.reduce((acc, blk) => acc + blk.length, 0);
  const dataCodewords = new Uint8Array(totalData);
  let offset = 0;
  for (const blk of dataBlocks) {
    dataCodewords.set(blk, offset);
    offset += blk.length;
  }

  const readBits = (pos: number, len: number): number => {
    let val = 0;
    for (let i = 0; i < len; i++) {
      const bitIndex = pos + i;
      const bit = (dataCodewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
      val = (val << 1) | bit;
    }
    return val;
  };

  let bitPos = 0;
  const mode = readBits(bitPos, 4);
  bitPos += 4;
  assert.equal(mode, 0b0100, "expected Byte mode (0100)");
  const countBits = m.version <= 9 ? 8 : 16;
  const byteLen = readBits(bitPos, countBits);
  bitPos += countBits;

  const outBytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    outBytes[i] = readBits(bitPos, 8);
    bitPos += 8;
  }

  // Verify terminator & alternating 0xEC / 0x11 pad bytes
  const termLen = Math.min(4, totalData * 8 - bitPos);
  assert.equal(readBits(bitPos, termLen), 0, "terminator bits must be 0");
  bitPos += termLen;
  const alignPad = (8 - (bitPos % 8)) % 8;
  assert.equal(readBits(bitPos, alignPad), 0, "byte-boundary pad bits must be 0");
  bitPos += alignPad;
  let padIdx = 0;
  while (bitPos < totalData * 8) {
    assert.equal(readBits(bitPos, 8), padIdx % 2 === 0 ? 0xec : 0x11, "unexpected pad codeword");
    bitPos += 8;
    padIdx++;
  }

  return { text: new TextDecoder().decode(outBytes), dataCodewords };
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

  for (const tc of cases) {
    const m = qrMatrix(tc.input);
    assert.equal(m.version, tc.expectedVersion, `${tc.label}: unexpected version`);
    assert.equal(m.size, m.version * 4 + 17, `${tc.label}: unexpected size`);
    assert.equal(m.modules.length, m.size);
    for (const row of m.modules) assert.equal(row.length, m.size);

    // Three 7x7 finder patterns + white separators
    assertFinderAndSeparator(m, 0, 0);
    assertFinderAndSeparator(m, 0, m.size - 7);
    assertFinderAndSeparator(m, m.size - 7, 0);

    // Alternating timing patterns on row 6 and col 6
    for (let i = 8; i < m.size - 8; i++) {
      assert.equal(m.modules[6][i], i % 2 === 0, `${tc.label}: row timing mismatch at col ${i}`);
      assert.equal(m.modules[i][6], i % 2 === 0, `${tc.label}: col timing mismatch at row ${i}`);
    }

    // Always-dark module at (size - 8, 8)
    assert.equal(m.modules[m.size - 8][8], true, `${tc.label}: dark module must be true`);

    assertAlignmentPatterns(m);
    assertVersionInfo(m);
    const decoded = decodeAndVerifyQr(m);
    assert.equal(decoded.text, tc.input, `${tc.label}: decoded payload mismatch`);
  }

  // Empty string and oversize inputs throw QrError
  assert.throws(() => qrMatrix(""), QrError);
  assert.throws(() => qrMatrix("x".repeat(561)), QrError);
  assert.throws(() => qrMatrix("x".repeat(700)), QrError);
});

test("test_qrMatrix_round_trips_byte_mode_and_reed_solomon_syndromes_across_all_18_versions", () => {
  // Exact max Byte-mode capacities for ECC-M Versions 1..18
  const capacities = [
    14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560,
  ];
  for (let i = 0; i < capacities.length; i++) {
    const version = i + 1;
    const len = capacities[i];
    const text = `v${version}:`.padEnd(len, "0123456789abcdef");
    const m = qrMatrix(text);
    assert.equal(m.version, version, `expected version ${version} for ${len} bytes`);
    assertAlignmentPatterns(m);
    const { text: decoded } = decodeAndVerifyQr(m);
    assert.equal(decoded, text, `round-trip mismatch on version ${version}`);
  }

  // Verify exact ISO 18004 Byte-mode data codewords for "hello" (V1-M)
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
  const url = `https://mobile.example.com/#pair=${"B".repeat(210)}`;
  const matrix = qrMatrix(url);
  const svg = qrSvg(url);
  const total = matrix.size + 8;

  assert.ok(svg.startsWith("<svg "), "must start with <svg");
  assert.ok(svg.endsWith("</svg>"), "must end with </svg>");
  assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes(`viewBox="0 0 ${total} ${total}"`));
  assert.ok(svg.includes(`<rect width="${total}" height="${total}" fill="#ffffff"/>`));
  assert.ok(svg.includes('<path fill="#000000" d="'));
  assert.equal(svg.toLowerCase().includes("<script"), false, "SVG must not contain scripts");
  assert.equal(svg, qrSvg(url), "qrSvg must be deterministic");

  // Verify quiet zone: all drawn coordinates lie in [4, size + 3] and match dark module count
  const darkCoords = [...svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);
  let expectedDark = 0;
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (matrix.modules[r][c]) expectedDark++;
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
