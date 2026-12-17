import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import JSZip from 'jszip';
import { parseGpxString, parseKmlString, parseKmzBuffer } from './xmlGeoParser';

export interface ZipInspection {
  isZip: boolean;
  originalArchiveName: string;
  allEntryNames: string[];
  hasNestedFolders: boolean;
  hasMacOsJunk: boolean;
  extraSidecarFiles: string[];
  shapefileGroups: ShapefileGroup[];
}

export interface ShapefileGroup {
  id: string;
  stem: string;
  folder: string;
  extensions: string[];
  missingRequired: string[];
  hasExtraDotsInStem: boolean;
  hasSpacesOrSpecialChars: boolean;
  files: Record<string, Uint8Array>;
}

export interface RawShpMetrics {
  shapeTypeCode: number;
  shapeTypeName: string;
  hasZ: boolean;
  hasM: boolean;
  recordCount: number;
  nullRecordCount: number;
  bbox: [number, number, number, number];
  unclosedRingCount: number;
  consecutiveDuplicateVertexCount: number;
  totalVertices: number;
  partCount: number;
  dbfFieldNames: string[];
  prjText: string | null;
  cpgText: string | null;
}

export interface ParsedShapefileInput {
  sourceKind: 'zip' | 'loose-shapefile' | 'kml' | 'kmz' | 'gpx';
  originalFileName: string;
  stem: string;
  zipInspection: ZipInspection | null;
  group: ShapefileGroup | null;
  rawMetrics: RawShpMetrics;
  rawFeatures: FeatureCollection;
}

const SHAPE_TYPE_NAMES: Record<number, string> = {
  0: 'Null',
  1: 'Point (2D)',
  3: 'PolyLine (2D)',
  5: 'Polygon (2D)',
  8: 'MultiPoint (2D)',
  11: 'PointZ (3D)',
  13: 'PolyLineZ (3D)',
  15: 'PolygonZ (3D)',
  18: 'MultiPointZ (3D)',
  21: 'PointM (Measured)',
  23: 'PolyLineM (Measured)',
  25: 'PolygonM (Measured)',
  28: 'MultiPointM (Measured)',
  31: 'MultiPatch',
};

const CORE_SHP_EXTS = new Set(['shp', 'shx', 'dbf', 'prj', 'cpg']);
const ALLOWED_SIDECAR_EXTS = new Set(['shp', 'shx', 'dbf', 'prj', 'cpg', 'sbn', 'sbx']);

function splitShapefileEntryName(fullPath: string): { folder: string; stem: string; ext: string } | null {
  const normalized = fullPath.replace(/\\/g, '/');
  if (normalized.endsWith('/')) return null;

  const lastSlash = normalized.lastIndexOf('/');
  const folder = lastSlash >= 0 ? normalized.slice(0, lastSlash) : '';
  const filename = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;

  if (!filename) return null;

  // Handle compound extension .shp.xml explicitly
  if (filename.toLowerCase().endsWith('.shp.xml')) {
    return {
      folder,
      stem: filename.slice(0, -8),
      ext: 'shp.xml',
    };
  }

  const lastDot = filename.lastIndexOf('.');
  if (lastDot <= 0) return null;

  return {
    folder,
    stem: filename.slice(0, lastDot),
    ext: filename.slice(lastDot + 1).toLowerCase(),
  };
}

/**
 * Inspects a ZIP ArrayBuffer and groups any contained shapefiles.
 */
