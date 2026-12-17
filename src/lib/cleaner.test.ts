import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { cleanShapefileForWri } from './cleaner';
import { inspectZipBuffer, parseShpBuffers } from './shpReader';
import { buildCleanShapefileZip } from './shpWriter';
import { estimateWriV1ExtractedPathLength, sanitizeShapefileStem, WINDOWS_MAX_PATH } from './wriRules';
import { parseGpxString, parseKmlString, parseKmzBuffer } from './xmlGeoParser';

describe('WRI filename & MAX_PATH rules', () => {
  it('flags the 88-char Book Cliffs filename as exceeding Windows MAX_PATH in WRI v1', () => {
    const stem = 'Book_Cliffs_Divide_cheatgrass_control_CLEAN_Three_Pines_Block_Veg_Spike_27_CLEAN_OVERLAP';
    expect(stem.length).toBe(88);
    expect(estimateWriV1ExtractedPathLength(stem, '.shp')).toBeGreaterThan(WINDOWS_MAX_PATH);
    expect(estimateWriV1ExtractedPathLength(stem, '.shp.xml')).toBeGreaterThan(WINDOWS_MAX_PATH);

    const safe = sanitizeShapefileStem(stem);
    expect(safe.length).toBeLessThanOrEqual(32);
    expect(safe).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
    expect(estimateWriV1ExtractedPathLength(safe, '.shp')).toBeLessThan(WINDOWS_MAX_PATH);
  });

  it('removes extra dots, spaces, and special characters from shapefile stems', () => {
    expect(sanitizeShapefileStem('my.project v2 (final)!.zip')).toBe('my_project_v2_final');
    expect(sanitizeShapefileStem('123-area.shp')).toBe('wri_123_area');
  });
});

