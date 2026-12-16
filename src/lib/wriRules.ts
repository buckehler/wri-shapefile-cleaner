export type OutputCrsCode = 'EPSG:3857' | 'EPSG:4326' | 'EPSG:26912';

export type WriGeometryKind = 'polygon' | 'polyline' | 'point';

export interface WriFeatureCategory {
  name: string;
  table: 'POLY' | 'LINE' | 'POINT';
  allowedGeometries: WriGeometryKind[];
  note?: string;
}

/**
 * WRI Feature Types from agrc/wri (functions/src/utils.ts & src/components/featureGeometryUpload.ts)
 * and agrc/wri-web (scripts/ZipToGraphics/zipToGraphics.py).
 */
export const WRI_FEATURE_CATEGORIES: WriFeatureCategory[] = [
  { name: 'Terrestrial Treatment Area', table: 'POLY', allowedGeometries: ['polygon', 'polyline'], note: 'Polylines supported via buffered-line mode in WRI v2' },
  { name: 'Aquatic/Riparian Treatment Area', table: 'POLY', allowedGeometries: ['polygon', 'polyline'], note: 'Polylines supported via buffered-line mode in WRI v2' },
  { name: 'Affected Area', table: 'POLY', allowedGeometries: ['polygon', 'polyline'] },
  { name: 'Easement/Acquisition', table: 'POLY', allowedGeometries: ['polygon', 'polyline'] },
  { name: 'Fence', table: 'LINE', allowedGeometries: ['polyline'] },
  { name: 'Pipeline', table: 'LINE', allowedGeometries: ['polyline'] },
  { name: 'Dam', table: 'LINE', allowedGeometries: ['polyline'] },
  { name: 'Guzzler', table: 'POINT', allowedGeometries: ['point'] },
  { name: 'Water Development Point Feature', table: 'POINT', allowedGeometries: ['point'] },
  { name: 'Fish Passage Structure', table: 'POINT', allowedGeometries: ['point'] },
  { name: 'Other Point Feature', table: 'POINT', allowedGeometries: ['point'] },
];

/**
 * On ArcGIS Server (WRI v1 zipToGraphics.py), the server extracts to:
 *   join(arcpy.env.scratchFolder, zfile_name, zfile_name + '.shp')
 * where scratchFolder is typically ~110 chars (e.g.
 * C:\arcgisserver\directories\arcgisjobs\wri\ziptographics_gpserver\j<32hex>\scratch).
 * Because zfile_name is repeated TWICE in the path, any stem longer than ~60 chars
 * risks exceeding Windows MAX_PATH (260 chars), and >70 chars reliably crashes extractall().
 * We enforce a conservative 32-char output stem limit (and warn above 40 chars).
 */
export const WRI_SERVER_SCRATCH_ESTIMATE = 115;
export const WINDOWS_MAX_PATH = 260;
export const SAFE_STEM_WARN_LENGTH = 40;
export const SAFE_STEM_MAX_OUTPUT_LENGTH = 32;

/**
 * From agrc/wri functions/src/handlers/extractions.ts:
 * Geometries with >5,000 vertices trigger bbox fallback queries against external feature services
 * and can slow down or time out SGMA/county/landowner lookups.
 */
export const WRI_VERTEX_WARNING_THRESHOLD = 5000;

/**
 * Rough bounding box for Utah (with a generous buffer for border projects) in WGS84 degrees.
 */
export const UTAH_WGS84_BOUNDS = {
  minLon: -114.5,
  maxLon: -108.5,
  minLat: 36.5,
  maxLat: 42.5,
};

/**
 * Required shapefile component extensions for WRI uploads.
 */
export const REQUIRED_SHP_EXTENSIONS = ['shp', 'shx', 'dbf', 'prj'] as const;

/**
 * Standard Esri PRJ WKT strings verified compatible with BOTH:
 * - ArcGIS / arcpy (WRI v1 zipToGraphics.py: arcpy.SpatialReference(3857))
 * - shpjs / proj4js (WRI v2 useShapefileUpload.ts)
 */
export const ESRI_PRJ_WKT: Record<OutputCrsCode, string> = {
  'EPSG:3857':
    'PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Mercator_Auxiliary_Sphere"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",0.0],PARAMETER["Standard_Parallel_1",0.0],PARAMETER["Auxiliary_Sphere_Type",0.0],UNIT["Meter",1.0]]',
  'EPSG:4326':
    'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]',
  'EPSG:26912':
    'PROJCS["NAD_1983_UTM_Zone_12N",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-111.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]',
};

export const OUTPUT_CRS_OPTIONS: Array<{ code: OutputCrsCode; label: string; description: string }> = [
  {
    code: 'EPSG:3857',
    label: 'EPSG:3857 — Web Mercator (Recommended)',
    description: 'Native CRS of WRI database & portal; skips server reprojection in WRI v1 and matches WRI v2.',
  },
  {
    code: 'EPSG:4326',
    label: 'EPSG:4326 — WGS 84 (Lat/Lon)',
    description: 'Universal geographic degrees; supported by both WRI v1 and WRI v2.',
  },
  {
    code: 'EPSG:26912',
    label: 'EPSG:26912 — NAD83 / UTM Zone 12N',
    description: 'Standard Utah GIS metric projection; reprojected to 3857 on upload by WRI.',
  },
];

/**
 * Generates a safe, short WRI-compatible shapefile stem:
 * - Only ASCII letters, digits, and underscores (no dots, spaces, or special chars)
 * - Starts with a letter
 * - Max length <= SAFE_STEM_MAX_OUTPUT_LENGTH (32 chars)
 */
export function sanitizeShapefileStem(rawName: string, maxLen = SAFE_STEM_MAX_OUTPUT_LENGTH): string {
  // Strip any directory path and extensions
  const base = rawName.split(/[\\/]/).pop() ?? 'wri_feature';
  const withoutExt = base.replace(/\.(zip|shp|geojson|json)$/i, '');

  // Replace non-alphanumeric with underscores, collapse repeated underscores
  let cleaned = withoutExt
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  // Strip redundant _CLEAN / _OVERLAP noise if name is overly long
  if (cleaned.length > maxLen) {
    cleaned = cleaned
      .replace(/_CLEAN_OVERLAP$/i, '')
      .replace(/_CLEAN_/gi, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  if (!cleaned) {
    cleaned = 'wri_feature';
  }

  // Must start with a letter for strict GIS / ArcGIS compatibility
  if (!/^[A-Za-z]/.test(cleaned)) {
    cleaned = `wri_${cleaned}`;
  }

  // Reserve space for _clean suffix if we want, or just truncate cleanly at word boundary
  if (cleaned.length > maxLen) {
    const truncated = cleaned.slice(0, maxLen).replace(/_+$/, '');
    cleaned = truncated || 'wri_feature';
  }

  return cleaned;
}

/**
 * Estimates the worst-case extracted file path length inside WRI v1's zipToGraphics.py:
 *   <scratchFolder>\<stem>\<stem>.<longestExt>
 */
export function estimateWriV1ExtractedPathLength(stem: string, longestExt = '.shp'): number {
  return WRI_SERVER_SCRATCH_ESTIMATE + 1 + stem.length + 1 + stem.length + longestExt.length;
}
