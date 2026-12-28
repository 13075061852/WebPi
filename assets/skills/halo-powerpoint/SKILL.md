---
name: halo-powerpoint
description: 读写可编辑的 PowerPoint（PPTX）演示文稿，含母版、图表和配图。纯大纲或讲稿除外。
---

# PowerPoint 演示文稿

用 `office_document`。只查页数用 `inspect`，需文字摘要直接加 `verbose: true`（合计最多 12,000 字符）。全文或实际页序用 `office.JSZip` 按 `ppt/presentation.xml` 的幻灯片列表与关系读取，不依赖文件名排序。

## 局部修改

检查原件，保留形状 ID、版式、备注、媒体与图表关系。另存后对照原件，说明动画、批注或复杂母版未能验证的部分。

## 新建

- 按受众和时长安排页序，每页突出一个结论。文字、形状、表格和图表用原生可编辑对象。
- 用 `new office.PptxGenJS()` 创建。`ppt.layout = "LAYOUT_WIDE"` 约 13.33 × 7.5 英寸，位置尺寸用英寸、字号用 pt。`defineSlideMaster` 统一版式，`addSlide({ masterName: "CONTENT" })` 引用已定义的母版。
- `addChart` 核对各系列 `labels` 和 `values` 的长度、顺序、轴范围、单位、图例与来源。`addTable` 留意长表自动分页。`addImage` 保持比例，复杂 SVG 可转高清 PNG，标注用 `addText`。
- 写入 `await ppt.writeFile({ fileName: file })`。

按[工作流](../office-workflow.md)保存并验收。对照大纲核对 `checks` 中的 `slides`，查看实际导出页的长标题、中文换行、页码、溢出和遮挡。
