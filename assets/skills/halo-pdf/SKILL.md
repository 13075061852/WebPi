---
name: halo-pdf
description: 创建、阅读、合并、拆分和检查 PDF，支持中文图文排版、逐页渲染、文字提取、表单与页面叠加。已有 DOCX、XLSX 或 PPTX 需原样转 PDF 时优先用原生转换。
---

# PDF 文档

按[共享工作流](../office-workflow.md)调用 `office_document`。新建或美化时参考[文档视觉设计标准](../document-design.md)。用户同时需要可编辑源文件时，按相应原生格式制作并保留源文件。

## 创建或转换

- 图文报告和手册优先用 `render_html_pdf`。编写自包含 HTML，使用本地或内嵌资源。纸张与边距可用 `@page { size: A4; margin: 20mm; }`。长表用 `thead` 重复表头，标题用 `break-after: avoid`，能放进一页的内容块可用 `break-inside: avoid`。
- 票据和固定坐标的表单可用 `office.PDFKit`，参考 `status` 示例目录中的 `pdf.cjs`。坐标单位为 pt，A4 约 595 × 842 pt。中文需嵌入含相应字形的字体，检查 `office.font` 是否可用。处理文档和输出流的错误，`doc.end()` 后等待写入流 `finish` 再返回文件。
- 要保留已有 Office 文件的分页时用 `convert_pdf`。如只能独立排版生成 PDF，明确说明差异。

## 阅读与修改

`inspect` 提供总页数。调用 `render_pdf` 提取文字时加 `verbose: true`。空文本可能来自扫描件，先用 `read` 查看图像，批量文字识别另需 OCR。若文件受密码保护，先取得授权的可读副本。

用 `await office.PDFLib.PDFDocument.load(bytes)` 读取文件。合并或抽页时用 `await target.copyPages(source, indices)`，按所需顺序 `addPage`。库的页索引从 0 开始，用户页码与 `render_pdf` 的 `startPage` 从 1 开始。保存前核对页数和旋转方向。

可按需删除页面、旋转、叠加内容或填写表单。修改签名文件或交互表单前检查签名与字段保留要求。白色遮盖层仍可能留下可提取的原文，不用于安全脱敏。

另存后比对页序、尺寸与方向。查看成品渲染图，检查中文缺字、图片、分页和裁切。

[PDFKit 参考](https://pdfkit.org/docs/getting_started.html) · [pdf-lib 参考](https://pdf-lib.js.org/)
