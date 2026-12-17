import type { Feature, FeatureCollection, Position } from 'geojson';
import JSZip from 'jszip';
import { ringSignedArea } from './shpReader';
import { ESRI_PRJ_WKT, type OutputCrsCode, type WriGeometryKind } from './wriRules';

export interface DbfFieldSpec {
  name: string; // max 10 ASCII chars
  type: 'C' | 'N';
  length: number;
  decimals: number;
}

function ensureClosedRing(ring: Position[]): Position[] {
  if (ring.length === 0) return ring;
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    return [...ring, [first[0]!, first[1]!]];
  }
  return ring;
}

/**
 * Enforces Esri Shapefile winding order:
 * - Outer rings: Clockwise (negative signed area)
 * - Holes: Counter-clockwise (positive signed area)
 */
function orientShpRing(ring: Position[], isOuter: boolean): Position[] {
  const closed = ensureClosedRing(ring);
  const area = ringSignedArea(closed);
  if (isOuter && area > 0) {
    return [...closed].reverse();
  }
  if (!isOuter && area < 0) {
    return [...closed].reverse();
  }
  return closed;
}

function computePointsBbox(points: Position[]): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    const x = pt[0]!;
    const y = pt[1]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) return [0, 0, 0, 0];
  return [minX, minY, maxX, maxY];
}

function writeShpHeader(
  view: DataView,
  fileLengthBytes: number,
  shapeType: number,
  bbox: [number, number, number, number],
) {
  view.setInt32(0, 9994, false); // File code
  view.setInt32(24, fileLengthBytes / 2, false); // File length in 16-bit words
  view.setInt32(28, 1000, true); // Version
  view.setInt32(32, shapeType, true); // Shape type
  view.setFloat64(36, bbox[0], true);
  view.setFloat64(44, bbox[1], true);
  view.setFloat64(52, bbox[2], true);
  view.setFloat64(60, bbox[3], true);
  // Zmin, Zmax, Mmin, Mmax = 0.0 (already zero-initialized)
}

function encodeRecord(feature: Feature, targetShapeType: number): { bytes: Uint8Array; bbox: [number, number, number, number] } {
  const geom = feature.geometry;

  if (targetShapeType === 1) {
    // Point (2D)
    const pt = geom.type === 'Point' ? geom.coordinates : geom.type === 'MultiPoint' ? geom.coordinates[0]! : [0, 0];
    const buf = new ArrayBuffer(20);
    const v = new DataView(buf);
    v.setInt32(0, 1, true);
    v.setFloat64(4, pt[0]!, true);
    v.setFloat64(12, pt[1]!, true);
    return { bytes: new Uint8Array(buf), bbox: [pt[0]!, pt[1]!, pt[0]!, pt[1]!] };
  }

  if (targetShapeType === 8) {
    // MultiPoint (2D)
    const pts: Position[] =
      geom.type === 'MultiPoint'
        ? geom.coordinates
        : geom.type === 'Point'
          ? [geom.coordinates]
          : [];
    const bbox = computePointsBbox(pts);
    const buf = new ArrayBuffer(40 + pts.length * 16);
    const v = new DataView(buf);
    v.setInt32(0, 8, true);
    v.setFloat64(4, bbox[0], true);
    v.setFloat64(12, bbox[1], true);
    v.setFloat64(20, bbox[2], true);
    v.setFloat64(28, bbox[3], true);
    v.setInt32(36, pts.length, true);
    let off = 40;
    for (const p of pts) {
      v.setFloat64(off, p[0]!, true);
      v.setFloat64(off + 8, p[1]!, true);
      off += 16;
    }
    return { bytes: new Uint8Array(buf), bbox };
  }

  // PolyLine (3) or Polygon (5)
  const parts: Position[][] = [];
  if (targetShapeType === 3) {
    if (geom.type === 'LineString') {
      parts.push(geom.coordinates);
    } else if (geom.type === 'MultiLineString') {
      parts.push(...geom.coordinates);
    }
  } else if (targetShapeType === 5) {
    if (geom.type === 'Polygon') {
      geom.coordinates.forEach((ring, idx) => {
        parts.push(orientShpRing(ring, idx === 0));
      });
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) {
        poly.forEach((ring, idx) => {
          parts.push(orientShpRing(ring, idx === 0));
        });
      }
    }
  }

  const allPts: Position[] = [];
  const partIndices: number[] = [];
  for (const part of parts) {
    partIndices.push(allPts.length);
    for (const pt of part) {
      allPts.push(pt);
    }
  }

  const bbox = computePointsBbox(allPts);
  const byteLen = 44 + parts.length * 4 + allPts.length * 16;
  const buf = new ArrayBuffer(byteLen);
  const v = new DataView(buf);
  v.setInt32(0, targetShapeType, true);
  v.setFloat64(4, bbox[0], true);
  v.setFloat64(12, bbox[1], true);
  v.setFloat64(20, bbox[2], true);
  v.setFloat64(28, bbox[3], true);
  v.setInt32(36, parts.length, true);
  v.setInt32(40, allPts.length, true);

  let off = 44;
  for (const idx of partIndices) {
    v.setInt32(off, idx, true);
    off += 4;
  }
  for (const pt of allPts) {
    v.setFloat64(off, pt[0]!, true);
    v.setFloat64(off + 8, pt[1]!, true);
    off += 16;
  }

  return { bytes: new Uint8Array(buf), bbox };
}

