interface Window {
  HALO_SOLID_THEMES: Record<string, 'light' | 'dark'>;
  HALO_THEME_PALETTES: Record<string, 'light' | 'dark'>;

  // Loaded as browser scripts in the isolated Office document viewer.
  docx: typeof import('docx-preview');
  // The bundled viewer only uses this part of pptx-preview. Its published
  // declarations reference internal slide types missing from the package.
  pptxPreview: {
    init(host: HTMLElement, options: {width: number; height: number; mode: 'list'}): {
      preview(bytes: ArrayBuffer): Promise<unknown>;
      slideCount: number;
      destroy(): void;
    };
  };
  ExcelJS: typeof import('exceljs');
  JSZip: typeof import('jszip');
}
