# LocalGallery

Import photos by day, name each day, and get tidy folders and file names. Then browse everything.
For Windows and Mac. It runs entirely on your computer: no account, no cloud, no upload.

![Each day is a folder you name](docs/import.png)

If you miss the import in Windows Photo Gallery, this is that, built for very large numbers of photos.

## Download

| | |
|---|---|
| **Windows** installer | [LocalGallery-Setup-x64.exe](https://github.com/npezarro/localgallery/releases/latest/download/LocalGallery-Setup-x64.exe) |
| **Windows** portable (unzip and run) | [LocalGallery-windows-x64.zip](https://github.com/npezarro/localgallery/releases/latest/download/LocalGallery-windows-x64.zip) |
| **Mac**, Apple silicon | [LocalGallery-macos-arm64.dmg](https://github.com/npezarro/localgallery/releases/latest/download/LocalGallery-macos-arm64.dmg) |
| **Mac**, Intel | [LocalGallery-macos-x64.dmg](https://github.com/npezarro/localgallery/releases/latest/download/LocalGallery-macos-x64.dmg) |

The downloads aren't signed with a paid certificate, so the first start needs one extra step:

- **Windows** shows "Windows protected your PC". Choose *More info*, then *Run anyway*.
- **Mac** says the app can't be opened. Go to *System Settings > Privacy & Security*, scroll down and choose *Open Anyway*. If it says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/LocalGallery.app` in Terminal.

## Importing

1. Plug in a card, choose a folder, or drop one on the window.
2. Photos appear in groups, one per day. Type a name on each: `Kyoto`.
3. Press Import. You get `2026-10-26 Kyoto/2026-10-26 Kyoto 001.JPG`, `002`, `003` and so on, in the order they were taken.

The folder you import into becomes part of the library, together with any photos already in it.

You can also group by a gap in time, by the folder the photos came from (which then supplies the name), or put
everything together. Join two days, split one, leave photos out, add tags, or choose other patterns for folders and files.

- **RAW + JPEG, Live Photos and sidecars stay together** and get the same number.
- **Photos you already have are left out**, even if you renamed, moved or deleted them since.
- **Late nights stay in one day** if you let the day start at 4 am. **A camera clock that was wrong** can be corrected during import.
- **Nothing is ever overwritten.** Each copy is read back and compared with the original. Originals stay where they are unless you choose to move them, and then each is removed only after its copy matched.
- **Interruptions are fine.** Pull the card, run out of space, close the app or lose power: choose Resume and it carries on.

## Browsing

![The library](docs/library.png)

Days, months or folders; a timeline to jump years; search by name, folder, tag, caption, camera or date (`2026-10`).
Star ratings, flags, tags, captions, slideshow, full-screen viewer with zoom, and renaming of existing photos after
their folder, with undo. Ratings, tags and captions written into your photos by other programs are read in.

Photos: JPEG, HEIC, PNG, WebP, AVIF, GIF, TIFF, BMP. RAW: CR3, CR2, NEF, ARW, DNG, RAF, ORF, RW2, PEF, SRW and others, shown through
the preview the camera stores inside. Video: MP4, MOV, WebM and more; anything the app can't play opens in your own player.

## How it holds up with a lot of photos

Measured on a small 2-core ARM server without a graphics card; most computers are faster.

| | |
|---|---|
| Read dates and pair up 20,000 files | 4 s |
| Open a library of 200,000 photos | about 2 s from starting the app |
| Jump anywhere in it | photos on screen in about 0.2 s |
| Scroll through it | 45 to 60 frames a second |
| Search it | under 1 s |

Copying is as fast as your card and disk allow; the app tries a few speeds at the start and keeps the one that suits them.

## What it doesn't do

- Edit photos, recognise faces, or publish anywhere.
- Import from a phone over a cable, unless the phone shows up as a drive. Copy its photos to a folder first, or use its card.
- Write into your photos. Ratings, tags and captions you add are kept in LocalGallery's own library.
- Develop RAW files. A RAW without a stored preview is shown only if your system can open it.

## Your data

The library (ratings, tags, thumbnails) is in `%APPDATA%\LocalGallery` on Windows and
`~/Library/Application Support/LocalGallery` on a Mac. The portable version keeps it in its own `data` folder.
Uninstalling leaves it and your photos alone. The app makes no network requests except when you choose *Check for updates*.

## Build it yourself

Needs Node.js 22.13 or newer.

```
git clone https://github.com/npezarro/localgallery && cd localgallery
npm install && node node_modules/electron/install.js
npm start          # run it
npm test           # engine tests
npm run dist       # installer for the system you are on
```

MIT licensed. Bundled components are listed in [THIRD_PARTY.md](THIRD_PARTY.md).
