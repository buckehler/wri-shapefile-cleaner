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
  SAFE_STEM_MAX_OUTPUT_LENGTH,
  sanitizeShapefileStem,
  WINDOWS_MAX_PATH,
} from './lib/wriRules';

const WRI_LOGO_URL =
  'https://watershed.utah.gov/wp-content/uploads/Navy-Watershed-Restoration-Initiative-Stacked-Transparent-e1783621663859.png';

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
  const [sourceCrsOverride, setSourceCrsOverride] = useState<string>('');
  const [mergeIntoSingleMultipart, setMergeIntoSingleMultipart] = useState(true);
  const [dissolveOverlappingPolygons, setDissolveOverlappingPolygons] = useState(true);
  const [simplifyToleranceMeters, setSimplifyToleranceMeters] = useState(0);

  const runClean = useCallback(async (input: ParsedShapefileInput, opts: CleanOptions) => {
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
  }, []);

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
          targetCrs: 'EPSG:3857',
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
    [dissolveOverlappingPolygons, mergeIntoSingleMultipart, runClean],
  );

  // Re-run cleaner whenever user tweaks options
  useEffect(() => {
    if (!parsedInput || !outputStem) return;
    const timer = window.setTimeout(() => {
      void runClean(parsedInput, {
        outputStem,
        targetCrs: 'EPSG:3857',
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
    <div className="flex min-h-screen flex-col bg-[#f8fafc] text-wri-body">
      {/* Top Utah DNR / WRI Utility Bar (matches watershed.utah.gov Utah Design System) */}
      <div className="bg-wri-primary-dark text-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-1.5 text-xs sm:px-6">
          <span className="font-semibold tracking-wide text-white/90">
            Utah Department of Natural Resources
          </span>
          <div className="flex items-center gap-4 text-white/85">
            <a
              href="https://watershed.utah.gov/documents/"
              target="_blank"
              rel="noreferrer"
              className="transition hover:text-wri-accent hover:underline"
            >
              WRI Documents
            </a>
            <a
              href="https://wri.utah.gov/wri/project/search.html"
              target="_blank"
              rel="noreferrer"
              className="transition hover:text-wri-accent hover:underline"
            >
              Project Portal
            </a>
          </div>
        </div>
      </div>

      {/* Main White Header with Navy Stacked WRI Logo */}
      <header className="border-b border-wri-border bg-white shadow-xs">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-4">
            <a href="https://watershed.utah.gov/" target="_blank" rel="noreferrer" className="shrink-0">
              <img
                src={WRI_LOGO_URL}
                alt="Utah Watershed Restoration Initiative"
                className="h-14 w-auto object-contain sm:h-16"
              />
            </a>
            <div className="hidden h-10 w-px bg-wri-border sm:block" />
            <div>
              <h1 className="text-xl font-bold tracking-tight text-wri-primary-dark sm:text-2xl">
                WRI Shapefile Cleaner
              </h1>
              <p className="text-xs text-wri-muted sm:text-sm">
                GIS File Preparation Tool for the WRI Database &amp; Project Portal
              </p>
            </div>
          </div>

          <nav className="flex items-center gap-5 text-sm font-semibold text-wri-primary-dark">
            <a
              href="https://watershed.utah.gov/"
              target="_blank"
              rel="noreferrer"
              className="border-b-2 border-transparent pb-0.5 transition hover:border-wri-primary hover:text-wri-primary"
            >
              Home
            </a>
            <a
              href="https://watershed.utah.gov/documents/"
              target="_blank"
              rel="noreferrer"
              className="border-b-2 border-transparent pb-0.5 transition hover:border-wri-primary hover:text-wri-primary"
            >
              Documents
            </a>
            <a
              href="https://wri.utah.gov/wri/map/map.html"
              target="_blank"
              rel="noreferrer"
              className="border-b-2 border-transparent pb-0.5 transition hover:border-wri-primary hover:text-wri-primary"
            >
              WRI Map
            </a>
          </nav>
        </div>
        {/* Watershed Teal & Golden Amber Accent Strip */}
        <div className="flex h-1.5 w-full">
          <div className="h-full flex-1 bg-wri-primary" />
          <div className="h-full w-32 bg-wri-accent sm:w-56" />
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-7 sm:px-6">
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
          className={`relative rounded-xl border-2 border-dashed p-6 text-center transition sm:p-8 ${
            isDragging
              ? 'border-wri-primary bg-wri-primary-light'
              : 'border-wri-border bg-white hover:border-wri-primary hover:bg-wri-secondary-light/60'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".zip,.shp,.dbf,.shx,.prj,.cpg,.kml,.kmz,.gpx"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void handleFiles(e.target.files);
              }
            }}
          />

          <div className="mx-auto flex max-w-xl flex-col items-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-wri-primary-light text-wri-primary">
              {isProcessing ? (
                <RefreshCw className="h-6 w-6 animate-spin" />
              ) : (
                <Upload className="h-6 w-6" />
              )}
            </div>
            <h2 className="text-lg font-bold text-wri-primary-dark">
              {parsedInput ? `Loaded: ${parsedInput.originalFileName}` : 'Drop a Shapefile, KML, KMZ, or GPX file here'}
            </h2>
            <p className="mt-1 text-sm text-wri-muted">
              Accepts zipped shapefiles (<code>.zip</code>), loose shapefile components (
              <code>.shp, .dbf, .prj, .shx</code>), <code>.kml</code>, <code>.kmz</code>, and <code>.gpx</code>.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-lg bg-wri-primary px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-wri-secondary"
              >
                <FileArchive className="h-4 w-4" />
                {parsedInput ? 'Choose Another File' : 'Select GIS File'}
              </button>
              {parsedInput && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-wri-border bg-white px-4 py-2.5 text-sm font-semibold text-wri-primary-dark transition hover:bg-wri-surface"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Error Alert */}
        {error && (
          <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900">
            <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-wri-process" />
            <div>
              <p className="font-bold">Unable to process file</p>
              <p className="mt-0.5 text-red-800">{error}</p>
            </div>
          </div>
        )}

        {/* Multiple shapefiles inside ZIP selector */}
        {availableGroups.length > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-wri-accent bg-wri-accent-light p-4 text-sm">
            <div className="flex items-center gap-2 text-wri-ink">
              <AlertTriangle className="h-4 w-4 shrink-0 text-wri-accent-dark" />
              <span>
                Multiple shapefiles found inside this ZIP ({availableGroups.length}). Select which one to clean:
              </span>
            </div>
            <select
              value={selectedGroupId ?? ''}
              onChange={(e) => {
                if (rawFiles.length) void handleFiles(rawFiles, e.target.value);
              }}
              className="rounded-md border border-wri-border bg-white px-3 py-1.5 text-sm font-medium text-wri-ink"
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
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-wri-primary/30 bg-wri-secondary-light p-5 shadow-xs">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-7 w-7 shrink-0 text-wri-primary" />
                <div>
                  <h2 className="text-base font-bold text-wri-primary-dark sm:text-lg">
                    Ready for WRI Upload: <code>{result.outputZipFileName}</code>
                  </h2>
                  <p className="mt-0.5 text-sm text-wri-body">
                    {blockerCount > 0
                      ? `Found and resolved ${blockerCount} upload blocker(s)${warningCount > 0 ? ` and ${warningCount} warning(s)` : ''}.`
                      : warningCount > 0
                        ? `Resolved ${warningCount} warning(s) and verified WRI compatibility.`
                        : 'File passed all checks and has been packaged as a clean EPSG:3857 WRI shapefile.'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleDownloadZip}
                  disabled={!result.verification.wriV1Passed || !result.verification.wriV2Passed}
                  className="inline-flex items-center gap-2 rounded-lg bg-wri-primary px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-wri-secondary-dark disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Download className="h-4 w-4" />
                  Download Clean WRI .zip
                </button>
              </div>
            </section>

            {/* Main 2-column grid */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              {/* Left 2 cols: Diagnostics + Map + Verification */}
              <div className="space-y-6 lg:col-span-2">
                {/* Diagnostics Report */}
                <section className="rounded-xl border border-wri-border bg-white p-5 shadow-xs">
                  <div className="mb-4 flex items-center justify-between border-b border-wri-surface pb-3">
                    <h3 className="flex items-center gap-2 text-base font-bold text-wri-primary-dark">
                      <FileCheck2 className="h-5 w-5 text-wri-primary" />
                      Diagnostic Report
                    </h3>
                    <div className="flex gap-2 text-xs font-semibold">
                      {blockerCount > 0 && (
                        <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-wri-process">
                          {blockerCount} Blocker{blockerCount > 1 ? 's' : ''}
                        </span>
                      )}
                      {warningCount > 0 && (
                        <span className="rounded-full bg-wri-accent-light px-2.5 py-0.5 text-wri-accent-dark ring-1 ring-wri-accent/50">
                          {warningCount} Warning{warningCount > 1 ? 's' : ''}
                        </span>
                      )}
                      {blockerCount === 0 && warningCount === 0 && (
                        <span className="rounded-full bg-wri-primary-light px-2.5 py-0.5 text-wri-primary">
                          No Issues Found
                        </span>
                      )}
                    </div>
                  </div>

                  {result.diagnostics.length === 0 ? (
                    <div className="flex items-center gap-2.5 rounded-lg bg-wri-secondary-light p-3.5 text-sm text-wri-primary-dark">
                      <CheckCircle2 className="h-5 w-5 shrink-0 text-wri-primary" />
                      No structural or geometry errors were detected. Repackaged cleanly for WRI.
                    </div>
                  ) : (
                    <ul className="space-y-3">
                      {result.diagnostics.map((d) => (
                        <li
                          key={d.id}
                          className={`rounded-lg border p-3.5 text-sm ${
                            d.severity === 'blocker'
                              ? 'border-red-200 bg-red-50/70'
                              : d.severity === 'warning'
                                ? 'border-wri-accent/60 bg-wri-accent-light'
                                : 'border-wri-primary/25 bg-wri-primary-light/60'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex items-start gap-2">
                              {d.severity === 'blocker' ? (
                                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-wri-process" />
                              ) : d.severity === 'warning' ? (
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-wri-accent-dark" />
                              ) : (
                                <Info className="mt-0.5 h-4 w-4 shrink-0 text-wri-primary" />
                              )}
                              <span className="font-semibold text-wri-ink">{d.title}</span>
                            </div>
                            <div className="flex items-center gap-1.5 text-xs">
                              <span className="rounded bg-white px-2 py-0.5 font-medium text-wri-muted ring-1 ring-wri-border">
                                {d.wriTarget}
                              </span>
                              {d.fixedByTool && (
                                <span className="rounded bg-wri-primary px-2 py-0.5 font-semibold text-white">
                                  Fixed
                                </span>
                              )}
                            </div>
                          </div>
                          <p className="mt-1.5 pl-6 text-xs leading-relaxed text-wri-body">{d.detail}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {/* Map Preview */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-base font-bold text-wri-primary-dark">
                      <MapPin className="h-5 w-5 text-wri-primary" />
                      Cleaned Geometry Preview
                    </h3>
                    <span className="text-xs text-wri-muted">
                      Source CRS: <strong className="text-wri-ink">{result.detectedSourceCrs.label}</strong>
                    </span>
                  </div>
                  <MapPreview geojson={result.cleanedWgs84} outsideUtah={result.afterStats.outsideUtah} />
                </section>

                {/* Dual WRI Verification */}
                <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-wri-border bg-white p-4 shadow-xs">
                    <div className="mb-3 flex items-center justify-between">
                      <h4 className="text-sm font-bold text-wri-primary-dark">WRI v1 Portal Check</h4>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          result.verification.wriV1Passed
                            ? 'bg-wri-primary-light text-wri-primary'
                            : 'bg-red-100 text-wri-process'
                        }`}
                      >
                        {result.verification.wriV1Passed ? 'PASSED' : 'FAILED'}
                      </span>
                    </div>
                    <p className="mb-3 text-xs text-wri-muted">
                      Validates ArcGIS Server <code>zipToGraphics.py</code> &amp; <code>CheckGeometry</code> rules.
                    </p>
                    <ul className="space-y-2 text-xs">
                      {result.verification.wriV1Checks.map((c) => (
                        <li key={c.label} className="flex items-start gap-2">
                          {c.passed ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-wri-primary" />
                          ) : (
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-wri-process" />
                          )}
                          <div>
                            <div className="font-semibold text-wri-ink">{c.label}</div>
                            <div className="text-wri-muted">{c.detail}</div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="rounded-xl border border-wri-border bg-white p-4 shadow-xs">
                    <div className="mb-3 flex items-center justify-between">
                      <h4 className="text-sm font-bold text-wri-primary-dark">WRI v2 Portal Check</h4>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          result.verification.wriV2Passed
                            ? 'bg-wri-primary-light text-wri-primary'
                            : 'bg-red-100 text-wri-process'
                        }`}
                      >
                        {result.verification.wriV2Passed ? 'PASSED' : 'FAILED'}
                      </span>
                    </div>
                    <p className="mb-3 text-xs text-wri-muted">
                      Round-trip verification against the WRI v2 shapefile parser.
                    </p>
                    <ul className="space-y-2 text-xs">
                      {result.verification.wriV2Checks.map((c) => (
                        <li key={c.label} className="flex items-start gap-2">
                          {c.passed ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-wri-primary" />
                          ) : (
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-wri-process" />
                          )}
                          <div>
                            <div className="font-semibold text-wri-ink">{c.label}</div>
                            <div className="text-wri-muted">{c.detail}</div>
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
                <section className="rounded-xl border border-wri-border bg-white p-5 shadow-xs">
                  <h3 className="mb-3 border-b border-wri-surface pb-2 text-xs font-bold uppercase tracking-wider text-wri-primary-dark">
                    Before vs. After
                  </h3>
                  <dl className="space-y-2.5 text-sm">
                    <div className="flex items-center justify-between border-b border-wri-surface pb-2">
                      <dt className="text-wri-muted">Geometry Type</dt>
                      <dd className="font-semibold capitalize text-wri-ink">{result.geometryKind} (2D)</dd>
                    </div>
                    {result.afterStats.areaAcres !== null && (
                      <div className="flex items-center justify-between border-b border-wri-surface pb-2">
                        <dt className="text-wri-muted">Area</dt>
                        <dd className="font-bold text-wri-primary">
                          {result.afterStats.areaAcres.toLocaleString('en-US', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}{' '}
                          ac
                        </dd>
                      </div>
                    )}
                    {result.afterStats.lengthMiles !== null && (
                      <div className="flex items-center justify-between border-b border-wri-surface pb-2">
                        <dt className="text-wri-muted">Length</dt>
                        <dd className="font-bold text-wri-primary">
                          {result.afterStats.lengthMiles.toLocaleString('en-US', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}{' '}
                          mi
                        </dd>
                      </div>
                    )}
                    <div className="flex items-center justify-between border-b border-wri-surface pb-2">
                      <dt className="text-wri-muted">Filename Stem</dt>
                      <dd className="font-semibold">
                        <span
                          className={
                            result.beforeStats.filenameLength > 40 ? 'text-wri-process line-through' : 'text-wri-muted'
                          }
                        >
                          {result.beforeStats.filenameLength}
                        </span>{' '}
                        &rarr; <span className="text-wri-primary">{result.afterStats.filenameLength} chars</span>
                      </dd>
                    </div>
                    <div className="flex items-center justify-between border-b border-wri-surface pb-2">
                      <dt className="text-wri-muted">Est. Server Path</dt>
                      <dd className="font-semibold">
                        <span
                          className={
                            result.beforeStats.estimatedV1PathLength >= WINDOWS_MAX_PATH
                              ? 'text-wri-process line-through'
                              : 'text-wri-muted'
                          }
                        >
                          {result.beforeStats.estimatedV1PathLength}
                        </span>{' '}
                        &rarr;{' '}
                        <span className="text-wri-primary">{result.afterStats.estimatedV1PathLength} / 260</span>
                      </dd>
                    </div>
                    <div className="flex items-center justify-between border-b border-wri-surface pb-2">
                      <dt className="text-wri-muted">Features / Parts</dt>
                      <dd className="font-semibold text-wri-ink">
                        {result.afterStats.featureCount} feature / {result.afterStats.partCount} part
                        {result.afterStats.partCount !== 1 ? 's' : ''}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-wri-muted">Vertices</dt>
                      <dd className="font-semibold text-wri-ink">
                        {result.beforeStats.vertexCount.toLocaleString()} &rarr;{' '}
                        {result.afterStats.vertexCount.toLocaleString()}
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-4 rounded-lg bg-wri-primary-light p-3">
                    <div className="mb-1 text-xs font-bold text-wri-primary-dark">Clean ZIP Contents</div>
                    <ul className="space-y-0.5 font-mono text-xs text-wri-body">
                      {result.zipFileList.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                  </div>
                </section>

                {/* Cleaning Options */}
                <section className="rounded-xl border border-wri-border bg-white p-5 shadow-xs">
                  <h3 className="mb-4 flex items-center gap-2 border-b border-wri-surface pb-2 text-xs font-bold uppercase tracking-wider text-wri-primary-dark">
                    <Settings2 className="h-4 w-4 text-wri-primary" />
                    Cleaning Options
                  </h3>

                  <div className="space-y-4 text-sm">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-wri-ink">
                        Output Shapefile Name (max {SAFE_STEM_MAX_OUTPUT_LENGTH} chars)
                      </label>
                      <input
                        type="text"
                        value={outputStem}
                        maxLength={SAFE_STEM_MAX_OUTPUT_LENGTH}
                        onChange={(e) => setOutputStem(e.target.value)}
                        className="w-full rounded-md border border-wri-border px-3 py-1.5 font-mono text-xs text-wri-ink focus:border-wri-primary focus:outline-none focus:ring-2 focus:ring-wri-primary/20"
                      />
                      <div className="mt-1 flex justify-between text-[11px] text-wri-muted">
                        <span>Sanitized: {sanitizedPreviewStem}.zip</span>
                        <span className={liveEstPath >= WINDOWS_MAX_PATH ? 'font-semibold text-wri-process' : ''}>
                          Path: {liveEstPath}/260
                        </span>
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 text-xs font-semibold text-wri-ink">Output Coordinate System</div>
                      <div className="rounded-md border border-wri-primary/25 bg-wri-primary-light px-2.5 py-1.5 text-xs font-semibold text-wri-primary-dark">
                        EPSG:3857 — Web Mercator Auxiliary Sphere (WRI Native)
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-wri-ink">
                        Source CRS Override (if .prj is missing/wrong)
                      </label>
                      <select
                        value={sourceCrsOverride}
                        onChange={(e) => setSourceCrsOverride(e.target.value)}
                        className="w-full rounded-md border border-wri-border bg-white px-2.5 py-1.5 text-xs text-wri-ink focus:border-wri-primary focus:outline-none"
                      >
                        <option value="">Auto-detect from file</option>
                        {FALLBACK_CRS_CHOICES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="flex items-start gap-2.5 text-xs text-wri-body">
                      <input
                        type="checkbox"
                        checked={mergeIntoSingleMultipart}
                        onChange={(e) => setMergeIntoSingleMultipart(e.target.checked)}
                        className="mt-0.5 rounded border-wri-border accent-wri-primary"
                      />
                      <span>
                        <strong className="text-wri-ink">Merge into 1 multipart feature</strong>
                        <br />
                        Required for WRI v1 (otherwise features 2..N are dropped).
                      </span>
                    </label>

                    {result.geometryKind === 'polygon' && (
                      <label className="flex items-start gap-2.5 text-xs text-wri-body">
                        <input
                          type="checkbox"
                          checked={dissolveOverlappingPolygons}
                          onChange={(e) => setDissolveOverlappingPolygons(e.target.checked)}
                          className="mt-0.5 rounded border-wri-border accent-wri-primary"
                        />
                        <span>
                          <strong className="text-wri-ink">Dissolve overlapping polygon parts</strong>
                          <br />
                          Unions self-overlapping or touching polygons cleanly.
                        </span>
                      </label>
                    )}

                    {result.geometryKind !== 'point' && (
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-wri-ink">
                          Vertex Simplification (for &gt;5,000 vertices)
                        </label>
                        <select
                          value={simplifyToleranceMeters}
                          onChange={(e) => setSimplifyToleranceMeters(Number(e.target.value))}
                          className="w-full rounded-md border border-wri-border bg-white px-2.5 py-1.5 text-xs text-wri-ink focus:border-wri-primary focus:outline-none"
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
                <section className="rounded-xl border border-wri-border bg-white p-5 shadow-xs">
                  <h3 className="mb-3 border-b border-wri-surface pb-2 text-xs font-bold uppercase tracking-wider text-wri-primary-dark">
                    Compatible WRI Feature Types
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {result.compatibleCategories.map((cat) => (
                      <span
                        key={cat.name}
                        className="rounded-md border border-wri-primary/25 bg-wri-secondary-light px-2.5 py-1 text-xs font-semibold text-wri-primary-dark"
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

        {/* Empty-state feature cards */}
        {!result && !error && (
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-wri-border border-t-4 border-t-wri-primary bg-white p-5 shadow-xs">
              <h3 className="text-sm font-bold text-wri-primary-dark">Fixes Filename &amp; ZIP Crashes</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-wri-body">
                Shortens long shapefile names that exceed Windows&apos; 260-char <code>MAX_PATH</code> on WRI&apos;s
                ArcGIS Server, removes extra dots, flattens nested folders, strips <code>__MACOSX</code> &amp;{' '}
                <code>.shp.xml</code>, and generates Esri <code>.sbn</code>/<code>.sbx</code> spatial indexes.
              </p>
            </div>
            <div className="rounded-xl border border-wri-border border-t-4 border-t-wri-accent bg-white p-5 shadow-xs">
              <h3 className="text-sm font-bold text-wri-primary-dark">Converts KML, KMZ &amp; GPX</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-wri-body">
                Upload field GPS tracks (<code>.gpx</code>), Google Earth files (<code>.kml</code> / <code>.kmz</code>),
                or existing shapefiles and automatically convert them into clean 2D <code>EPSG:3857</code> WRI
                shapefiles.
              </p>
            </div>
            <div className="rounded-xl border border-wri-border border-t-4 border-t-wri-primary-dark bg-white p-5 shadow-xs">
              <h3 className="text-sm font-bold text-wri-primary-dark">Verified for WRI v1 &amp; v2</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-wri-body">
                Repairs self-intersections, enforces Esri CW/CCW ring winding, merges multipart features, and verifies
                every output <code>.zip</code> against both WRI v1 and WRI v2 upload rules before download.
              </p>
            </div>
          </section>
        )}
      </main>

      {/* Utah WRI Deep Navy Footer */}
      <footer className="mt-10 border-t-4 border-wri-accent bg-wri-primary-dark py-6 text-xs text-white/80">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 sm:px-6">
          <span className="font-semibold text-white">
            Utah&apos;s Watershed Restoration Initiative (WRI) — Utah Department of Natural Resources
          </span>
          <div className="flex flex-wrap gap-5">
            <a
              href="https://watershed.utah.gov/documents/"
              target="_blank"
              rel="noreferrer"
              className="transition hover:text-wri-accent hover:underline"
            >
              Documents
            </a>
            <a
              href="https://wri.utah.gov/wri"
              target="_blank"
              rel="noreferrer"
              className="transition hover:text-wri-accent hover:underline"
            >
              WRI Database Portal
            </a>
            <a
              href="https://wildlife.utah.gov/"
              target="_blank"
              rel="noreferrer"
              className="transition hover:text-wri-accent hover:underline"
            >
              Utah DWR
            </a>
            <a
              href="https://www.utah.gov"
              target="_blank"
              rel="noreferrer"
              className="transition hover:text-wri-accent hover:underline"
            >
              Utah.gov
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