export async function inspectZipBuffer(buffer: ArrayBuffer, archiveName: string): Promise<ZipInspection> {
  const zip = await JSZip.loadAsync(buffer);
  const allEntryNames: string[] = [];
  let hasNestedFolders = false;
  let hasMacOsJunk = false;
  const extraSidecarFiles: string[] = [];

  const groupsMap = new Map<
    string,
    {
      stem: string;
      folder: string;
      extensions: Set<string>;
      files: Record<string, Uint8Array>;
    }
  >();

  for (const [entryPath, entry] of Object.entries(zip.files)) {
    allEntryNames.push(entryPath);

    if (entryPath.startsWith('__MACOSX/') || entryPath.includes('/__MACOSX/') || entryPath.endsWith('.DS_Store')) {
      hasMacOsJunk = true;
      continue;
    }

    if (entry.dir) {
      hasNestedFolders = true;
      continue;
    }

    if (entryPath.includes('/')) {
      hasNestedFolders = true;
    }

    const parsed = splitShapefileEntryName(entryPath);
    if (!parsed) continue;

    const { folder, stem, ext } = parsed;

    if (!ALLOWED_SIDECAR_EXTS.has(ext)) {
      extraSidecarFiles.push(entryPath);
    }

    if (CORE_SHP_EXTS.has(ext) || ext === 'sbn' || ext === 'sbx' || ext === 'shp.xml' || ext === 'qix') {
      const key = `${folder.toLowerCase()}/${stem.toLowerCase()}`;
      let group = groupsMap.get(key);
      if (!group) {
        group = { stem, folder, extensions: new Set(), files: {} };
        groupsMap.set(key, group);
      }
      group.extensions.add(ext);
      if (CORE_SHP_EXTS.has(ext)) {
        group.files[ext] = await entry.async('uint8array');
      }
    }
  }

  const shapefileGroups: ShapefileGroup[] = [];
  for (const [id, g] of groupsMap.entries()) {
    if (!g.extensions.has('shp')) continue;
    const missingRequired = ['shp', 'shx', 'dbf', 'prj'].filter((req) => !g.extensions.has(req));
    shapefileGroups.push({
      id,
      stem: g.stem,
      folder: g.folder,
      extensions: Array.from(g.extensions).sort(),
      missingRequired,
      hasExtraDotsInStem: g.stem.includes('.'),
      hasSpacesOrSpecialChars: /[^A-Za-z0-9_]/.test(g.stem),
      files: g.files,
    });
  }

  return {
    isZip: true,
    originalArchiveName: archiveName,
    allEntryNames,
    hasNestedFolders,
    hasMacOsJunk,
    extraSidecarFiles,
    shapefileGroups,
  };
}

/**
 * Signed area of a 2D ring using the shoelace formula.
 * Negative = clockwise (Esri Shapefile outer ring).
 * Positive = counter-clockwise (Esri Shapefile hole / GeoJSON RFC 7946 outer ring).
 */
export function ringSignedArea(ring: Position[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[i + 1]!;
    sum += x1! * y2! - x2! * y1!;
  }
  return sum / 2;
}

