// Start the optional selection module while the worker rasterizes page one.
export const loadPDFTextModule = () => import('../../../node_modules/pdfjs-dist/legacy/build/pdf.mjs');

// Use the installed PDF.js text layout, including RTL, vertical and rotated text.
// The image remains the visual surface; transparent spans provide native selection.
export async function mountPDFTextLayer(page, data) {
  if (!data?.textContent?.items.length) return;
  // Share the PDF.js build shipped for the Office worker. The standard build is excluded.
  const { TextLayer } = await loadPDFTextModule();
  if (!page.isConnected) return;
  const layer = document.createElement('div');
  layer.className = 'pdf-text-layer';
  const { viewport } = data;
  const { pageWidth, pageHeight } = viewport.rawDims;
  const resize = () => {
    const scale = page.clientWidth / viewport.width * viewport.scale;
    layer.style.setProperty('--total-scale-factor', String(scale));
    layer.style.width = `${pageWidth * scale}px`;
    layer.style.height = `${pageHeight * scale}px`;
  };
  page.appendChild(layer);
  resize();
  const text = new TextLayer({ container: layer, textContentSource: data.textContent, viewport });
  await text.render();
  if (!page.isConnected) return;
  const observer = new ResizeObserver(() => {
    if (!page.isConnected) { observer.disconnect(); return; }
    resize();
  });
  observer.observe(page);
}
