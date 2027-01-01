# LocalGallery

Desktop app (Windows, macOS; Linux from source) that imports photos by day, names folders and files after the
name you give each day, and browses the result. Modelled on Windows Photo Gallery's import. Electron, no server.

## Commands
- `npm test`: engine tests in plain Node (no Electron). `npm start`: build the window and run the app.
- `npm run bench -- [pairs] [KB per file] [library size]`: engine speed on made-up photos.
  - `BENCH_DIR` sets where the made-up photos are written (default: the system temp folder), so point it at the disk you want to measure. `BENCH_WORKERS` fixes the number of copies at once and turns off auto-tuning.
- Whole app, driven like a person would: `npx vite build && LOCALGALLERY_DATA_DIR=$(mktemp -d) npx electron . --smoke-ui out.json --shots shots [--extra folder-of-real-files]`. On a headless Linux box start an Xvnc display first and add `--no-sandbox`.
- Release: set the version in `package.json`, commit, tag `v<version>`, push the tag. CI builds, installs and drives every package before anything is published.

## Layout
- `src/engine/`: everything that touches disks. Runs in its own process, imports nothing from Electron.
  - `meta/`: dates, sizes and embedded previews from file headers (JPEG, HEIC, CR3, TIFF-shaped raws, MP4/MOV). No external tools.
  - `session.js` an import being prepared (scan, pair, find known photos, group, plan every name); `importer.js` runs it; `copy-worker.js` puts one file in place.
  - `library.js` folders, queries, tags, renames; `thumbs.js` thumbnails in one SQLite file; `naming.js` names, shared with the window's live preview.
- `src/main/`: window, menus, the `lg://` protocol, card detection, `smoke.js`. `thumb-helper.js` asks Windows for thumbnails from a second process, because those calls block.
- `src/renderer/`: React. `layout.js` places the whole library; `Grid.jsx` draws only what is visible.

## Rules
- Never replace a file. Never leave a half-written file under a real name. Never remove an original before its copy was read back and matched. `test/import.test.js` and `test/copy.test.js` hold this; extend them with any change to copying.
- Import state lives in the database first, so a killed import can always resume. Keep it that way.
- Times are the camera's wall clock stored as if UTC ("floating"). Read them with `getUTC*` and format with `timeZone: 'UTC'`. Movies store UTC and are converted once, in `meta/bmff.js`.
- The quick fingerprint may decide that a photo was imported before. It must never decide that an original can be deleted.
- No network. The only request is Help > Check for updates; the window itself is blocked from the network.
- The window asks for photos by id, never by path.
- Nothing may take time per photo on the main or window process. Test with 200,000.
- No real people's photos as test data: `src/main/samples.js` draws them.