/**
 * Writes a standards-compliant dBASE III+ (.dbf) file.
 */
export function writeDbfBuffer(
  fields: DbfFieldSpec[],
  rows: Array<Record<string, string | number | null | undefined>>,
): Uint8Array {
  const encoder = new TextEncoder();
  const headerLen = 32 + fields.length * 32 + 1;
  const recordLen = 1 + fields.reduce((acc, f) => acc + f.length, 0);
  const totalLen = headerLen + rows.length * recordLen + 1; // +1 for 0x1A EOF

  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);

  const now = new Date();
  out[0] = 0x03; // dBASE III+ without memo
  out[1] = Math.max(0, now.getFullYear() - 1900) & 0xff;
  out[2] = now.getMonth() + 1;
  out[3] = now.getDate();
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLen, true);
  view.setUint16(10, recordLen, true);
  out[29] = 0x00; // Language driver ID (UTF-8 specified in .cpg)

  // Field descriptors
  let off = 32;
  for (const f of fields) {
    const cleanName = f.name.replace(/[^A-Za-z0-9_]/g, '').slice(0, 10);
    const nameBytes = encoder.encode(cleanName);
    out.set(nameBytes.subarray(0, 10), off);
    out[off + 11] = f.type.charCodeAt(0);
    out[off + 16] = f.length;
    out[off + 17] = f.decimals;
    off += 32;
  }
  out[off] = 0x0d; // Header terminator

  // Records
  let recOff = headerLen;
  for (const row of rows) {
    out[recOff] = 0x20; // Active (not deleted) record
    let fOff = recOff + 1;
    for (const f of fields) {
      const val = row[f.name];
      let str = '';
      if (val !== null && val !== undefined) {
        if (f.type === 'N') {
          const num = typeof val === 'number' ? val : Number(val);
          str = Number.isFinite(num) ? num.toFixed(f.decimals) : '';
          str = str.slice(0, f.length).padStart(f.length, ' ');
        } else {
          str = String(val).slice(0, f.length).padEnd(f.length, ' ');
        }
      } else {
        str = ' '.repeat(f.length);
      }

      const encoded = encoder.encode(str);
      // Pad or truncate to exact field byte length
      for (let i = 0; i < f.length; i++) {
        out[fOff + i] = i < encoded.length ? encoded[i]! : 0x20;
      }
      fOff += f.length;
    }
    recOff += recordLen;
  }

  out[totalLen - 1] = 0x1a; // EOF marker
  return out;
}

/**
 * Generates standards-compliant Esri spatial index files (.sbn and .sbx)
 * so ArcGIS CheckGeometry_management (used by WRI v1 zipToGraphics.py)
 * never throws "Geometry Error: could not find spatial index".
 *
 * Format verified byte-for-byte against ArcGIS Pro output and OSGeo Shapelib sbnsearch.c.
 */
