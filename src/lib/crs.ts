import proj4 from 'proj4';
import type { Position } from 'geojson';
import type { OutputCrsCode } from './wriRules';

// Register common Utah & web GIS coordinate systems
proj4.defs(
  'EPSG:3857',
  '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs +type=crs',
);
proj4.defs('EPSG:4326', '+proj=longlat +datum=WGS84 +no_defs +type=crs');
proj4.defs('EPSG:4269', '+proj=longlat +datum=NAD83 +no_defs +type=crs');
proj4.defs('EPSG:26912', '+proj=utm +zone=12 +datum=NAD83 +units=m +no_defs +type=crs');
proj4.defs('EPSG:26911', '+proj=utm +zone=11 +datum=NAD83 +units=m +no_defs +type=crs');
proj4.defs('EPSG:32612', '+proj=utm +zone=12 +datum=WGS84 +units=m +no_defs +type=crs');
// Utah State Plane (meters)
proj4.defs(
  'EPSG:3560',
  '+proj=lcc +lat_0=40.3333333333333 +lon_0=-111.5 +lat_1=41.7833333333333 +lat_2=40.7166666666667 +x_0=500000 +y_0=1000000 +datum=NAD83 +units=m +no_defs +type=crs',
);
proj4.defs(
  'EPSG:3566',
  '+proj=lcc +lat_0=38.3333333333333 +lon_0=-111.5 +lat_1=40.65 +lat_2=39.0166666666667 +x_0=500000 +y_0=2000000 +datum=NAD83 +units=m +no_defs +type=crs',
);
proj4.defs(
  'EPSG:3567',
  '+proj=lcc +lat_0=36.6666666666667 +lon_0=-111.5 +lat_1=38.35 +lat_2=37.2166666666667 +x_0=500000 +y_0=3000000 +datum=NAD83 +units=m +no_defs +type=crs',
);
// Utah State Plane (US Survey Feet)
proj4.defs(
  'EPSG:2281',
  '+proj=lcc +lat_0=38.3333333333333 +lon_0=-111.5 +lat_1=40.65 +lat_2=39.0166666666667 +x_0=500000.0001016 +y_0=2000000.0001016 +datum=NAD83 +units=us-ft +no_defs +type=crs',
);

export interface DetectedCrs {
  label: string;
  proj4Def: string;
  source: 'prj' | 'heuristic' | 'override' | 'standard';
  epsgHint?: string;
}

export const FALLBACK_CRS_CHOICES: Array<{ code: string; label: string }> = [
  { code: 'EPSG:26912', label: 'NAD83 / UTM Zone 12N (EPSG:26912) — Utah standard' },
  { code: 'EPSG:3857', label: 'WGS 84 / Web Mercator (EPSG:3857)' },
  { code: 'EPSG:4326', label: 'WGS 84 Geographic Lat/Lon (EPSG:4326)' },
  { code: 'EPSG:4269', label: 'NAD83 Geographic Lat/Lon (EPSG:4269)' },
  { code: 'EPSG:32612', label: 'WGS 84 / UTM Zone 12N (EPSG:32612)' },
  { code: 'EPSG:3566', label: 'NAD83 / Utah Central Meters (EPSG:3566)' },
  { code: 'EPSG:3560', label: 'NAD83 / Utah North Meters (EPSG:3560)' },
  { code: 'EPSG:3567', label: 'NAD83 / Utah South Meters (EPSG:3567)' },
  { code: 'EPSG:2281', label: 'NAD83 / Utah Central US Feet (EPSG:2281)' },
];

/**
 * Resolves a PRJ WKT string into a working proj4 definition.
 * Handles common Esri WKT quirks (like Mercator_Auxiliary_Sphere) cleanly.
 */