describe('End-to-end WRI shapefile cleaning & dual verification', () => {
  it('repairs long filename, nested folder, __MACOSX, extra dots, and extra sidecars', async () => {
    // Build a valid polygon in Utah (Book Cliffs area)
    const { zipUint8: seedZip } = await buildCleanShapefileZip({
      features: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [-109.45, 39.39],
                  [-109.43, 39.39],
                  [-109.43, 39.41],
                  [-109.45, 39.41],
                  [-109.45, 39.39],
                ],
              ],
            },
          },
        ],
      },
      geometryKind: 'polygon',
      stem: 'seed',
      targetCrs: 'EPSG:4326',
      dbfFields: [{ name: 'ID', type: 'N', length: 10, decimals: 0 }],
      dbfRows: [{ ID: 1 }],
    });

    // Repackage with realistic WRI-breaking issues
    const seedLoaded = await JSZip.loadAsync(seedZip);
    const badStem = 'Book_Cliffs.Divide_cheatgrass_control_CLEAN_Three_Pines_Block_Veg_Spike_27_CLEAN_OVERLAP';
    const brokenZip = new JSZip();
    for (const ext of ['shp', 'shx', 'dbf', 'prj']) {
      const data = await seedLoaded.file(`seed.${ext}`)!.async('uint8array');
      brokenZip.file(`nested_folder/${badStem}.${ext}`, data);
    }
    brokenZip.file(`nested_folder/${badStem}.shp.xml`, '<metadata/>');
    brokenZip.file('__MACOSX/._junk', 'junk');

    const brokenBuf = await brokenZip.generateAsync({ type: 'arraybuffer' });
    const inspection = await inspectZipBuffer(brokenBuf, `${badStem}.zip`);
    expect(inspection.hasNestedFolders).toBe(true);
    expect(inspection.hasMacOsJunk).toBe(true);
    expect(inspection.shapefileGroups.length).toBe(1);

    const group = inspection.shapefileGroups[0]!;
    const { features, metrics } = parseShpBuffers(group.files);

    const result = await cleanShapefileForWri(
      {
        sourceKind: 'zip',
        originalFileName: `${badStem}.zip`,
        stem: group.stem,
        zipInspection: inspection,
        group,
        rawMetrics: metrics,
        rawFeatures: features,
      },
      {
        outputStem: sanitizeShapefileStem(group.stem),
        targetCrs: 'EPSG:3857',
        mergeIntoSingleMultipart: true,
        dissolveOverlappingPolygons: true,
        simplifyToleranceMeters: 0,
      },
    );

    const ids = result.diagnostics.map((d) => d.id);
    expect(ids).toContain('long-filename');
    expect(ids).toContain('extra-dots');
    expect(ids).toContain('nested-folders');
    expect(ids).toContain('macos-junk');
    expect(ids).toContain('extra-sidecars');
    expect(ids).toContain('missing-spatial-index');

    expect(result.verification.wriV1Passed).toBe(true);
    expect(result.verification.wriV2Passed).toBe(true);
    expect(result.afterStats.outsideUtah).toBe(false);
    expect(result.afterStats.areaAcres).toBeGreaterThan(500);
    expect(result.zipFileList).toEqual([
      `${result.outputStem}.shp`,
      `${result.outputStem}.shx`,
      `${result.outputStem}.dbf`,
      `${result.outputStem}.prj`,
      `${result.outputStem}.cpg`,
      `${result.outputStem}.sbn`,
      `${result.outputStem}.sbx`,
    ]);

    // Verify SBN/SBX binary headers match ArcGIS Pro specification (9994, -400, 132B/116B for 1 feature)
    const outZip = await JSZip.loadAsync(result.zipUint8);
    const sbn = await outZip.file(`${result.outputStem}.sbn`)!.async('uint8array');
    const sbx = await outZip.file(`${result.outputStem}.sbx`)!.async('uint8array');
    expect(sbn.byteLength).toBe(132);
    expect(sbx.byteLength).toBe(116);
    const sbnView = new DataView(sbn.buffer, sbn.byteOffset, sbn.byteLength);
    expect(sbnView.getInt32(0, false)).toBe(9994);
    expect(sbnView.getInt32(4, false)).toBe(-400);
    expect(sbnView.getInt32(24, false)).toBe(66);
    expect(sbnView.getInt32(28, false)).toBe(1);
  });

  it('merges multiple polygon features into a single multipart feature and repairs self-intersections', async () => {
    // Bowtie self-intersecting polygon + second polygon in Utah
    const { zipUint8: seedZip } = await buildCleanShapefileZip({
      features: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [-111.5, 40.0],
                  [-111.4, 40.1],
                  [-111.5, 40.1],
                  [-111.4, 40.0],
                  [-111.5, 40.0],
                ],
              ],
            },
          },
          {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [-111.3, 40.0],
                  [-111.2, 40.0],
                  [-111.2, 40.1],
                  [-111.3, 40.1],
                  [-111.3, 40.0],
                ],
              ],
            },
          },
        ],
      },
      geometryKind: 'polygon',
      stem: 'multi',
      targetCrs: 'EPSG:4326',
      dbfFields: [{ name: 'ID', type: 'N', length: 10, decimals: 0 }],
      dbfRows: [{ ID: 1 }, { ID: 2 }],
    });

    const inspection = await inspectZipBuffer(
      seedZip.buffer.slice(seedZip.byteOffset, seedZip.byteOffset + seedZip.byteLength) as ArrayBuffer,
      'multi.zip',
    );
    const group = inspection.shapefileGroups[0]!;
    const { features, metrics } = parseShpBuffers(group.files);

    const result = await cleanShapefileForWri(
      {
        sourceKind: 'zip',
        originalFileName: 'multi.zip',
        stem: group.stem,
        zipInspection: inspection,
        group,
        rawMetrics: metrics,
        rawFeatures: features,
      },
      {
        outputStem: 'multi_clean',
        targetCrs: 'EPSG:3857',
        mergeIntoSingleMultipart: true,
        dissolveOverlappingPolygons: true,
        simplifyToleranceMeters: 0,
      },
    );

    expect(result.diagnostics.map((d) => d.id)).toContain('multiple-features');
    expect(result.diagnostics.map((d) => d.id)).toContain('self-intersections');
    expect(result.afterStats.featureCount).toBe(1);
    expect(result.verification.wriV1Passed).toBe(true);
    expect(result.verification.wriV2Passed).toBe(true);
  });

  it('converts KML, KMZ, and GPX inputs into verified EPSG:3857 WRI shapefiles', async () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
      <kml xmlns="http://www.opengis.net/kml/2.2">
        <Document>
          <Placemark>
            <name>Book Cliffs Unit</name>
            <Polygon>
              <outerBoundaryIs><LinearRing><coordinates>
                -109.45,39.39,1800 -109.43,39.39,1800 -109.43,39.41,1800 -109.45,39.41,1800 -109.45,39.39,1800
              </coordinates></LinearRing></outerBoundaryIs>
            </Polygon>
          </Placemark>
        </Document>
      </kml>`;

    // KML
    const parsedKml = parseKmlString(kml);
    expect(parsedKml.hasAltitude).toBe(true);
    expect(parsedKml.features.features.length).toBe(1);

    // KMZ
    const kmzZip = new JSZip();
    kmzZip.file('doc.kml', kml);
    const kmzBuf = await kmzZip.generateAsync({ type: 'arraybuffer' });
    const parsedKmz = await parseKmzBuffer(kmzBuf);
    expect(parsedKmz.features.features.length).toBe(1);

    const kmzResult = await cleanShapefileForWri(
      {
        sourceKind: 'kmz',
        originalFileName: 'Book_Cliffs_Unit.kmz',
        stem: 'Book_Cliffs_Unit',
        zipInspection: null,
        group: null,
        rawMetrics: {
          shapeTypeCode: 0,
          shapeTypeName: 'KMZ (3D)',
          hasZ: true,
          hasM: false,
          recordCount: 1,
          nullRecordCount: 0,
          bbox: [0, 0, 0, 0],
          unclosedRingCount: 0,
          consecutiveDuplicateVertexCount: 0,
          totalVertices: 5,
          partCount: 1,
          dbfFieldNames: [],
          prjText: null,
          cpgText: 'UTF-8',
        },
        rawFeatures: parsedKmz.features,
      },
      {
        outputStem: 'Book_Cliffs_Unit',
        targetCrs: 'EPSG:3857',
        mergeIntoSingleMultipart: true,
        dissolveOverlappingPolygons: true,
        simplifyToleranceMeters: 0,
      },
    );
    expect(kmzResult.targetCrs).toBe('EPSG:3857');
    expect(kmzResult.verification.wriV1Passed).toBe(true);
    expect(kmzResult.verification.wriV2Passed).toBe(true);

    // GPX fence track
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
      <gpx version="1.1">
        <trk>
          <name>Fence Line</name>
          <trkseg>
            <trkpt lat="39.400" lon="-109.450"><ele>1810</ele></trkpt>
            <trkpt lat="39.405" lon="-109.440"><ele>1825</ele></trkpt>
            <trkpt lat="39.410" lon="-109.435"><ele>1830</ele></trkpt>
          </trkseg>
        </trk>
      </gpx>`;
    const parsedGpx = parseGpxString(gpx);
    expect(parsedGpx.hasElevation).toBe(true);
    expect(parsedGpx.features.features[0]?.geometry.type).toBe('LineString');

    const gpxResult = await cleanShapefileForWri(
      {
        sourceKind: 'gpx',
        originalFileName: 'fence_line.gpx',
        stem: 'fence_line',
        zipInspection: null,
        group: null,
        rawMetrics: {
          shapeTypeCode: 0,
          shapeTypeName: 'GPX (with elevation)',
          hasZ: true,
          hasM: false,
          recordCount: 1,
          nullRecordCount: 0,
          bbox: [0, 0, 0, 0],
          unclosedRingCount: 0,
          consecutiveDuplicateVertexCount: 0,
          totalVertices: 3,
          partCount: 1,
          dbfFieldNames: [],
          prjText: null,
          cpgText: 'UTF-8',
        },
        rawFeatures: parsedGpx.features,
      },
      {
        outputStem: 'fence_line',
        targetCrs: 'EPSG:3857',
        mergeIntoSingleMultipart: true,
        dissolveOverlappingPolygons: true,
        simplifyToleranceMeters: 0,
      },
    );
    expect(gpxResult.geometryKind).toBe('polyline');
    expect(gpxResult.afterStats.lengthMiles).toBeGreaterThan(0.5);
    expect(gpxResult.verification.wriV1Passed).toBe(true);
    expect(gpxResult.verification.wriV2Passed).toBe(true);
  });
});
