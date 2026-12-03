---
name: halo-pdf
description: 创建、读取、合并、拆分和检查 PDF 文件，支持内置 Chromium HTML/CSS 高质量排版、PDFKit、pdf-lib、中文字体、页面渲染与文字提取，无需安装 PDF 编辑器。
---

# PDF 文档

新建或美化时应用 [文档视觉设计标准](../document-design.md)。

先读 [共享工作流](../office-workflow.md)。根据任务选择最合适的内置引擎：
- **复杂图文版面（推荐）**：画册、产品手册、简历、多栏报告、带图表/SVG/表格的精美 PDF，优先编写自包含 HTML/CSS（可用 `@page { size: A4; margin: 18mm; }`、`break-inside: avoid` 和系统/内嵌中文字体），放入临时目录后调用 `office_document({action:"render_html_pdf", htmlFile:"...", output:"output/xxx.pdf"})`，由内置 Chromium 引擎直接渲染输出，中文断行、分页和视觉质量远优于手算坐标。
- **轻量程序化文档**：简单表单、票据或脚本直出 PDF，先调 `status` 获取 `examples` 目录中的 `pdf.cjs`，用 `office.PDFKit` 编写。
- **合并、拆分、叠加与表单**：使用 `office.PDFLib`；真实页面渲染与文字提取用 `render_pdf`。

## 创建

PDF 是最终版面格式。需要同时提供可编辑源时输出 DOCX/XLSX/PPTX，不能仅交 PDF。明确纸张大小、页边距、标题层级和正文密度。

使用 `render_html_pdf` 时，所有图片/SVG/字体资源优先本地路径或内联，不依赖外网 CDN；长表格使用 `thead { display: table-header-group; }`，卡片与标题使用 `break-inside: avoid` / `break-after: avoid`，避免页尾孤立标题。

使用 `PDFKit` 时，坐标为 pt（A4 约 595×842pt）；中文必须嵌入支持中文的字体（`status` 的 `font` 或 `HALO_DOCUMENT_FONT`），不能默认 Helvetica；完成时必须 `await` 写入流 `finish` 后再返回 `files`，不能只调用 `doc.end()` 就交付。

## 读取与修改

`inspect` 验证页数。`render_pdf` 实际渲染并提取选定页面文本；扫描件无文字时不能据此声称 PDF 为空，需要 OCR 才能读取，不要编造 OCR 结果。加密文档要求合法密码或可读副本。

`pdf-lib` 支持 `load`、`copyPages`、`addPage`、`removePage`、旋转、表单和叠加。合并保留原页面尺寸/方向；抽页使用零基页索引，小心用户的一基页码。修改另存新文件。加盖白色矩形不是真正信息脱敏；数字签名与复杂交互表单可能受修改影响，需明确告知。

## 视觉检查

运行 `render_pdf`，用 `read` 打开返回的 PNG，检查每页缺字、裁切、遮挡、页码、空白和分辨率。默认渲染前 12 页，需覆盖所有交付页时调整 `maxPages`；超 50 页通过 `startPage` 分批，不声称未看过的页已检查。最终交付 PDF 本身，不拿图片代替 PDF。

官方文档：https://pdfkit.org/docs/getting_started.html 和 https://pdf-lib.js.org/ 。示例见 `status` 返回的 `examples/pdf.cjs`。