export function parsePrjWkt(prjText: string): DetectedCrs | null {
  const trimmed = prjText.trim();
  if (!trimmed) return null;

  // Match well-known Esri WKT names directly for rock-solid accuracy
  if (/WGS_1984_Web_Mercator_Auxiliary_Sphere|Mercator_Auxiliary_Sphere|EPSG["'\s,]+3857|102100/i.test(trimmed)) {
    return {
      label: 'WGS 84 / Web Mercator Auxiliary Sphere (EPSG:3857)',
      proj4Def: 'EPSG:3857',
      source: 'prj',
      epsgHint: 'EPSG:3857',
    };
  }

  if (/NAD_1983_UTM_Zone_12N|NAD83\s*\/\s*UTM\s*zone\s*12N/i.test(trimmed)) {
    return {
      label: 'NAD83 / UTM Zone 12N (EPSG:26912)',
      proj4Def: 'EPSG:26912',
      source: 'prj',
      epsgHint: 'EPSG:26912',
    };
  }

  if (/WGS_1984_UTM_Zone_12N|WGS\s*84\s*\/\s*UTM\s*zone\s*12N/i.test(trimmed)) {
    return {
      label: 'WGS 84 / UTM Zone 12N (EPSG:32612)',
      proj4Def: 'EPSG:32612',
      source: 'prj',
      epsgHint: 'EPSG:32612',
    };
  }

  if (/^GEOGCS\["GCS_WGS_1984"/i.test(trimmed) && !/^PROJCS/i.test(trimmed)) {
    return {
      label: 'WGS 84 Geographic (EPSG:4326)',
      proj4Def: 'EPSG:4326',
      source: 'prj',
      epsgHint: 'EPSG:4326',
    };
  }

  if (/^GEOGCS\["GCS_North_American_1983"/i.test(trimmed) && !/^PROJCS/i.test(trimmed)) {
    return {
      label: 'NAD83 Geographic (EPSG:4269)',
      proj4Def: 'EPSG:4269',
      source: 'prj',
      epsgHint: 'EPSG:4269',
    };
  }

  // Try proj4 directly on the WKT
  try {
    const testConverter = proj4(trimmed, 'EPSG:4326');
    // Smoke-test that proj4 actually constructed a converter
    if (testConverter) {
      const nameMatch = trimmed.match(/(?:PROJCS|GEOGCS)\["([^"]+)"/i);
      return {
        label: nameMatch?.[1] ? `${nameMatch[1]} (from .prj)` : 'Custom CRS (from .prj)',
        proj4Def: trimmed,
        source: 'prj',
      };
    }
  } catch {
    // Fall through to null if proj4 can't parse WKT
  }

  return null;
}

/**
 * Heuristic CRS guess when a shapefile is missing its .prj file,
 * tuned for Utah coordinates.
 */
export function guessCrsFromBounds(bbox: [number, number, number, number]): DetectedCrs {
  const [minX, minY, maxX, maxY] = bbox;

  // Geographic degrees
  if (minX >= -180 && maxX <= 180 && minY >= -90 && maxY <= 90) {
    return {
      label: 'WGS 84 Geographic (EPSG:4326) — guessed from coordinates',
      proj4Def: 'EPSG:4326',
      source: 'heuristic',
      epsgHint: 'EPSG:4326',
    };
  }

  // Web Mercator in Utah (~ -12.8e6..-12.0e6, 4.3e6..5.2e6)
  if (minX < -10_000_000 && maxX > -15_000_000 && minY > 3_500_000 && maxY < 6_000_000) {
    return {
      label: 'WGS 84 / Web Mercator (EPSG:3857) — guessed from coordinates',
      proj4Def: 'EPSG:3857',
      source: 'heuristic',
      epsgHint: 'EPSG:3857',
    };
  }

  // UTM Zone 12N in Utah (~ 200,000..750,000 E, 4,050,000..4,700,000 N)
  if (minX > 150_000 && maxX < 850_000 && minY > 4_000_000 && maxY < 4_800_000) {
    return {
      label: 'NAD83 / UTM Zone 12N (EPSG:26912) — guessed from coordinates',
      proj4Def: 'EPSG:26912',
      source: 'heuristic',
      epsgHint: 'EPSG:26912',
    };
  }

  // Default fallback to UTM 12N (Utah's standard GIS CRS)
  return {
    label: 'NAD83 / UTM Zone 12N (EPSG:26912) — fallback guess',
    proj4Def: 'EPSG:26912',
    source: 'heuristic',
    epsgHint: 'EPSG:26912',
  };
}

export function createTransformer(fromDef: string, toDef: OutputCrsCode | 'EPSG:4326') {
  if (fromDef === toDef) {
    return (coord: Position): [number, number] => [coord[0]!, coord[1]!];
  }
  const converter = proj4(fromDef, toDef);
  return (coord: Position): [number, number] => {
    const [x, y] = converter.forward([coord[0]!, coord[1]!]);
    return [x, y];
  };
}
