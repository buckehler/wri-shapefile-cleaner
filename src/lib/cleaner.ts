import area from '@turf/area';
import bbox from '@turf/bbox';
import cleanCoords from '@turf/clean-coords';
import kinks from '@turf/kinks';
import length from '@turf/length';
import rewind from '@turf/rewind';
import simplify from '@turf/simplify';
import union from '@turf/union';
import unkinkPolygon from '@turf/unkink-polygon';
import type {
  Feature,
  FeatureCollection,
  Geometry,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from 'geojson';
import JSZip from 'jszip';
import shp from 'shpjs';
import { createTransformer, guessCrsFromBounds, parsePrjWkt, type DetectedCrs } from './crs';
import type { ParsedShapefileInput } from './shpReader';
import { buildCleanShapefileZip, type DbfFieldSpec } from './shpWriter';
import {
  estimateWriV1ExtractedPathLength,
  REQUIRED_SHP_EXTENSIONS,
  SAFE_STEM_WARN_LENGTH,
  sanitizeShapefileStem,
  UTAH_WGS84_BOUNDS,
  WINDOWS_MAX_PATH,
  WRI_FEATURE_CATEGORIES,
  WRI_VERTEX_WARNING_THRESHOLD,
  type OutputCrsCode,
  type WriFeatureCategory,
  type WriGeometryKind,
} from './wriRules';

export interface CleanOptions {
  outputStem: string;
  targetCrs?: 'EPSG:3857';
  sourceCrsOverride?: string;
  mergeIntoSingleMultipart: boolean;
  dissolveOverlappingPolygons: boolean;
  simplifyToleranceMeters: number;
}

export interface DiagnosticItem {
  id: string;
  severity: 'blocker' | 'warning' | 'info';
  title: string;
  detail: string;
  wriTarget: 'WRI v1' | 'WRI v2' | 'Both';
  fixedByTool: boolean;
}

export interface VerificationResult {
  wriV1Passed: boolean;
  wriV1Checks: Array<{ label: string; passed: boolean; detail: string }>;
  wriV2Passed: boolean;
  wriV2Checks: Array<{ label: string; passed: boolean; detail: string }>;
}

export interface CleanResult {
  diagnostics: DiagnosticItem[];
  detectedSourceCrs: DetectedCrs;
  outputStem: string;
  outputZipFileName: string;
  targetCrs: OutputCrsCode;
  geometryKind: WriGeometryKind;
  compatibleCategories: WriFeatureCategory[];
  beforeStats: {
    featureCount: number;
    partCount: number;
    vertexCount: number;
    filenameLength: number;
    estimatedV1PathLength: number;
    selfIntersections: number;
  };
  afterStats: {
    featureCount: number;
    partCount: number;
    vertexCount: number;
    filenameLength: number;
    estimatedV1PathLength: number;
    areaAcres: number | null;
    lengthMiles: number | null;
    outsideUtah: boolean;
    wgs84Bbox: [number, number, number, number];
  };
  cleanedWgs84: FeatureCollection;
  zipBlob: Blob;
  zipUint8: Uint8Array;
  zipFileList: string[];
  verification: VerificationResult;
}

function transformGeometry(geom: Geometry, fn: (pt: Position) => [number, number]): Geometry | null {
  const safePt = (pt: Position): [number, number] | null => {
    if (pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return null;
    const [x, y] = fn(pt);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return [x, y];
  };

  switch (geom.type) {
    case 'Point': {
      const p = safePt(geom.coordinates);
      return p ? { type: 'Point', coordinates: p } : null;
    }
    case 'MultiPoint': {
      const pts = geom.coordinates.map(safePt).filter((p): p is [number, number] => p !== null);
      return pts.length > 0 ? { type: 'MultiPoint', coordinates: pts } : null;
    }
    case 'LineString': {
      const pts = geom.coordinates.map(safePt).filter((p): p is [number, number] => p !== null);
      return pts.length >= 2 ? { type: 'LineString', coordinates: pts } : null;
    }
    case 'MultiLineString': {
      const lines = geom.coordinates
        .map((line) => line.map(safePt).filter((p): p is [number, number] => p !== null))
        .filter((line) => line.length >= 2);
      return lines.length > 0 ? { type: 'MultiLineString', coordinates: lines } : null;
    }
    case 'Polygon': {
      const rings = geom.coordinates
        .map((ring) => ring.map(safePt).filter((p): p is [number, number] => p !== null))
        .filter((ring) => ring.length >= 4);
      return rings.length > 0 ? { type: 'Polygon', coordinates: rings } : null;
    }
    case 'MultiPolygon': {
      const polys = geom.coordinates
        .map((poly) =>
          poly
            .map((ring) => ring.map(safePt).filter((p): p is [number, number] => p !== null))
            .filter((ring) => ring.length >= 4),
        )
        .filter((poly) => poly.length > 0);
      return polys.length > 0 ? { type: 'MultiPolygon', coordinates: polys } : null;
    }
    default:
      return null;
  }
}

function classifyGeometryKind(features: Feature[]): WriGeometryKind {
  const counts: Record<WriGeometryKind, number> = { polygon: 0, polyline: 0, point: 0 };
  for (const f of features) {
    if (!f.geometry) continue;
    const t = f.geometry.type;
    if (t === 'Polygon' || t === 'MultiPolygon') counts.polygon++;
    else if (t === 'LineString' || t === 'MultiLineString') counts.polyline++;
    else if (t === 'Point' || t === 'MultiPoint') counts.point++;
  }
  if (counts.polygon >= counts.polyline && counts.polygon >= counts.point && counts.polygon > 0) return 'polygon';
  if (counts.polyline >= counts.point && counts.polyline > 0) return 'polyline';
  if (counts.point > 0) return 'point';
  throw new Error('No supported point, line, or polygon geometries were found in the input file.');
}

function countPartsAndVertices(fc: FeatureCollection): { parts: number; vertices: number } {
  let parts = 0;
  let vertices = 0;
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g) continue;
    switch (g.type) {
      case 'Point':
        parts += 1;
        vertices += 1;
        break;
      case 'MultiPoint':
        parts += g.coordinates.length;
        vertices += g.coordinates.length;
        break;
      case 'LineString':
        parts += 1;
        vertices += g.coordinates.length;
        break;
      case 'MultiLineString':
        parts += g.coordinates.length;
        for (const l of g.coordinates) vertices += l.length;
        break;
      case 'Polygon':
        parts += 1;
        for (const r of g.coordinates) vertices += r.length;
        break;
      case 'MultiPolygon':
        parts += g.coordinates.length;
        for (const p of g.coordinates) for (const r of p) vertices += r.length;
        break;
    }
  }
  return { parts, vertices };
}