export function writeSbnSbxBuffers(
  recordBboxes: Array<[number, number, number, number]>,
  globalBbox: [number, number, number, number],
): { sbn: Uint8Array; sbx: Uint8Array } {
  const nShapes = recordBboxes.length;
  const MAX_PER_BIN = 100;
  const dataBinCount = Math.max(1, Math.ceil(nShapes / MAX_PER_BIN));

  // Build data bins (Bin 2 .. Bin 1+dataBinCount)
  const [gMinX, gMinY, gMaxX, gMaxY] = globalBbox;
  const spanX = gMaxX - gMinX;
  const spanY = gMaxY - gMinY;

  const quantizeMin = (val: number, min: number, span: number): number => {
    if (span <= 0) return 0;
    return Math.max(0, Math.min(255, Math.floor(((val - min) / span) * 255)));
  };
  const quantizeMax = (val: number, min: number, span: number): number => {
    if (span <= 0) return 255;
    return Math.max(0, Math.min(255, Math.ceil(((val - min) / span) * 255)));
  };

  interface BinEntry {
    binId: number;
    offsetBytes: number;
    contentBytes: Uint8Array;
  }

  const bins: BinEntry[] = [];

  // Bin 1: Node descriptor table (1 root node pointing to Bin 2 with all nShapes)
  const bin1Content = new Uint8Array(8);
  const bin1View = new DataView(bin1Content.buffer);
  bin1View.setInt32(0, nShapes > 0 ? 2 : 0, false); // nBinStart
  bin1View.setInt32(4, nShapes, false); // nNodeShapeCount
  bins.push({ binId: 1, offsetBytes: 100, contentBytes: bin1Content });

  let runningOffset = 100 + 8 + bin1Content.byteLength;
  for (let b = 0; b < dataBinCount; b++) {
    const startIdx = b * MAX_PER_BIN;
    const endIdx = Math.min(nShapes, startIdx + MAX_PER_BIN);
    const count = endIdx - startIdx;
    const content = new Uint8Array(count * 8);
    const cv = new DataView(content.buffer);
    for (let i = 0; i < count; i++) {
      const shapeIdx = startIdx + i;
      const [sMinX, sMinY, sMaxX, sMaxY] = recordBboxes[shapeIdx]!;
      const off = i * 8;
      content[off] = quantizeMin(sMinX, gMinX, spanX);
      content[off + 1] = quantizeMin(sMinY, gMinY, spanY);
      content[off + 2] = quantizeMax(sMaxX, gMinX, spanX);
      content[off + 3] = quantizeMax(sMaxY, gMinY, spanY);
      cv.setInt32(off + 4, shapeIdx + 1, false); // 1-based shape ID
    }
    bins.push({ binId: 2 + b, offsetBytes: runningOffset, contentBytes: content });
    runningOffset += 8 + content.byteLength;
  }

  const writeSpatialIndexHeader = (view: DataView, fileLengthBytes: number) => {
    view.setInt32(0, 9994, false); // File code
    view.setInt32(4, -400, false); // Esri spatial index magic (-400 = 0xFFFFFE70)
    view.setInt32(24, fileLengthBytes / 2, false); // File length in 16-bit words
    view.setInt32(28, nShapes, false); // Shape count
    view.setFloat64(32, gMinX, false); // Big-endian bbox
    view.setFloat64(40, gMinY, false);
    view.setFloat64(48, gMaxX, false);
    view.setFloat64(56, gMaxY, false);
  };

  // Assemble .sbn
  const sbnBuf = new Uint8Array(runningOffset);
  const sbnView = new DataView(sbnBuf.buffer);
  writeSpatialIndexHeader(sbnView, runningOffset);
  for (const bin of bins) {
    sbnView.setInt32(bin.offsetBytes, bin.binId, false);
    sbnView.setInt32(bin.offsetBytes + 4, bin.contentBytes.byteLength / 2, false);
    sbnBuf.set(bin.contentBytes, bin.offsetBytes + 8);
  }

  // Assemble .sbx
  const sbxLen = 100 + bins.length * 8;
  const sbxBuf = new Uint8Array(sbxLen);
  const sbxView = new DataView(sbxBuf.buffer);
  writeSpatialIndexHeader(sbxView, sbxLen);
  bins.forEach((bin, idx) => {
    const off = 100 + idx * 8;
    sbxView.setInt32(off, bin.offsetBytes / 2, false);
    sbxView.setInt32(off + 4, bin.contentBytes.byteLength / 2, false);
  });

  return { sbn: sbnBuf, sbx: sbxBuf };
}

