import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import JSZip from 'jszip';

/**
 * Strips XML comments and CDATA wrappers for clean tag extraction.
 */
function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * Extracts all inner contents of matching XML tags (case-insensitive, supports optional namespace prefix).
 */
function extractTagContents(xml: string, localTagName: string): string[] {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localTagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${localTagName}>`, 'gi');
  const matches: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    matches.push(m[1]!);
  }
  return matches;
}

/**
 * Parses a KML <coordinates> text block ("lon,lat[,alt] lon,lat[,alt] ...") into 2D [lon, lat] positions.
 */
function parseKmlCoordinates(coordText: string): Position[] {
  const tokens = coordText
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .trim()
    .split(/\s+/);
  const pts: Position[] = [];
  for (const tok of tokens) {
    if (!tok) continue;
    const parts = tok.split(',');
    if (parts.length < 2) continue;
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      pts.push([lon, lat]);
    }
  }
  return pts;
}

function parseKmlGeometriesFromBlock(block: string): Geometry[] {
  const geometries: Geometry[] = [];

  // Polygons (with outerBoundaryIs + optional innerBoundaryIs holes)
  const polyBlocks = extractTagContents(block, 'Polygon');
  for (const polyXml of polyBlocks) {
    const outerBlocks = extractTagContents(polyXml, 'outerBoundaryIs');
    if (outerBlocks.length === 0) continue;
    const outerCoordsBlock = extractTagContents(outerBlocks[0]!, 'coordinates')[0];
    if (!outerCoordsBlock) continue;
    const outerRing = parseKmlCoordinates(outerCoordsBlock);
    if (outerRing.length < 4) continue;
    // Ensure closed
    const first = outerRing[0]!;
    const last = outerRing[outerRing.length - 1]!;
    if (first[0] !== last[0] || first[1] !== last[1]) {
      outerRing.push([first[0]!, first[1]!]);
    }

    const rings: Position[][] = [outerRing];
    const innerBlocks = extractTagContents(polyXml, 'innerBoundaryIs');
    for (const innerXml of innerBlocks) {
      const innerCoordsBlock = extractTagContents(innerXml, 'coordinates')[0];
      if (!innerCoordsBlock) continue;
      const hole = parseKmlCoordinates(innerCoordsBlock);
      if (hole.length >= 4) {
        const hf = hole[0]!;
        const hl = hole[hole.length - 1]!;
        if (hf[0] !== hl[0] || hf[1] !== hl[1]) {
          hole.push([hf[0]!, hf[1]!]);
        }
        rings.push(hole);
      }
    }

    geometries.push({ type: 'Polygon', coordinates: rings });
  }

  // LineStrings (exclude LinearRings inside Polygons)
  const lineBlocks = extractTagContents(block, 'LineString');
  for (const lineXml of lineBlocks) {
    const coordsBlock = extractTagContents(lineXml, 'coordinates')[0];
    if (!coordsBlock) continue;
    const pts = parseKmlCoordinates(coordsBlock);
    if (pts.length >= 2) {
      geometries.push({ type: 'LineString', coordinates: pts });
    }
  }

  // gx:Track (<gx:coord>lon lat [alt]</gx:coord>)
  const trackBlocks = extractTagContents(block, 'Track');
  for (const trackXml of trackBlocks) {
    const gxCoords = extractTagContents(trackXml, 'coord');
    const pts: Position[] = [];
    for (const c of gxCoords) {
      const parts = c.trim().split(/\s+/);
      if (parts.length >= 2) {
        const lon = Number(parts[0]);
        const lat = Number(parts[1]);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          pts.push([lon, lat]);
        }
      }
    }
    if (pts.length >= 2) {
      geometries.push({ type: 'LineString', coordinates: pts });
    }
  }

  // Points
  const pointBlocks = extractTagContents(block, 'Point');
  for (const ptXml of pointBlocks) {
    const coordsBlock = extractTagContents(ptXml, 'coordinates')[0];
    if (!coordsBlock) continue;
    const pts = parseKmlCoordinates(coordsBlock);
    if (pts.length >= 1) {
      geometries.push({ type: 'Point', coordinates: pts[0]! });
    }
  }

  return geometries;
}

/**
 * Parses a KML string into a WGS84 2D GeoJSON FeatureCollection.
 */
export function parseKmlString(kmlText: string): {
  features: FeatureCollection;
  hasAltitude: boolean;
} {
  const cleanXml = stripXmlComments(kmlText);
  const placemarks = extractTagContents(cleanXml, 'Placemark');
  const blocksToScan = placemarks.length > 0 ? placemarks : [cleanXml];

  // Detect if any 3D altitude values are present
  const hasAltitude = /<coordinates[^>]*>[\s\S]*?-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+/i.test(cleanXml);

  const features: Feature[] = [];
  for (const block of blocksToScan) {
    const nameMatch = extractTagContents(block, 'name')[0]?.replace(/<[^>]+>/g, '').trim();
    const geoms = parseKmlGeometriesFromBlock(block);
    for (const geometry of geoms) {
      features.push({
        type: 'Feature',
        properties: nameMatch ? { NAME: nameMatch } : {},
        geometry,
      });
    }
  }

  if (features.length === 0) {
    throw new Error('No Point, LineString, or Polygon geometries were found in the KML file.');
  }

  return {
    features: { type: 'FeatureCollection', features },
    hasAltitude,
  };
}

/**
 * Extracts and parses the primary KML document inside a KMZ archive.
 */
export async function parseKmzBuffer(buffer: ArrayBuffer): Promise<{
  features: FeatureCollection;
  hasAltitude: boolean;
  kmlFileName: string;
}> {
  const zip = await JSZip.loadAsync(buffer);
  const kmlEntries = Object.keys(zip.files).filter(
    (name) => !zip.files[name]!.dir && name.toLowerCase().endsWith('.kml') && !name.startsWith('__MACOSX/'),
  );

  if (kmlEntries.length === 0) {
    throw new Error('No .kml file was found inside the uploaded .kmz archive.');
  }

  // Prefer doc.kml at root per OGC KMZ convention
  const primaryName =
    kmlEntries.find((n) => n.toLowerCase() === 'doc.kml') ??
    kmlEntries.find((n) => !n.includes('/')) ??
    kmlEntries[0]!;

  const kmlText = await zip.file(primaryName)!.async('string');
  const { features, hasAltitude } = parseKmlString(kmlText);
  return { features, hasAltitude, kmlFileName: primaryName };
}

/**
 * Parses attributes lat="..." lon="..." from a GPX point tag (<wpt>, <trkpt>, <rtept>).
 */
function parseGpxPointAttrs(tagHeader: string): Position | null {
  const latMatch = tagHeader.match(/\blat\s*=\s*["']([^"']+)["']/i);
  const lonMatch = tagHeader.match(/\blon\s*=\s*["']([^"']+)["']/i);
  if (!latMatch || !lonMatch) return null;
  const lat = Number(latMatch[1]);
  const lon = Number(lonMatch[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return [lon, lat];
}

function extractGpxPoints(xml: string, tagName: 'trkpt' | 'rtept'): Position[] {
  const re = new RegExp(`<${tagName}\\b([^>]*)(?:\\/>|>[\\s\\S]*?<\\/${tagName}>)`, 'gi');
  const pts: Position[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const pt = parseGpxPointAttrs(m[1]!);
    if (pt) pts.push(pt);
  }
  return pts;
}

/**
 * Parses a GPX XML string (tracks, routes, and waypoints) into a WGS84 2D GeoJSON FeatureCollection.
 */
export function parseGpxString(gpxText: string): {
  features: FeatureCollection;
  hasElevation: boolean;
} {
  const cleanXml = stripXmlComments(gpxText);
  const hasElevation = /<ele>/i.test(cleanXml);
  const features: Feature[] = [];

  // Tracks (<trk> -> <trkseg> -> <trkpt>)
  const tracks = extractTagContents(cleanXml, 'trk');
  for (const trkXml of tracks) {
    const name = extractTagContents(trkXml, 'name')[0]?.replace(/<[^>]+>/g, '').trim();
    const segs = extractTagContents(trkXml, 'trkseg');
    const paths: Position[][] = [];
    for (const segXml of segs) {
      const pts = extractGpxPoints(segXml, 'trkpt');
      if (pts.length >= 2) paths.push(pts);
    }
    if (paths.length === 1) {
      features.push({
        type: 'Feature',
        properties: name ? { NAME: name } : {},
        geometry: { type: 'LineString', coordinates: paths[0]! },
      });
    } else if (paths.length > 1) {
      features.push({
        type: 'Feature',
        properties: name ? { NAME: name } : {},
        geometry: { type: 'MultiLineString', coordinates: paths },
      });
    }
  }

  // Routes (<rte> -> <rtept>)
  const routes = extractTagContents(cleanXml, 'rte');
  for (const rteXml of routes) {
    const name = extractTagContents(rteXml, 'name')[0]?.replace(/<[^>]+>/g, '').trim();
    const pts = extractGpxPoints(rteXml, 'rtept');
    if (pts.length >= 2) {
      features.push({
        type: 'Feature',
        properties: name ? { NAME: name } : {},
        geometry: { type: 'LineString', coordinates: pts },
      });
    }
  }

  // Waypoints (<wpt lat="..." lon="...">)
  const wptRe = /<wpt\b([^>]*)(?:\/>|>([\s\S]*?)<\/wpt>)/gi;
  let m: RegExpExecArray | null;
  while ((m = wptRe.exec(cleanXml)) !== null) {
    const pt = parseGpxPointAttrs(m[1]!);
    if (!pt) continue;
    const inner = m[2] ?? '';
    const name = extractTagContents(inner, 'name')[0]?.replace(/<[^>]+>/g, '').trim();
    features.push({
      type: 'Feature',
      properties: name ? { NAME: name } : {},
      geometry: { type: 'Point', coordinates: pt },
    });
  }

  if (features.length === 0) {
    throw new Error('No tracks (<trk>), routes (<rte>), or waypoints (<wpt>) were found in the GPX file.');
  }

  return {
    features: { type: 'FeatureCollection', features },
    hasElevation,
  };
}
