import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  FileCheck2,
  Info,
  MapPin,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MapPreview } from './components/MapPreview';
import { cleanShapefileForWri, type CleanOptions, type CleanResult } from './lib/cleaner';
import { FALLBACK_CRS_CHOICES } from './lib/crs';
import { loadInputFiles, type ParsedShapefileInput, type ShapefileGroup } from './lib/shpReader';
import {
  estimateWriV1ExtractedPathLength,
  OUTPUT_CRS_OPTIONS,
  SAFE_STEM_MAX_OUTPUT_LENGTH,
  sanitizeShapefileStem,
  WINDOWS_MAX_PATH,
  type OutputCrsCode,
} from './lib/wriRules';

const SIMPLIFY_PRESETS = [
  { value: 0, label: 'Off (preserve exact vertices)' },
  { value: 1, label: 'Light (1 m tolerance)' },
  { value: 2, label: 'Moderate (2 m tolerance)' },
  { value: 5, label: 'Strong (5 m tolerance)' },
  { value: 10, label: 'Aggressive (10 m tolerance)' },
];

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [rawFiles, setRawFiles] = useState<File[]>([]);
  const [availableGroups, setAvailableGroups] = useState<ShapefileGroup[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | undefined>(undefined);
  const [parsedInput, setParsedInput] = useState<ParsedShapefileInput | null>(null);
  const [result, setResult] = useState<CleanResult | null>(null);

  // Cleaning options
  const [outputStem, setOutputStem] = useState('');
  const [targetCrs, setTargetCrs] = useState<OutputCrsCode>('EPSG:3857');
  const [sourceCrsOverride, setSourceCrsOverride] = useState<string>('');
  const [mergeIntoSingleMultipart, setMergeIntoSingleMultipart] = useState(true);
  const [dissolveOverlappingPolygons, setDissolveOverlappingPolygons] = useState(true);
  const [simplifyToleranceMeters, setSimplifyToleranceMeters] = useState(0);

  const runClean = useCallback(
    async (input: ParsedShapefileInput, opts: CleanOptions) => {
      setIsProcessing(true);
      setError(null);
      try {
        const cleaned = await cleanShapefileForWri(input, opts);
        setResult(cleaned);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to clean shapefile.');
        setResult(null);
      } finally {
        setIsProcessing(false);
      }
    },
    [],
  );

  const handleFiles = useCallback(
    async (fileList: FileList | File[], groupId?: string) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      setIsProcessing(true);
      setError(null);
      setRawFiles(files);

      try {
        const { parsed, availableGroups: groups } = await loadInputFiles(files, groupId);
        setAvailableGroups(groups);
        setSelectedGroupId(parsed.group?.id);
        setParsedInput(parsed);

        const defaultStem = sanitizeShapefileStem(parsed.stem);
        setOutputStem(defaultStem);
        setSourceCrsOverride('');
        setSimplifyToleranceMeters(0);

        await runClean(parsed, {
          outputStem: defaultStem,
          targetCrs,
          mergeIntoSingleMultipart,
          dissolveOverlappingPolygons,
          simplifyToleranceMeters: 0,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not read uploaded file(s).');
        setParsedInput(null);
        setResult(null);
        setIsProcessing(false);
      }
    },
    [dissolveOverlappingPolygons, mergeIntoSingleMultipart, runClean, targetCrs],
  );

  // Re-run cleaner whenever user tweaks options
  useEffect(() => {
    if (!parsedInput || !outputStem) return;
    const timer = window.setTimeout(() => {
      void runClean(parsedInput, {
        outputStem,
        targetCrs,
        sourceCrsOverride: sourceCrsOverride || undefined,
        mergeIntoSingleMultipart,
        dissolveOverlappingPolygons,
        simplifyToleranceMeters,
      });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    parsedInput,
    outputStem,
    targetCrs,
    sourceCrsOverride,
    mergeIntoSingleMultipart,
    dissolveOverlappingPolygons,
    simplifyToleranceMeters,
    runClean,
  ]);

  const handleDownloadZip = () => {
    if (!result) return;
    const url = URL.createObjectURL(result.zipBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = result.outputZipFileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadGeoJson = () => {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result.cleanedWgs84, null, 2)], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${result.outputStem}.geojson`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleReset = () => {
    setRawFiles([]);
    setAvailableGroups([]);
    setSelectedGroupId(undefined);
    setParsedInput(null);
    setResult(null);
    setError(null);
    setOutputStem('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const blockerCount = result?.diagnostics.filter((d) => d.severity === 'blocker').length ?? 0;
  const warningCount = result?.diagnostics.filter((d) => d.severity === 'warning').length ?? 0;
  const sanitizedPreviewStem = sanitizeShapefileStem(outputStem || 'wri_feature');
  const liveEstPath = estimateWriV1ExtractedPathLength(sanitizedPreviewStem, '.shp');

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Header */}
      <header className="border-b border-emerald-900/20 bg-gradient-to-r from-slate-900 via-emerald-950 to-slate-900 text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/20 ring-1 ring-emerald-400/40">
              <ShieldCheck className="h-6 w-6 text-emerald-300" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight sm:text-xl">WRI Shapefile Cleaner</h1>
              <p className="text-xs text-emerald-200/90 sm:text-sm">
                Utah Watershed Restoration Initiative — Database &amp; Project Portal Prep Tool
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-300">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 font-medium text-emerald-200">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              100% Browser-Side (No Server Upload)
            </span>
            <a
              href="https://github.com/agrc/wri"
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-white/15 px-3 py-1.5 font-medium text-white transition hover:bg-white/10"
            >
              agrc/wri
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
        {/* Upload Dropzone */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer.files?.length) {
              void handleFiles(e.dataTransfer.files);
            }
          }}
          className={`relative rounded-2xl border-2 border-dashed p-6 text-center transition sm:p-8 ${
            isDragging
              ? 'border-emerald-500 bg-emerald-50/70'
              : 'border-slate-300 bg-white hover:border-emerald-400 hover:bg-slate-50/50'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".zip,.shp,.dbf,.shx,.prj,.cpg,.geojson,.json"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void handleFiles(e.target.files);
              }
            }}
          />

          <div className="mx-auto flex max-w-xl flex-col items-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
              {isProcessing ? (
                <RefreshCw className="h-6 w-6 animate-spin" />
              ) : (
                <Upload className="h-6 w-6" />
              )}
            </div>
            <h2 className="text-base font-semibold text-slate-900 sm:text-lg">
              {parsedInput ? `Loaded: ${parsedInput.originalFileName}` : 'Drop a zipped shapefile (.zip) here'}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Accepts zipped shapefiles (<code>.zip</code>), loose shapefile components (
              <code>.shp, .dbf, .prj, .shx</code>), or <code>.geojson</code>. Everything runs locally in your browser.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-800"
              >
                <FileArchive className="h-4 w-4" />
                {parsedInput ? 'Choose Another File' : 'Select Shapefile (.zip)'}
              </button>
              {parsedInput && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Error Alert */}
        {error && (
          <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <div>
              <p className="font-semibold">Unable to process file</p>
              <p className="mt-0.5 text-red-700">{error}</p>
            </div>
          </div>
        )}

        {/* Multiple shapefiles inside ZIP selector */}
        {availableGroups.length > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
            <div className="flex items-center gap-2 text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
              <span>
                Multiple shapefiles found inside this ZIP ({availableGroups.length}). Select which one to clean:
              </span>
            </div>
            <select
              value={selectedGroupId ?? ''}
              onChange={(e) => {
                if (rawFiles.length) void handleFiles(rawFiles, e.target.value);
              }}
              className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800"
            >
              {availableGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.folder ? `${g.folder}/` : ''}
                  {g.stem}.shp
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Results Dashboard */}
        {result && (
          <div className="space-y-6">
            {/* Download Banner */}
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-teal-50 p-5 shadow-sm">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-7 w-7 shrink-0 text-emerald-600" />
                <div>
                  <h2 className="text-base font-bold text-emerald-950 sm:text-lg">
                    Ready for WRI Upload: <code>{result.outputZipFileName}</code>
                  </h2>
                  <p className="mt-0.5 text-sm text-emerald-800">
                    {blockerCount > 0
                      ? `Found and resolved ${blockerCount} upload blocker(s)${warningCount > 0 ? ` and ${warningCount} warning(s)` : ''}.`
                      : warningCount > 0
                        ? `Resolved ${warningCount} warning(s) and verified WRI compatibility.`
                        : 'Shapefile passed all checks and has been repackaged cleanly for WRI.'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleDownloadZip}
                  disabled={!result.verification.wriV1Passed || !result.verification.wriV2Passed}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Download className="h-4 w-4" />
                  Download Clean WRI .zip
                </button>
                <button
                  type="button"
                  onClick={handleDownloadGeoJson}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 py-2.5 text-sm font-medium text-emerald-900 transition hover:bg-emerald-50"
                >
                  GeoJSON
                </button>
              </div>
            </section>

            {/* Main 2-column grid */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              {/* Left 2 cols: Diagnostics + Map + Verification */}
              <div className="space-y-6 lg:col-span-2">
                {/* Diagnostics Report */}
                <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="mb-4 flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-base font-bold text-slate-900">
                      <FileCheck2 className="h-5 w-5 text-emerald-600" />
                      Diagnostic Report
                    </h3>
                    <div className="flex gap-2 text-xs font-medium">
                      {blockerCount > 0 && (
                        <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-red-800">
                          {blockerCount} Blocker{blockerCount > 1 ? 's' : ''}
                        </span>
                      )}
                      {warningCount > 0 && (
                        <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-amber-800">
                          {warningCount} Warning{warningCount > 1 ? 's' : ''}
                        </span>
                      )}
                      {blockerCount === 0 && warningCount === 0 && (
                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-emerald-800">
                          No Issues Found
                        </span>
                      )}
                    </div>
                  </div>

                  {result.diagnostics.length === 0 ? (
                    <div className="flex items-center gap-2.5 rounded-xl bg-emerald-50 p-3.5 text-sm text-emerald-800">
                      <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
                      No structural or geometry errors were detected in the original shapefile. Repackaged cleanly for
                      WRI.
                    </div>
                  ) : (
                    <ul className="space-y-3">
                      {result.diagnostics.map((d) => (
                        <li
                          key={d.id}
                          className={`rounded-xl border p-3.5 text-sm ${
                            d.severity === 'blocker'
                              ? 'border-red-200 bg-red-50/60'
                              : d.severity === 'warning'
                                ? 'border-amber-200 bg-amber-50/60'
                                : 'border-slate-200 bg-slate-50'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex items-start gap-2">
                              {d.severity === 'blocker' ? (
                                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                              ) : d.severity === 'warning' ? (
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                              ) : (
                                <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                              )}
                              <span className="font-semibold text-slate-900">{d.title}</span>
                            </div>
                            <div className="flex items-center gap-1.5 text-xs">
                              <span className="rounded bg-white/80 px-2 py-0.5 font-medium text-slate-600 ring-1 ring-slate-200">
                                {d.wriTarget}
                              </span>
                              {d.fixedByTool && (
                                <span className="rounded bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                                  Fixed
                                </span>
                              )}
                            </div>
                          </div>
                          <p className="mt-1.5 pl-6 text-xs leading-relaxed text-slate-700">{d.detail}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {/* Map Preview */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-base font-bold text-slate-900">
                      <MapPin className="h-5 w-5 text-emerald-600" />
                      Cleaned Geometry Preview
                    </h3>
                    <span className="text-xs text-slate-500">
                      Source CRS: <strong className="text-slate-700">{result.detectedSourceCrs.label}</strong>
                    </span>
                  </div>
                  <MapPreview geojson={result.cleanedWgs84} outsideUtah={result.afterStats.outsideUtah} />
                </section>

                {/* Dual WRI Verification */}
                <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="mb-3 flex items-center justify-between">
                      <h4 className="text-sm font-bold text-slate-900">WRI v1 Portal Check</h4>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          result.verification.wriV1Passed
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {result.verification.wriV1Passed ? 'PASSED' : 'FAILED'}
                      </span>
                    </div>
                    <p className="mb-3 text-xs text-slate-500">
                      Simulates <code>agrc/wri-web</code> <code>zipToGraphics.py</code> ArcGIS Server rules.
                    </p>
                    <ul className="space-y-2 text-xs">
                      {result.verification.wriV1Checks.map((c) => (
                        <li key={c.label} className="flex items-start gap-2">
                          {c.passed ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          ) : (
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
                          )}
                          <div>
                            <div className="font-medium text-slate-800">{c.label}</div>
                            <div className="text-slate-500">{c.detail}</div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="mb-3 flex items-center justify-between">
                      <h4 className="text-sm font-bold text-slate-900">WRI v2 Portal Check</h4>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          result.verification.wriV2Passed
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {result.verification.wriV2Passed ? 'PASSED' : 'FAILED'}
                      </span>
                    </div>
                    <p className="mb-3 text-xs text-slate-500">
                      Live round-trip test with <code>agrc/wri</code>&apos;s exact <code>shpjs</code> v6 parser.
                    </p>
                    <ul className="space-y-2 text-xs">
                      {result.verification.wriV2Checks.map((c) => (
                        <li key={c.label} className="flex items-start gap-2">
                          {c.passed ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          ) : (
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
                          )}
                          <div>
                            <div className="font-medium text-slate-800">{c.label}</div>
                            <div className="text-slate-500">{c.detail}</div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              </div>

              {/* Right col: Stats + Cleaning Options + Compatible WRI Feature Types */}
              <div className="space-y-6">
                {/* Summary Metrics */}
                <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-slate-500">
                    Before vs. After
                  </h3>
                  <dl className="space-y-2.5 text-sm">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <dt className="text-slate-600">Geometry Type</dt>
                      <dd className="font-semibold capitalize text-slate-900">{result.geometryKind} (2D)</dd>
                    </div>
                    {result.afterStats.areaAcres !== null && (
                      <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                        <dt className="text-slate-600">Area</dt>
                        <dd className="font-semibold text-emerald-700">
                          {result.afterStats.areaAcres.toLocaleString('en-US', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}{' '}
                          ac
                        </dd>
                      </div>
                    )}
                    {result.afterStats.lengthMiles !== null && (
                      <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                        <dt className="text-slate-600">Length</dt>
                        <dd className="font-semibold text-emerald-700">
                          {result.afterStats.lengthMiles.toLocaleString('en-US', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}{' '}
                          mi
                        </dd>
                      </div>
                    )}
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <dt className="text-slate-600">Filename Stem</dt>
                      <dd className="font-semibold">
                        <span
                          className={
                            result.beforeStats.filenameLength > 40 ? 'text-red-600 line-through' : 'text-slate-400'
                          }
                        >
                          {result.beforeStats.filenameLength}
                        </span>{' '}
                        &rarr; <span className="text-emerald-700">{result.afterStats.filenameLength} chars</span>
                      </dd>
                    </div>
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <dt className="text-slate-600">Est. Server Path</dt>
                      <dd className="font-semibold">
                        <span
                          className={
                            result.beforeStats.estimatedV1PathLength >= WINDOWS_MAX_PATH
                              ? 'text-red-600 line-through'
                              : 'text-slate-400'
                          }
                        >
                          {result.beforeStats.estimatedV1PathLength}
                        </span>{' '}
                        &rarr;{' '}
                        <span className="text-emerald-700">{result.afterStats.estimatedV1PathLength} / 260</span>
                      </dd>
                    </div>
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <dt className="text-slate-600">Features / Parts</dt>
                      <dd className="font-semibold text-slate-900">
                        {result.afterStats.featureCount} feature / {result.afterStats.partCount} part
                        {result.afterStats.partCount !== 1 ? 's' : ''}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-slate-600">Vertices</dt>
                      <dd className="font-semibold text-slate-900">
                        {result.beforeStats.vertexCount.toLocaleString()} &rarr;{' '}
                        {result.afterStats.vertexCount.toLocaleString()}
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-4 rounded-xl bg-slate-50 p-3">
                    <div className="mb-1 text-xs font-semibold text-slate-600">Clean ZIP Contents</div>
                    <ul className="space-y-0.5 font-mono text-xs text-slate-700">
                      {result.zipFileList.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                  </div>
                </section>

                {/* Cleaning Options */}
                <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="mb-4 flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-slate-500">
                    <Settings2 className="h-4 w-4" />
                    Cleaning Options
                  </h3>

                  <div className="space-y-4 text-sm">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Output Shapefile Name (max {SAFE_STEM_MAX_OUTPUT_LENGTH} chars)
                      </label>
                      <input
                        type="text"
                        value={outputStem}
                        maxLength={SAFE_STEM_MAX_OUTPUT_LENGTH}
                        onChange={(e) => setOutputStem(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
                      />
                      <div className="mt-1 flex justify-between text-[11px] text-slate-500">
                        <span>Sanitized: {sanitizedPreviewStem}.zip</span>
                        <span className={liveEstPath >= WINDOWS_MAX_PATH ? 'text-red-600 font-semibold' : ''}>
                          Path: {liveEstPath}/260
                        </span>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Output Coordinate System
                      </label>
                      <select
                        value={targetCrs}
                        onChange={(e) => setTargetCrs(e.target.value as OutputCrsCode)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-500 focus:outline-none"
                      >
                        {OUTPUT_CRS_OPTIONS.map((opt) => (
                          <option key={opt.code} value={opt.code}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Source CRS Override (if .prj is missing/wrong)
                      </label>
                      <select
                        value={sourceCrsOverride}
                        onChange={(e) => setSourceCrsOverride(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-500 focus:outline-none"
                      >
                        <option value="">Auto-detect from .prj / coordinates</option>
                        {FALLBACK_CRS_CHOICES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="flex items-start gap-2.5 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={mergeIntoSingleMultipart}
                        onChange={(e) => setMergeIntoSingleMultipart(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span>
                        <strong className="text-slate-900">Merge into 1 multipart feature</strong>
                        <br />
                        Required for WRI v1 (otherwise features 2..N are dropped).
                      </span>
                    </label>

                    {result.geometryKind === 'polygon' && (
                      <label className="flex items-start gap-2.5 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={dissolveOverlappingPolygons}
                          onChange={(e) => setDissolveOverlappingPolygons(e.target.checked)}
                          className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        <span>
                          <strong className="text-slate-900">Dissolve overlapping polygon parts</strong>
                          <br />
                          Unions self-overlapping or touching polygons cleanly.
                        </span>
                      </label>
                    )}

                    {result.geometryKind !== 'point' && (
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Vertex Simplification (for &gt;5,000 vertices)
                        </label>
                        <select
                          value={simplifyToleranceMeters}
                          onChange={(e) => setSimplifyToleranceMeters(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-emerald-500 focus:outline-none"
                        >
                          {SIMPLIFY_PRESETS.map((p) => (
                            <option key={p.value} value={p.value}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </section>

                {/* Compatible WRI Feature Categories */}
                <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-slate-500">
                    Compatible WRI Feature Types
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {result.compatibleCategories.map((cat) => (
                      <span
                        key={cat.name}
                        className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-900"
                      >
                        {cat.name}
                      </span>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          </div>
        )}

        {/* Empty-state explainer */}
        {!result && !error && (
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="text-sm font-bold text-slate-900">Fixes Filename &amp; ZIP Crashes</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                Shortens long shapefile names that exceed Windows&apos; 260-char <code>MAX_PATH</code> on WRI&apos;s
                ArcGIS Server, removes extra dots, flattens nested folders, and strips <code>__MACOSX</code> &amp;{' '}
                <code>.shp.xml</code> sidecars.
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="text-sm font-bold text-slate-900">Repairs Geometry &amp; Projection</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                Strips 3D Z/M dimensions, closes rings, fixes self-intersections, enforces Esri CW/CCW ring winding,
                merges multiple features into one multipart feature, and reprojects cleanly to <code>EPSG:3857</code>.
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="text-sm font-bold text-slate-900">Verified for WRI v1 &amp; v2</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                Every cleaned <code>.zip</code> is automatically verified against both legacy{' '}
                <code>zipToGraphics.py</code> rules and <code>agrc/wri</code>&apos;s live <code>shpjs</code> v6 parser
                before download.
              </p>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
