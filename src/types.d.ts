declare module 'shpjs' {
  import type { FeatureCollection } from 'geojson';
  export default function shp(
    source: string | ArrayBuffer | Uint8Array,
  ): Promise<FeatureCollection | FeatureCollection[]>;
}