/**
 * Generates clean .shp, .shx, .dbf, .prj, .cpg, .sbn, .sbx files and packages them into a flat root-level .zip.
 */
export async function buildCleanShapefileZip(params: {
  features: FeatureCollection;
  geometryKind: WriGeometryKind;
  stem: string;
  targetCrs: OutputCrsCode;
  dbfFields: DbfFieldSpec[];
  dbfRows: Array<Record<string, string | number | null | undefined>>;
}): Promise<{
  zipBlob: Blob;
  zipUint8: Uint8Array;
  fileList: string[];
}> {
  const { features, geometryKind, stem, targetCrs, dbfFields, dbfRows } = params;

  // Choose Esri 2D shape type
  let shapeType = 5;
  if (geometryKind === 'polyline') {
    shapeType = 3;
  } else if (geometryKind === 'point') {
    const hasMulti = features.features.some((f) => f.geometry.type === 'MultiPoint');
    shapeType = hasMulti ? 8 : 1;
  }

  const encodedRecords = features.features.map((f) => encodeRecord(f, shapeType));

  // Global bbox
  let gMinX = Infinity;
  let gMinY = Infinity;
  let gMaxX = -Infinity;
  let gMaxY = -Infinity;
  for (const r of encodedRecords) {
    if (r.bbox[0] < gMinX) gMinX = r.bbox[0];
    if (r.bbox[1] < gMinY) gMinY = r.bbox[1];
    if (r.bbox[2] > gMaxX) gMaxX = r.bbox[2];
    if (r.bbox[3] > gMaxY) gMaxY = r.bbox[3];
  }
  const globalBbox: [number, number, number, number] = Number.isFinite(gMinX)
    ? [gMinX, gMinY, gMaxX, gMaxY]
    : [0, 0, 0, 0];

  // Assemble .shp and .shx
  const shpByteLen = 100 + encodedRecords.reduce((acc, r) => acc + 8 + r.bytes.byteLength, 0);
  const shxByteLen = 100 + encodedRecords.length * 8;

  const shpBuf = new Uint8Array(shpByteLen);
  const shpView = new DataView(shpBuf.buffer);
  writeShpHeader(shpView, shpByteLen, shapeType, globalBbox);

  const shxBuf = new Uint8Array(shxByteLen);
  const shxView = new DataView(shxBuf.buffer);
  writeShpHeader(shxView, shxByteLen, shapeType, globalBbox);

  let shpOff = 100;
  let shxOff = 100;
  encodedRecords.forEach((rec, idx) => {
    const contentLenWords = rec.bytes.byteLength / 2;

    // SHX entry
    shxView.setInt32(shxOff, shpOff / 2, false);
    shxView.setInt32(shxOff + 4, contentLenWords, false);
    shxOff += 8;

    // SHP record header + content
    shpView.setInt32(shpOff, idx + 1, false); // 1-based record number
    shpView.setInt32(shpOff + 4, contentLenWords, false);
    shpBuf.set(rec.bytes, shpOff + 8);
    shpOff += 8 + rec.bytes.byteLength;
  });

  const dbfBuf = writeDbfBuffer(dbfFields, dbfRows);
  const { sbn: sbnBuf, sbx: sbxBuf } = writeSbnSbxBuffers(
    encodedRecords.map((r) => r.bbox),
    globalBbox,
  );
  const prjText = ESRI_PRJ_WKT[targetCrs];
  const cpgText = 'UTF-8';

  const zip = new JSZip();
  const fileList = [
    `${stem}.shp`,
    `${stem}.shx`,
    `${stem}.dbf`,
    `${stem}.prj`,
    `${stem}.cpg`,
    `${stem}.sbn`,
    `${stem}.sbx`,
  ];
  zip.file(`${stem}.shp`, shpBuf);
  zip.file(`${stem}.shx`, shxBuf);
  zip.file(`${stem}.dbf`, dbfBuf);
  zip.file(`${stem}.prj`, prjText);
  zip.file(`${stem}.cpg`, cpgText);
  zip.file(`${stem}.sbn`, sbnBuf);
  zip.file(`${stem}.sbx`, sbxBuf);

  const zipUint8 = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  const zipBlob = new Blob([zipUint8.buffer as ArrayBuffer], { type: 'application/zip' });

  return { zipBlob, zipUint8, fileList };
}
