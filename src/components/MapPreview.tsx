import type { FeatureCollection } from 'geojson';
import L from 'leaflet';
import { Layers } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface MapPreviewProps {
  geojson: FeatureCollection;
  outsideUtah: boolean;
}

type BasemapKey = 'imagery' | 'topo';

const BASEMAPS: Record<BasemapKey, { label: string; url: string; attribution: string }> = {
  imagery: {
    label: 'Satellite',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri',
  },
  topo: {
    label: 'Topo',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri',
  },
};

export function MapPreview({ geojson, outsideUtah }: MapPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const geoLayerRef = useRef<L.GeoJSON | null>(null);
  const [basemap, setBasemap] = useState<BasemapKey>('imagery');

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [39.32, -111.59], // Utah center
      zoom: 7,
      scrollWheelZoom: true,
    });

    const tile = L.tileLayer(BASEMAPS.imagery.url, {
      attribution: BASEMAPS.imagery.attribution,
      maxZoom: 19,
    }).addTo(map);

    mapRef.current = map;
    tileLayerRef.current = tile;

    return () => {
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      geoLayerRef.current = null;
    };
  }, []);

  // Switch basemap
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }

    const cfg = BASEMAPS[basemap];
    tileLayerRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: 19,
    }).addTo(map);

    if (geoLayerRef.current) {
      geoLayerRef.current.bringToFront();
    }
  }, [basemap]);

  // Update GeoJSON layer & zoom to bounds
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (geoLayerRef.current) {
      map.removeLayer(geoLayerRef.current);
      geoLayerRef.current = null;
    }

    const layer = L.geoJSON(geojson, {
      style: {
        color: '#1c2e40',
        weight: 2.5,
        fillColor: '#0E809A',
        fillOpacity: 0.36,
      },
      pointToLayer: (_feature, latlng) =>
        L.circleMarker(latlng, {
          radius: 7,
          color: '#1c2e40',
          weight: 2,
          fillColor: '#EFA731',
          fillOpacity: 0.95,
        }),
    }).addTo(map);

    geoLayerRef.current = layer;

    const bounds = layer.getBounds();
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [32, 32], maxZoom: 15 });
    }
  }, [geojson]);

  return (
    <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-900 shadow-sm">
      <div ref={containerRef} className="h-[360px] w-full" />

      <div className="absolute right-3 top-3 z-[400] flex items-center gap-1 rounded-lg bg-white/95 p-1 shadow-md backdrop-blur">
        <Layers className="ml-1.5 h-3.5 w-3.5 text-slate-500" />
        {(Object.keys(BASEMAPS) as BasemapKey[]).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setBasemap(key)}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              basemap === key ? 'bg-wri-primary text-white' : 'text-wri-body hover:bg-wri-primary-light'
            }`}
          >
            {BASEMAPS[key].label}
          </button>
        ))}
      </div>

      {outsideUtah && (
        <div className="absolute bottom-3 left-3 z-[400] rounded-lg bg-amber-50/95 px-3 py-1.5 text-xs font-medium text-amber-900 shadow border border-amber-300">
          Location falls outside Utah — double-check Source CRS if unexpected.
        </div>
      )}
    </div>
  );
}