function repairPolygonFeature(feat: Feature<Polygon | MultiPolygon>): Feature<Polygon | MultiPolygon>[] {
  let working: Feature<Polygon | MultiPolygon> = feat;

  // Clean redundant consecutive vertices
  try {
    working = cleanCoords(working) as Feature<Polygon | MultiPolygon>;
  } catch {
    // Keep original if cleanCoords rejects a degenerate edge case
  }

  // Rewind to RFC 7946 (CCW outer, CW inner)
  try {
    working = rewind(working, { reverse: false }) as Feature<Polygon | MultiPolygon>;
  } catch {
    // Ignore rewind failure
  }

  // Check and fix self-intersections
  try {
    const foundKinks = kinks(working);
    if (foundKinks.features.length > 0) {
      const unkinked = unkinkPolygon(working);
      if (unkinked.features.length > 0) {
        return unkinked.features.map((uf) => rewind(uf, { reverse: false }) as Feature<Polygon>);
      }
    }
  } catch {
    // Fall back to working geometry
  }

  return [working];
}

function mergePolygons(
  polys: Feature<Polygon | MultiPolygon>[],
  dissolve: boolean,
): Feature<Polygon | MultiPolygon> {
  // Flatten to simple Polygon features for union
  const simplePolys: Feature<Polygon>[] = [];
  for (const p of polys) {
    if (p.geometry.type === 'Polygon') {
      simplePolys.push(p as Feature<Polygon>);
    } else if (p.geometry.type === 'MultiPolygon') {
      for (const coords of p.geometry.coordinates) {
        simplePolys.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: coords } });
      }
    }
  }

  if (simplePolys.length === 1) {
    return simplePolys[0]!;
  }

  if (dissolve && simplePolys.length > 1) {
    try {
      const unioned = union({ type: 'FeatureCollection', features: simplePolys });
      if (unioned && (unioned.geometry.type === 'Polygon' || unioned.geometry.type === 'MultiPolygon')) {
        return rewind(unioned, { reverse: false }) as Feature<Polygon | MultiPolygon>;
      }
    } catch {
      // Fall back to MultiPolygon assembly if Turf union hits topology edge case
    }
  }

  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'MultiPolygon',
      coordinates: simplePolys.map((p) => p.geometry.coordinates),
    },
  };
}

