---
name: halo-pdf
description: 制作、阅读、合并、拆分与检查 PDF，含中文排版、页面渲染、文字提取、表单和 Office 转 PDF。
---

# PDF 文档

使用 `office_document`。只查页数用 `inspect`。看第 N 页直接用 `render_pdf`，设 `startPage: N, maxPages: 1`，结果含总页数，用 `read` 看图。提取文字加 `verbose: true`（每页最多 12,000 字符）。空文本可能是扫描件，批量识别另需 OCR。加密文件先取得授权的可读副本。

## 创建与转换

- 已有 DOCX、XLSX、PPTX 需保留分页时直接用 `convert_pdf`。需要可编辑源文件时保留原生格式。若另行排版须说明差异。
- 图文报告优先 `render_html_pdf`。用自包含 HTML 和本地或内嵌资源，示例 `@page { size: A4; margin: 20mm; }`。长表用 `thead`，标题设 `break-after: avoid`，单页放得下的块可设 `break-inside: avoid`。
- 票据或固定坐标表单可用 `office.PDFKit`，单位 pt，A4 约 595 × 842 pt。确认 `office.font` 可用并嵌入覆盖中文的字体。处理文档和输出流错误，`doc.end()` 后等待写入流 `finish`。

## 修改

用 `await office.PDFLib.PDFDocument.load(bytes)` 读入，`await target.copyPages(source, indices)` 复制页面，按所需顺序 `addPage`。库页索引从 0 开始，用户页码从 1 开始。先确认签名与交互字段的保留要求，白色遮盖层可能留下可提取原文，不用于安全脱敏。

按[工作流](../office-workflow.md)另存并验收，核对页数、顺序、尺寸、方向和渲染图中的图片、文字及裁切。
