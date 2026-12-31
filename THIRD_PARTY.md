# Third-party components

LocalGallery's own code is MIT licensed (see `LICENSE`). The downloads bundle these components, each under its own license:

| Component | Used for | License |
|---|---|---|
| Electron (Chromium, Node.js, FFmpeg libraries) | the app's window and runtime | MIT; Chromium and FFmpeg parts under BSD, LGPL-2.1 and others, listed in `LICENSES.chromium.html` |
| sharp | thumbnails | Apache-2.0 |
| libvips and its libraries (libjpeg-turbo, libspng, libwebp, libheif/AVIF, librsvg and others) | thumbnails | LGPL-3.0 and others, listed in `node_modules/@img/*/README.md` |
| libheif-js (libheif, libde265 compiled to WebAssembly) | HEIC photos | LGPL-3.0 |
| React | the window's interface | MIT |
| SQLite (part of Node.js) | the library database | public domain |

The LGPL components are included unmodified as separate files inside the app folder and can be replaced by the user.
HEVC, the codec inside HEIC photos, is covered by patents in some countries.