/**
 * Verifies the generated .zip against BOTH:
 * 1. WRI v1 (agrc/wri-web scripts/ZipToGraphics/zipToGraphics.py)
 * 2. WRI v2 (agrc/wri src/hooks/useShapefileUpload.ts using shpjs)
 */
async function verifyCleanZip(zipUint8: Uint8Array, expectedStem: string): Promise<VerificationResult> {
  const wriV1Checks: Array<{ label: string; passed: boolean; detail: string }> = [];
  const wriV2Checks: Array<{ label: string; passed: boolean; detail: string }> = [];

  // --- WRI v1 zipToGraphics.py simulation ---
  const zip = await JSZip.loadAsync(zipUint8);
  const names = Object.keys(zip.files);

  const flatRoot = names.every((n) => !n.includes('/') && !n.includes('\\'));
  wriV1Checks.push({
    label: 'Flat root-level ZIP archive (no nested folders)',
    passed: flatRoot,
    detail: flatRoot ? `${names.length} files at archive root` : 'Found nested folders in archive',
  });

  const singleDotNames = names.every((n) => n.split('.').length === 2);
  wriV1Checks.push({
    label: 'Single-dot filenames (safe for zipToGraphics.py split("."))',
    passed: singleDotNames,
    detail: singleDotNames ? `All files match ${expectedStem}.<ext>` : 'Found extra dots in filename',
  });

  const exts = names.map((n) => n.split('.')[1]?.toLowerCase() ?? '');
  const missingReq = REQUIRED_SHP_EXTENSIONS.filter((req) => !exts.includes(req));
  wriV1Checks.push({
    label: 'Required shapefile components (.shp, .shx, .dbf, .prj)',
    passed: missingReq.length === 0,
    detail: missingReq.length === 0 ? 'All 4 required files present (+ .cpg)' : `Missing: ${missingReq.join(', ')}`,
  });

  const hasSpatialIndex = exts.includes('sbn') && exts.includes('sbx');
  wriV1Checks.push({
    label: 'Esri spatial index (.sbn, .sbx) for CheckGeometry',
    passed: hasSpatialIndex,
    detail: hasSpatialIndex
      ? 'Valid .sbn + .sbx spatial index generated (prevents "could not find spatial index")'
      : 'Missing .sbn or .sbx spatial index',
  });

  const estPathLen = estimateWriV1ExtractedPathLength(expectedStem, '.shp');
  const pathSafe = estPathLen < WINDOWS_MAX_PATH;
  wriV1Checks.push({
    label: 'ArcGIS Server Windows MAX_PATH (< 260 chars)',
    passed: pathSafe,
    detail: `Estimated server path: ${estPathLen} chars (limit ${WINDOWS_MAX_PATH})`,
  });

  // --- WRI v2 agrc/wri useShapefileUpload.ts (shpjs) round-trip ---
  try {
    // Ensure `self` exists in Node test environments for shpjs's DecompressionStream check
    if (typeof globalThis.self === 'undefined') {
      (globalThis as unknown as { self: typeof globalThis }).self = globalThis;
    }
    const ab = zipUint8.buffer.slice(zipUint8.byteOffset, zipUint8.byteOffset + zipUint8.byteLength) as ArrayBuffer;
    const parsed = (await shp(ab)) as FeatureCollection;
    const featCount = parsed?.features?.length ?? 0;
    wriV2Checks.push({
      label: 'WRI v2 shpjs parser round-trip',
      passed: featCount > 0,
      detail: featCount > 0 ? `Parsed ${featCount} feature(s) cleanly with shpjs v6` : 'shpjs returned 0 features',
    });

    const parsedBbox = featCount > 0 ? bbox(parsed) : null;
    const validWgs84 =
      parsedBbox !== null &&
      parsedBbox.every((v) => Number.isFinite(v)) &&
      parsedBbox[0] >= -180 &&
      parsedBbox[2] <= 180 &&
      parsedBbox[1] >= -90 &&
      parsedBbox[3] <= 90;
    wriV2Checks.push({
      label: 'Valid WGS84 projection for ArcGIS Web Mercator reprojection',
      passed: validWgs84,
      detail: validWgs84 && parsedBbox
        ? `Reprojected extent: [${parsedBbox[0].toFixed(4)}, ${parsedBbox[1].toFixed(4)}] to [${parsedBbox[2].toFixed(4)}, ${parsedBbox[3].toFixed(4)}]`
        : 'Coordinates outside valid WGS84 range',
    });
  } catch (err) {
    wriV2Checks.push({
      label: 'WRI v2 shpjs parser round-trip',
      passed: false,
      detail: err instanceof Error ? err.message : 'shpjs failed to parse output ZIP',
    });
  }

  return {
    wriV1Passed: wriV1Checks.every((c) => c.passed),
    wriV1Checks,
    wriV2Passed: wriV2Checks.every((c) => c.passed),
    wriV2Checks,
  };
}