function pointInRing(pt: Position, ring: Position[]): boolean {
  const [x, y] = pt;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0]!;
    const yi = ring[i]![1]!;
    const xj = ring[j]![0]!;
    const yj = ring[j]![1]!;
    const intersect = yi > y! !== yj > y! && x! < ((xj - xi) * (y! - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Groups Shapefile polygon rings into GeoJSON Polygon / MultiPolygon coordinates.
 * In Esri Shapefile format: CW (signed area < 0) = outer ring, CCW (signed area > 0) = hole.
 * GeoJSON uses CCW outer rings and CW holes, so we reverse rings appropriately.
 */
function shpRingsToGeoJsonGeometry(rings: Position[][]): Geometry | null {
  if (rings.length === 0) return null;

  const outers: Array<{ ring: Position[]; areaAbs: number; holes: Position[][] }> = [];
  const holes: Position[][] = [];

  for (const ring of rings) {
    if (ring.length < 4) continue;
    const area = ringSignedArea(ring);
    if (area <= 0) {
      // CW in shapefile -> outer ring; reverse to CCW for GeoJSON
      outers.push({ ring: [...ring].reverse(), areaAbs: Math.abs(area), holes: [] });
    } else {
      // CCW in shapefile -> hole; reverse to CW for GeoJSON
      holes.push([...ring].reverse());
    }
  }

  // Edge case: if all rings were CCW (inverted orientation in a bad shapefile), treat them as outers
  if (outers.length === 0 && holes.length > 0) {
    for (const h of holes) {
      outers.push({ ring: [...h].reverse(), areaAbs: Math.abs(ringSignedArea(h)), holes: [] });
    }
    holes.length = 0;
  }

  if (outers.length === 0) return null;

  // Assign each hole to the smallest enclosing outer ring
  for (const hole of holes) {
    const samplePt = hole[0]!;
    let bestOuter: (typeof outers)[number] | null = null;
    for (const outer of outers) {
      if (pointInRing(samplePt, outer.ring)) {
        if (!bestOuter || outer.areaAbs < bestOuter.areaAbs) {
          bestOuter = outer;
        }
      }
    }
    if (bestOuter) {
      bestOuter.holes.push(hole);
    } else {
      // Orphan hole -> treat as outer ring (reversed to CCW)
      outers.push({ ring: [...hole].reverse(), areaAbs: Math.abs(ringSignedArea(hole)), holes: [] });
    }
  }

  if (outers.length === 1) {
    return {
      type: 'Polygon',
      coordinates: [outers[0]!.ring, ...outers[0]!.holes],
    };
  }

  return {
    type: 'MultiPolygon',
    coordinates: outers.map((o) => [o.ring, ...o.holes]),
  };
}

/**
 * Parses a dBASE III (.dbf) binary buffer into an array of property records.
 */
export function parseDbfBuffer(
  dbfBytes: Uint8Array | undefined,
  encoding = 'utf-8',
): { fields: string[]; rows: Array<Record<string, string | number | boolean | null>> } {
  if (!dbfBytes || dbfBytes.byteLength < 32) {
    return { fields: [], rows: [] };
  }

  const view = new DataView(dbfBytes.buffer, dbfBytes.byteOffset, dbfBytes.byteLength);
  const numRecords = view.getUint32(4, true);
  const headerLen = view.getUint16(8, true);
  const recordLen = view.getUint16(10, true);

  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(encoding.trim() || 'utf-8', { fatal: false });
  } catch {
    decoder = new TextDecoder('utf-8', { fatal: false });
  }

  const fieldDefs: Array<{ name: string; type: string; length: number }> = [];
  let offset = 32;
  while (offset + 32 <= headerLen && offset < dbfBytes.byteLength && dbfBytes[offset] !== 0x0d) {
    const nameSlice = dbfBytes.subarray(offset, offset + 11);
    const zeroIdx = nameSlice.indexOf(0);
    const name = decoder.decode(zeroIdx >= 0 ? nameSlice.subarray(0, zeroIdx) : nameSlice).trim();
    const type = String.fromCharCode(dbfBytes[offset + 11]!);
    const length = dbfBytes[offset + 16]!;
    if (name && length > 0) {
      fieldDefs.push({ name, type, length });
    }
    offset += 32;
  }

  const rows: Array<Record<string, string | number | boolean | null>> = [];
  let recOffset = headerLen;
  for (let i = 0; i < numRecords && recOffset + recordLen <= dbfBytes.byteLength; i++) {
    const deletedFlag = dbfBytes[recOffset];
    const row: Record<string, string | number | boolean | null> = {};
    let fOff = recOffset + 1;
    for (const f of fieldDefs) {
      const raw = decoder.decode(dbfBytes.subarray(fOff, fOff + f.length)).trim();
      fOff += f.length;
      if (raw === '' || raw === '*' || raw.toLowerCase() === 'null') {
        row[f.name] = null;
      } else if (f.type === 'N' || f.type === 'F') {
        const num = Number(raw);
        row[f.name] = Number.isFinite(num) ? num : null;
      } else if (f.type === 'L') {
        row[f.name] = /^[YyTt]$/.test(raw);
      } else {
        row[f.name] = raw;
      }
    }
    if (deletedFlag !== 0x2a) {
      rows.push(row);
    }
    recOffset += recordLen;
  }

  return { fields: fieldDefs.map((f) => f.name), rows };
}

/**
 * Parses raw .shp (+ optional .dbf, .prj, .cpg) binary buffers into a GeoJSON FeatureCollection
 * in its NATIVE coordinate system along with detailed raw binary diagnostics.
 */
export function parseShpBuffers(files: Record<string, Uint8Array>): {
  features: FeatureCollection;
  metrics: RawShpMetrics;
} {
  const shpBytes = files['shp'];
  if (!shpBytes || shpBytes.byteLength < 100) {
    throw new Error('Shapefile .shp data is missing or truncated (< 100 bytes).');
  }

  const view = new DataView(shpBytes.buffer, shpBytes.byteOffset, shpBytes.byteLength);
  const fileCode = view.getInt32(0, false);
  if (fileCode !== 9994) {
    throw new Error(`Invalid .shp file header (expected file code 9994, got ${fileCode}).`);
  }

  const shapeTypeCode = view.getInt32(32, true);
  const bbox: [number, number, number, number] = [
    view.getFloat64(36, true),
    view.getFloat64(44, true),
    view.getFloat64(52, true),
    view.getFloat64(60, true),
  ];

  const hasZ = [11, 13, 15, 18].includes(shapeTypeCode);
  const hasM = [11, 13, 15, 18, 21, 23, 25, 28].includes(shapeTypeCode);

  const utf8 = new TextDecoder('utf-8', { fatal: false });
  const prjText = files['prj'] ? utf8.decode(files['prj']).trim() : null;
  const cpgText = files['cpg'] ? utf8.decode(files['cpg']).trim() : null;
  const { fields: dbfFieldNames, rows: dbfRows } = parseDbfBuffer(files['dbf'], cpgText ?? 'utf-8');

  const features: Feature[] = [];
  let offset = 100;
  let recordIdx = 0;
  let nullRecordCount = 0;
  let unclosedRingCount = 0;
  let consecutiveDuplicateVertexCount = 0;
  let totalVertices = 0;
  let partCount = 0;

  while (offset + 8 <= shpBytes.byteLength) {
    const contentLenWords = view.getInt32(offset + 4, false);
    const contentByteLen = contentLenWords * 2;
    offset += 8;

    if (contentByteLen <= 0 || offset + contentByteLen > shpBytes.byteLength) {
      break;
    }

    const rType = view.getInt32(offset, true);
    const props = dbfRows[recordIdx] ?? {};
    recordIdx++;

    if (rType === 0) {
      nullRecordCount++;
      offset += contentByteLen;
      continue;
    }

    let geometry: Geometry | null = null;

    if (rType === 1 || rType === 11 || rType === 21) {
      // Point / PointZ / PointM
      const x = view.getFloat64(offset + 4, true);
      const y = view.getFloat64(offset + 12, true);
      totalVertices += 1;
      partCount += 1;
      geometry = { type: 'Point', coordinates: [x, y] };
    } else if (rType === 8 || rType === 18 || rType === 28) {
      // MultiPoint / MultiPointZ / MultiPointM
      const numPoints = view.getInt32(offset + 36, true);
      const coords: Position[] = [];
      for (let i = 0; i < numPoints; i++) {
        const pOff = offset + 40 + i * 16;
        coords.push([view.getFloat64(pOff, true), view.getFloat64(pOff + 8, true)]);
      }
      totalVertices += numPoints;
      partCount += numPoints;
      geometry = coords.length > 0 ? { type: 'MultiPoint', coordinates: coords } : null;
    } else if (rType === 3 || rType === 13 || rType === 23 || rType === 5 || rType === 15 || rType === 25) {
      // PolyLine or Polygon (2D / Z / M)
      const isPolygon = rType === 5 || rType === 15 || rType === 25;
      const numParts = view.getInt32(offset + 36, true);
      const numPoints = view.getInt32(offset + 40, true);
      const partIndices: number[] = [];
      for (let p = 0; p < numParts; p++) {
        partIndices.push(view.getInt32(offset + 44 + p * 4, true));
      }
      partIndices.push(numPoints);

      const ptsStart = offset + 44 + numParts * 4;
      const allPts: Position[] = [];
      for (let i = 0; i < numPoints; i++) {
        const pOff = ptsStart + i * 16;
        allPts.push([view.getFloat64(pOff, true), view.getFloat64(pOff + 8, true)]);
      }

      totalVertices += numPoints;
      partCount += numParts;

      const parts: Position[][] = [];
      for (let p = 0; p < numParts; p++) {
        const slice = allPts.slice(partIndices[p]!, partIndices[p + 1]!);
        if (slice.length === 0) continue;

        for (let i = 0; i < slice.length - 1; i++) {
          if (slice[i]![0] === slice[i + 1]![0] && slice[i]![1] === slice[i + 1]![1]) {
            consecutiveDuplicateVertexCount++;
          }
        }

        if (isPolygon) {
          const first = slice[0]!;
          const last = slice[slice.length - 1]!;
          if (first[0] !== last[0] || first[1] !== last[1]) {
            unclosedRingCount++;
            slice.push([first[0]!, first[1]!]);
          }
        }
        parts.push(slice);
      }

      if (isPolygon) {
        geometry = shpRingsToGeoJsonGeometry(parts);
      } else if (parts.length === 1) {
        geometry = { type: 'LineString', coordinates: parts[0]! };
      } else if (parts.length > 1) {
        geometry = { type: 'MultiLineString', coordinates: parts };
      }
    } else {
      throw new Error(`Unsupported shapefile geometry type code: ${rType} (${SHAPE_TYPE_NAMES[rType] ?? 'Unknown'}).`);
    }

    if (geometry) {
      features.push({
        type: 'Feature',
        properties: props,
        geometry,
      });
    } else {
      nullRecordCount++;
    }

    offset += contentByteLen;
  }

  return {
    features: { type: 'FeatureCollection', features },
    metrics: {
      shapeTypeCode,
      shapeTypeName: SHAPE_TYPE_NAMES[shapeTypeCode] ?? `Type ${shapeTypeCode}`,
      hasZ,
      hasM,
      recordCount: recordIdx,
      nullRecordCount,
      bbox,
      unclosedRingCount,
      consecutiveDuplicateVertexCount,
      totalVertices,
      partCount,
      dbfFieldNames,
      prjText,
      cpgText,
    },
  };
}

/**
 * Loads user-provided File(s) — a .zip shapefile, loose shapefile files, or a .geojson file.
 */
export async function loadInputFiles(
  files: File[],
  selectedGroupId?: string,
): Promise<{
  parsed: ParsedShapefileInput;
  availableGroups: ShapefileGroup[];
}> {
  if (files.length === 0) {
    throw new Error('No files selected.');
  }

  // Case 1: Single .zip file
  const zipFile = files.find((f) => f.name.toLowerCase().endsWith('.zip'));
  if (zipFile) {
    const buf = await zipFile.arrayBuffer();
    const inspection = await inspectZipBuffer(buf, zipFile.name);
    if (inspection.shapefileGroups.length === 0) {
      throw new Error('No .shp file was found inside the uploaded .zip archive.');
    }

    const group =
      (selectedGroupId ? inspection.shapefileGroups.find((g) => g.id === selectedGroupId) : null) ??
      inspection.shapefileGroups[0]!;

    const { features, metrics } = parseShpBuffers(group.files);
    return {
      parsed: {
        sourceKind: 'zip',
        originalFileName: zipFile.name,
        stem: group.stem,
        zipInspection: inspection,
        group,
        rawMetrics: metrics,
        rawFeatures: features,
      },
      availableGroups: inspection.shapefileGroups,
    };
  }

  // Case 2: KML / KMZ / GPX files
  const kmlFile = files.find((f) => f.name.toLowerCase().endsWith('.kml'));
  if (kmlFile) {
    const text = await kmlFile.text();
    const { features, hasAltitude } = parseKmlString(text);
    const stem = kmlFile.name.replace(/\.kml$/i, '');
    return {
      parsed: {
        sourceKind: 'kml',
        originalFileName: kmlFile.name,
        stem,
        zipInspection: null,
        group: null,
        rawMetrics: {
          shapeTypeCode: 0,
          shapeTypeName: hasAltitude ? 'KML (3D)' : 'KML (2D)',
          hasZ: hasAltitude,
          hasM: false,
          recordCount: features.features.length,
          nullRecordCount: 0,
          bbox: [0, 0, 0, 0],
          unclosedRingCount: 0,
          consecutiveDuplicateVertexCount: 0,
          totalVertices: 0,
          partCount: features.features.length,
          dbfFieldNames: [],
          prjText: null,
          cpgText: 'UTF-8',
        },
        rawFeatures: features,
      },
      availableGroups: [],
    };
  }

  const kmzFile = files.find((f) => f.name.toLowerCase().endsWith('.kmz'));
  if (kmzFile) {
    const buf = await kmzFile.arrayBuffer();
    const { features, hasAltitude } = await parseKmzBuffer(buf);
    const stem = kmzFile.name.replace(/\.kmz$/i, '');
    return {
      parsed: {
        sourceKind: 'kmz',
        originalFileName: kmzFile.name,
        stem,
        zipInspection: null,
        group: null,
        rawMetrics: {
          shapeTypeCode: 0,
          shapeTypeName: hasAltitude ? 'KMZ (3D)' : 'KMZ (2D)',
          hasZ: hasAltitude,
          hasM: false,
          recordCount: features.features.length,
          nullRecordCount: 0,
          bbox: [0, 0, 0, 0],
          unclosedRingCount: 0,
          consecutiveDuplicateVertexCount: 0,
          totalVertices: 0,
          partCount: features.features.length,
          dbfFieldNames: [],
          prjText: null,
          cpgText: 'UTF-8',
        },
        rawFeatures: features,
      },
      availableGroups: [],
    };
  }

  const gpxFile = files.find((f) => f.name.toLowerCase().endsWith('.gpx'));
  if (gpxFile) {
    const text = await gpxFile.text();
    const { features, hasElevation } = parseGpxString(text);
    const stem = gpxFile.name.replace(/\.gpx$/i, '');
    return {
      parsed: {
        sourceKind: 'gpx',
        originalFileName: gpxFile.name,
        stem,
        zipInspection: null,
        group: null,
        rawMetrics: {
          shapeTypeCode: 0,
          shapeTypeName: hasElevation ? 'GPX (with elevation)' : 'GPX (2D)',
          hasZ: hasElevation,
          hasM: false,
          recordCount: features.features.length,
          nullRecordCount: 0,
          bbox: [0, 0, 0, 0],
          unclosedRingCount: 0,
          consecutiveDuplicateVertexCount: 0,
          totalVertices: 0,
          partCount: features.features.length,
          dbfFieldNames: [],
          prjText: null,
          cpgText: 'UTF-8',
        },
        rawFeatures: features,
      },
      availableGroups: [],
    };
  }

  // Case 3: Loose shapefile component files (.shp, .dbf, .prj, .shx, .cpg)
  const looseFiles: Record<string, Uint8Array> = {};
  let stem = 'wri_feature';
  let primaryName = files[0]!.name;
  for (const f of files) {
    const parsedName = splitShapefileEntryName(f.name);
    if (!parsedName) continue;
    if (parsedName.ext === 'shp') {
      stem = parsedName.stem;
      primaryName = f.name;
    }
    if (CORE_SHP_EXTS.has(parsedName.ext)) {
      looseFiles[parsedName.ext] = new Uint8Array(await f.arrayBuffer());
    }
  }

  if (!looseFiles['shp']) {
    throw new Error('Please upload a zipped shapefile (.zip), loose .shp/.dbf/.prj/.shx files, or a .kml, .kmz, or .gpx file.');
  }

  const { features, metrics } = parseShpBuffers(looseFiles);
  return {
    parsed: {
      sourceKind: 'loose-shapefile',
      originalFileName: primaryName,
      stem,
      zipInspection: null,
      group: null,
      rawMetrics: metrics,
      rawFeatures: features,
    },
    availableGroups: [],
  };
}
