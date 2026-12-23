// Load PDF.js and its matching local worker only when a PDF is selected.
// Extract text only. Never render the original or follow links in it.
export async function documentText(file: File) {
  if (file.size > 10 * 1024 * 1024)
    throw new Error("Choose a PDF up to 10 MiB or paste its text.");
  try {
    const { getDocument, GlobalWorkerOptions } = await import(
      "pdfjs-dist/legacy/build/pdf.mjs"
    );
    if (typeof window !== "undefined")
      GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
    const task = getDocument({
      data: await file.arrayBuffer(),
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
    });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > 50) throw new Error("PDF exceeds the 50-page limit.");
      const pages: string[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const { items } = await page.getTextContent();
        pages.push(
          items.map((item) => ("str" in item ? item.str : "")).join(" "),
        );
        page.cleanup();
      }
      const text = pages.join(" ").trim();
      if (text) return text;
    } finally {
      await task.destroy();
    }
  } catch {
    // PDF.js errors can contain information from the document.
  }
  throw new Error(
    "Could not read this PDF. Paste its text or choose an unlocked document with selectable text (up to 50 pages).",
  );
}
