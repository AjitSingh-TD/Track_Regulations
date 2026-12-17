# Track Regulations app

A phone-friendly reader for the UCI cycling regulations: chapters, events, search, fines, changes and saved articles. Works offline once opened.

## To publish a new regulations PDF

1. Open the `pdfs` folder.
2. Choose **Add file → Upload files** and add the new PDF.
3. Choose **Commit changes**.

After about 2 minutes the app updates for everyone. The **Actions** tab shows progress: a green tick means the update went live. A red cross means the PDF could not be read, and the old version stays live.

## Folders

- `pdfs/`: the official PDFs you upload. Keep the old ones here.
- `site/`: the app itself. `site/data/` is written automatically; don't edit it by hand.
- `tools/`: the program that reads the PDFs.
- `.github/workflows/build.yml`: tells GitHub to run that program and publish the site.