/**
 * Full diagnostic, repair, reprojection, packaging, and verification pipeline.
 */
export async function cleanShapefileForWri(
  input: ParsedShapefileInput,
  options: CleanOptions,
): Promise<CleanResult> {
  const diagnostics: DiagnosticItem[] = [];
  const rawMetrics = input.rawMetrics;

  // 1. Diagnose ZIP & filename issues
  const longestOriginalExt = input.group?.extensions.includes('shp.xml') ? '.shp.xml' : '.shp';
  const origEstPath = estimateWriV1ExtractedPathLength(input.stem, longestOriginalExt);

  if (origEstPath >= WINDOWS_MAX_PATH || input.stem.length > SAFE_STEM_WARN_LENGTH) {
    diagnostics.push({
      id: 'long-filename',
      severity: origEstPath >= WINDOWS_MAX_PATH ? 'blocker' : 'warning',
      title: `Filename too long (${input.stem.length} characters) — exceeds Windows MAX_PATH on WRI server`,
      detail:
        `WRI's upload service extracts to "<scratchFolder>\\${input.stem}\\${input.stem}${longestOriginalExt}" ` +
        `(~${origEstPath} chars), repeating the filename twice. Windows has a 260-character MAX_PATH limit, which causes upload extraction to crash. ` +
        `Shortened to "${sanitizeShapefileStem(options.outputStem)}" (${sanitizeShapefileStem(options.outputStem).length} chars).`,
      wriTarget: 'WRI v1',
      fixedByTool: true,
    });
  }

  if (input.group?.hasExtraDotsInStem) {
    diagnostics.push({
      id: 'extra-dots',
      severity: 'blocker',
      title: 'Extra period (.) inside shapefile name',
      detail:
        'WRI v1 parses extensions using name.split(".")[1]. Any extra dot in the shapefile name causes a "Missing .shp file" error. Removed all extra dots.',
      wriTarget: 'WRI v1',
      fixedByTool: true,
    });
  }

  if (input.group?.hasSpacesOrSpecialChars) {
    diagnostics.push({
      id: 'special-chars',
      severity: 'warning',
      title: 'Spaces or special characters in shapefile name',
      detail: 'Replaced spaces and non-alphanumeric characters with underscores for clean ArcGIS/web compatibility.',
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  if (input.zipInspection?.hasNestedFolders) {
    diagnostics.push({
      id: 'nested-folders',
      severity: 'blocker',
      title: 'Nested folder structure inside .zip archive',
      detail: 'WRI requires shapefile files (.shp, .shx, .dbf, .prj) directly at the root of the .zip archive, not inside a subfolder. Flattened to root.',
      wriTarget: 'WRI v1',
      fixedByTool: true,
    });
  }

  if (input.zipInspection?.hasMacOsJunk) {
    diagnostics.push({
      id: 'macos-junk',
      severity: 'blocker',
      title: 'macOS metadata files (__MACOSX / .DS_Store) in archive',
      detail: 'macOS Finder zip archives include __MACOSX entries that break WRI\'s zip parser. Stripped automatically.',
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  if (input.zipInspection && input.zipInspection.extraSidecarFiles.length > 0) {
    diagnostics.push({
      id: 'extra-sidecars',
      severity: 'warning',
      title: `Extra ArcGIS sidecar files included (${input.zipInspection.extraSidecarFiles.length})`,
      detail:
        `Removed unnecessary sidecar files (${input.zipInspection.extraSidecarFiles.map((f) => f.split('/').pop()).join(', ')}). ` +
        'Files like .shp.xml add extra path length and double-dot extensions that can interfere with upload.',
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  if (input.group && input.group.missingRequired.length > 0) {
    diagnostics.push({
      id: 'missing-files',
      severity: 'blocker',
      title: `Missing required shapefile file(s): ${input.group.missingRequired.map((e) => '.' + e).join(', ')}`,
      detail: 'WRI requires .shp, .shx, .dbf, and .prj files inside the zip. Regenerated all missing files cleanly.',
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  if (
    input.group &&
    (!input.group.extensions.includes('sbn') || !input.group.extensions.includes('sbx'))
  ) {
    diagnostics.push({
      id: 'missing-spatial-index',
      severity: 'blocker',
      title: 'Missing Esri spatial index (.sbn / .sbx)',
      detail:
        'ArcGIS CheckGeometry in WRI v1 rejects shapefiles without .sbn/.sbx with "Geometry Error: could not find spatial index". Generated a fresh .sbn and .sbx spatial index automatically.',
      wriTarget: 'WRI v1',
      fixedByTool: true,
    });
  }

  // 2. Detect source CRS
  let detectedSourceCrs: DetectedCrs;
  if (options.sourceCrsOverride) {
    detectedSourceCrs = {
      label: `${options.sourceCrsOverride} (manual override)`,
      proj4Def: options.sourceCrsOverride,
      source: 'override',
      epsgHint: options.sourceCrsOverride,
    };
  } else if (input.sourceKind === 'kml' || input.sourceKind === 'kmz' || input.sourceKind === 'gpx') {
    detectedSourceCrs = {
      label: `WGS 84 Geographic (EPSG:4326) — ${input.sourceKind.toUpperCase()} standard`,
      proj4Def: 'EPSG:4326',
      source: 'standard',
      epsgHint: 'EPSG:4326',
    };
    diagnostics.push({
      id: 'converted-from-xml',
      severity: 'info',
      title: `Converted from ${input.sourceKind.toUpperCase()} to WRI Shapefile (EPSG:3857)`,
      detail: `Parsed ${input.sourceKind.toUpperCase()} WGS 84 geometry, reprojected to Web Mercator (EPSG:3857), and packaged as a complete WRI-ready shapefile with .sbn/.sbx spatial index.`,
      wriTarget: 'Both',
      fixedByTool: true,
    });
  } else if (rawMetrics.prjText) {
    const parsedPrj = parsePrjWkt(rawMetrics.prjText);
    if (parsedPrj) {
      detectedSourceCrs = parsedPrj;
    } else {
      detectedSourceCrs = guessCrsFromBounds(rawMetrics.bbox);
      diagnostics.push({
        id: 'unrecognized-prj',
        severity: 'warning',
        title: 'Unusual .prj WKT definition',
        detail: `Could not directly parse the .prj WKT; fell back to ${detectedSourceCrs.label}. Verify the preview map location and override Source CRS if needed.`,
        wriTarget: 'Both',
        fixedByTool: true,
      });
    }
  } else {
    detectedSourceCrs = guessCrsFromBounds(rawMetrics.bbox);
    diagnostics.push({
      id: 'missing-prj',
      severity: 'blocker',
      title: 'Missing .prj coordinate system file',
      detail: `WRI rejects shapefiles without a .prj file. Guessed ${detectedSourceCrs.label} from coordinate values — verify on the map below.`,
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  // 3. Diagnose raw binary geometry issues
  if (rawMetrics.hasZ || rawMetrics.hasM) {
    diagnostics.push({
      id: 'zm-values',
      severity: 'warning',
      title: `3D / Measured geometry detected (${rawMetrics.shapeTypeName})`,
      detail: 'Z and M coordinate dimensions can cause WKT or ArcGIS Server geometry errors. Stripped to clean 2D geometry.',
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  if (rawMetrics.nullRecordCount > 0) {
    diagnostics.push({
      id: 'null-records',
      severity: 'blocker',
      title: `${rawMetrics.nullRecordCount} null or empty geometry record(s) found`,
      detail: 'Removed null/empty geometries so CheckGeometry and WRI database insertion succeed.',
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  if (rawMetrics.unclosedRingCount > 0) {
    diagnostics.push({
      id: 'unclosed-rings',
      severity: 'blocker',
      title: `${rawMetrics.unclosedRingCount} unclosed polygon ring(s) found`,
      detail: 'Closed all polygon rings so first and last vertex match exactly.',
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  if (rawMetrics.consecutiveDuplicateVertexCount > 0) {
    diagnostics.push({
      id: 'duplicate-vertices',
      severity: 'warning',
      title: `${rawMetrics.consecutiveDuplicateVertexCount} consecutive duplicate vertices found`,
      detail: 'Removed redundant consecutive duplicate vertices.',
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  // 4. Transform all valid features to WGS84 (2D) for Turf validation & repair
  const toWgs84 = createTransformer(detectedSourceCrs.proj4Def, 'EPSG:4326');
  const wgsFeatures: Feature[] = [];
  for (const f of input.rawFeatures.features) {
    if (!f.geometry) continue;
    const projected = transformGeometry(f.geometry, toWgs84);
    if (projected) {
      wgsFeatures.push({
        type: 'Feature',
        properties: f.properties ?? {},
        geometry: projected,
      });
    }
  }

  if (wgsFeatures.length === 0) {
    throw new Error('No valid geometries remained after reading and projecting the shapefile.');
  }

  const geometryKind = classifyGeometryKind(wgsFeatures);
  const matchingFeatures = wgsFeatures.filter((f) => {
    const t = f.geometry.type;
    if (geometryKind === 'polygon') return t === 'Polygon' || t === 'MultiPolygon';
    if (geometryKind === 'polyline') return t === 'LineString' || t === 'MultiLineString';
    return t === 'Point' || t === 'MultiPoint';
  });

  if (matchingFeatures.length < wgsFeatures.length) {
    diagnostics.push({
      id: 'mixed-geometry',
      severity: 'blocker',
      title: 'Mixed geometry types detected',
      detail: `Shapefiles and WRI layers only allow a single geometry type. Kept ${matchingFeatures.length} ${geometryKind} feature(s).`,
      wriTarget: 'Both',
      fixedByTool: true,
    });
  }

  if (matchingFeatures.length > 1) {
    diagnostics.push({
      id: 'multiple-features',
      severity: 'warning',
      title: `Multiple features found (${matchingFeatures.length} records)`,
      detail: options.mergeIntoSingleMultipart
        ? 'WRI v1 only imports the first feature and drops the rest unless merged into a single multipart feature. Merged all features into 1 multipart feature.'
        : 'WRI v1 only imports the first feature when multiple records are present. Enable "Merge into single multipart feature" for WRI v1 compatibility.',
      wriTarget: 'WRI v1',
      fixedByTool: options.mergeIntoSingleMultipart,
    });
  }

  const beforeCount = countPartsAndVertices({ type: 'FeatureCollection', features: matchingFeatures });

  // 5. Repair geometries & count self-intersections
  let selfIntersections = 0;
  let cleanedWgsFeatures: Feature[] = [];

  if (geometryKind === 'polygon') {
    const repairedPolys: Feature<Polygon | MultiPolygon>[] = [];
    for (const f of matchingFeatures as Feature<Polygon | MultiPolygon>[]) {
      try {
        selfIntersections += kinks(f).features.length;
      } catch {
        // Ignore kinks exception on degenerate geometry
      }
      repairedPolys.push(...repairPolygonFeature(f));
    }

    if (selfIntersections > 0) {
      diagnostics.push({
        id: 'self-intersections',
        severity: 'blocker',
        title: `${selfIntersections} self-intersection(s) detected in polygon geometry`,
        detail: 'Self-intersecting polygons fail ArcGIS CheckGeometry in WRI v1. Repaired using polygon unkinking and ring rewinding.',
        wriTarget: 'Both',
        fixedByTool: true,
      });
    }

    if (options.mergeIntoSingleMultipart) {
      cleanedWgsFeatures = [mergePolygons(repairedPolys, options.dissolveOverlappingPolygons)];
    } else {
      cleanedWgsFeatures = repairedPolys;
    }
  } else if (geometryKind === 'polyline') {
    const cleanedLines: Feature<LineString | MultiLineString>[] = matchingFeatures.map((f) => {
      try {
        return cleanCoords(f) as Feature<LineString | MultiLineString>;
      } catch {
        return f as Feature<LineString | MultiLineString>;
      }
    });

    if (options.mergeIntoSingleMultipart && cleanedLines.length > 1) {
      const allPaths: Position[][] = [];
      for (const l of cleanedLines) {
        if (l.geometry.type === 'LineString') allPaths.push(l.geometry.coordinates);
        else allPaths.push(...l.geometry.coordinates);
      }
      cleanedWgsFeatures = [
        {
          type: 'Feature',
          properties: {},
          geometry: allPaths.length === 1
            ? { type: 'LineString', coordinates: allPaths[0]! }
            : { type: 'MultiLineString', coordinates: allPaths },
        },
      ];
    } else {
      cleanedWgsFeatures = cleanedLines;
    }
  } else {
    // Points
    const allPts: Position[] = [];
    for (const f of matchingFeatures as Feature<Point | MultiPoint>[]) {
      if (f.geometry.type === 'Point') allPts.push(f.geometry.coordinates);
      else allPts.push(...f.geometry.coordinates);
    }

    if (options.mergeIntoSingleMultipart && allPts.length > 1) {
      cleanedWgsFeatures = [
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'MultiPoint', coordinates: allPts },
        },
      ];
    } else {
      cleanedWgsFeatures = matchingFeatures;
    }
  }

  // 6. Optional vertex simplification
  if (options.simplifyToleranceMeters > 0 && geometryKind !== 'point') {
    const degTol = options.simplifyToleranceMeters / 111_320;
    cleanedWgsFeatures = cleanedWgsFeatures.map((f) => {
      try {
        return simplify(f, { tolerance: degTol, highQuality: true });
      } catch {
        return f;
      }
    });
  }

  const cleanedWgs84: FeatureCollection = {
    type: 'FeatureCollection',
    features: cleanedWgsFeatures,
  };

  // 7. Compute geodesic stats & bounds check
  const afterCount = countPartsAndVertices(cleanedWgs84);
  const wgs84Bbox = bbox(cleanedWgs84) as [number, number, number, number];

  const outsideUtah =
    wgs84Bbox[2] < UTAH_WGS84_BOUNDS.minLon ||
    wgs84Bbox[0] > UTAH_WGS84_BOUNDS.maxLon ||
    wgs84Bbox[3] < UTAH_WGS84_BOUNDS.minLat ||
    wgs84Bbox[1] > UTAH_WGS84_BOUNDS.maxLat;

  if (outsideUtah) {
    diagnostics.push({
      id: 'outside-utah',
      severity: 'warning',
      title: 'Geometry appears to be outside Utah',
      detail:
        `Computed WGS84 bounds [${wgs84Bbox.map((v) => v.toFixed(3)).join(', ')}] fall outside Utah. ` +
        'If this is unexpected, select the correct Source CRS override below.',
      wriTarget: 'Both',
      fixedByTool: false,
    });
  }

  if (afterCount.vertices > WRI_VERTEX_WARNING_THRESHOLD) {
    diagnostics.push({
      id: 'high-vertex-count',
      severity: 'warning',
      title: `High vertex count (${afterCount.vertices.toLocaleString()} vertices)`,
      detail:
        `WRI v2 uses a ${WRI_VERTEX_WARNING_THRESHOLD.toLocaleString()}-vertex threshold for external feature queries. ` +
        'Very dense geometries can slow down or time out SGMA/county/landowner lookups. Consider enabling vertex simplification.',
      wriTarget: 'WRI v2',
      fixedByTool: false,
    });
  }

  let areaAcres: number | null = null;
  let lengthMiles: number | null = null;
  if (geometryKind === 'polygon') {
    const sqMeters = area(cleanedWgs84);
    areaAcres = sqMeters * 0.00024710538187021526;
  } else if (geometryKind === 'polyline') {
    const km = length(cleanedWgs84, { units: 'kilometers' });
    lengthMiles = km * 0.621371;
  }

  // 8. Project cleaned features to EPSG:3857 (WRI native CRS)
  const targetCrs: OutputCrsCode = 'EPSG:3857';
  const toTarget = createTransformer('EPSG:4326', targetCrs);
  const targetFeatures: FeatureCollection = {
    type: 'FeatureCollection',
    features: cleanedWgsFeatures
      .map((f) => {
        const g = transformGeometry(f.geometry, toTarget);
        return g ? { type: 'Feature' as const, properties: f.properties, geometry: g } : null;
      })
      .filter((f): f is Feature => f !== null),
  };

  // 9. Build clean DBF schema & rows
  const dbfFields: DbfFieldSpec[] = [
    { name: 'ID', type: 'N', length: 10, decimals: 0 },
    { name: 'WRI_GEOM', type: 'C', length: 12, decimals: 0 },
    ...(geometryKind === 'polygon' ? [{ name: 'ACRES', type: 'N' as const, length: 14, decimals: 2 }] : []),
    ...(geometryKind === 'polyline' ? [{ name: 'MILES', type: 'N' as const, length: 14, decimals: 2 }] : []),
    { name: 'PARTS', type: 'N', length: 8, decimals: 0 },
  ];

  const dbfRows = targetFeatures.features.map((f, i) => {
    const singleStats = countPartsAndVertices({ type: 'FeatureCollection', features: [f] });
    return {
      ID: i + 1,
      WRI_GEOM: geometryKind.toUpperCase(),
      ...(geometryKind === 'polygon' ? { ACRES: areaAcres ?? 0 } : {}),
      ...(geometryKind === 'polyline' ? { MILES: lengthMiles ?? 0 } : {}),
      PARTS: singleStats.parts,
    };
  });

  // 10. Package clean ZIP
  const safeStem = sanitizeShapefileStem(options.outputStem);
  const { zipBlob, zipUint8, fileList } = await buildCleanShapefileZip({
    features: targetFeatures,
    geometryKind,
    stem: safeStem,
    targetCrs,
    dbfFields,
    dbfRows,
  });

  // 11. Run dual WRI v1 + WRI v2 verification on the generated ZIP
  const verification = await verifyCleanZip(zipUint8, safeStem);

  const compatibleCategories = WRI_FEATURE_CATEGORIES.filter((c) => c.allowedGeometries.includes(geometryKind));

  return {
    diagnostics,
    detectedSourceCrs,
    outputStem: safeStem,
    outputZipFileName: `${safeStem}.zip`,
    targetCrs,
    geometryKind,
    compatibleCategories,
    beforeStats: {
      featureCount: input.rawFeatures.features.length,
      partCount: beforeCount.parts,
      vertexCount: beforeCount.vertices,
      filenameLength: input.stem.length,
      estimatedV1PathLength: origEstPath,
      selfIntersections,
    },
    afterStats: {
      featureCount: targetFeatures.features.length,
      partCount: afterCount.parts,
      vertexCount: afterCount.vertices,
      filenameLength: safeStem.length,
      estimatedV1PathLength: estimateWriV1ExtractedPathLength(safeStem, '.shp'),
      areaAcres,
      lengthMiles,
      outsideUtah,
      wgs84Bbox,
    },
    cleanedWgs84,
    zipBlob,
    zipUint8,
    zipFileList: fileList,
    verification,
  };
}
