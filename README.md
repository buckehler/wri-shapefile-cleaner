# WRI Shapefile Cleaner

A 100% browser-side, GitHub Pages-hosted web tool that diagnoses, repairs, reprojects, and packages shapefiles for Utah's **Watershed Restoration Initiative (WRI)** Database and Project Portal ([`agrc/wri`](https://github.com/agrc/wri) & legacy [`agrc/wri-web`](https://github.com/agrc/wri-web)).

## What It Fixes

- **Long filenames / Windows `MAX_PATH` crashes (WRI v1)**: Legacy `zipToGraphics.py` extracts to `<scratchFolder>\<stem>\<stem>.shp` (repeating the shapefile name twice). Long filenames (e.g. 70–90+ chars) exceed Windows' 260-character `MAX_PATH` limit and crash upload extraction. The tool automatically shortens names to ≤32 safe ASCII characters (`[A-Za-z0-9_]`).
- **Extra dots & special characters**: Removes extra periods (which break `name.split('.')[1]` in `zipToGraphics.py`), spaces, and symbols.
- **Nested folders & junk files**: Flattens `.zip` archives to root level and strips `__MACOSX/`, `.DS_Store`, `.shp.xml`, `.sbn`, `.sbx`, and `.lock` files.
- **Missing `.prj` / Coordinate Systems**: Detects `.prj` WKT (or guesses CRS from Utah coordinate ranges when `.prj` is missing) and always reprojects cleanly to **EPSG:3857 (Web Mercator Auxiliary Sphere)** with standard Esri `.prj`, `.sbn`/`.sbx` spatial index, and `UTF-8` `.cpg`.
- **Geometry Errors**: Strips 3D Z/M dimensions to clean 2D, removes null/empty records and duplicate vertices, closes rings, fixes self-intersections, enforces Esri CW/CCW ring winding order, dissolves overlapping polygon parts, and merges multiple records into a single multipart feature.
- **Vertex Density**: Warns when vertex count exceeds `agrc/wri`'s 5,000-vertex external query threshold and offers optional Douglas-Peucker simplification.
- **Dual Verification**: Every cleaned `.zip` is verified against both WRI v1 (`zipToGraphics.py`) rules and WRI v2 (`agrc/wri`'s `shpjs` v6 parser) before download.

## Local Development

```bash
npm install
npm run dev
```

Run tests and production build:

```bash
npm test
npm run build
```

## Hosting on GitHub Pages

This repository includes [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) configured for automatic GitHub Pages deployment:

1. Push this repository to GitHub (default branch `main`).
2. In GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Push to `main` (or trigger the workflow manually) — GitHub Actions runs tests, builds `./dist`, and publishes the tool to `https://<your-org>.github.io/<repo-name>/`.
