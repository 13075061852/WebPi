---
name: halo-powerpoint
description: 创建和局部修改可编辑的 PowerPoint（PPTX）幻灯片，用于汇报、提案、教学演示及母版、图表、表格和配图排版。只需大纲或讲稿时直接提供文字。
---

# PowerPoint 演示文稿

按[共享工作流](../office-workflow.md)调用 `office_document`。新建或美化时参考[文档视觉设计标准](../document-design.md)和 `status` 示例目录中的 `powerpoint.cjs`。

## 创建 PPTX

按受众和时长安排页序，每页一个主要结论，内容密集时拆页。文字、形状、图表和表格保留原生可编辑对象。

用 `new office.PptxGenJS()` 初始化。宽屏可设 `ppt.layout = "LAYOUT_WIDE"`，画布约 13.33 × 7.5 英寸。用 `defineSlideMaster` 统一字体、页眉页脚和页码，通过 `addSlide({ masterName: "CONTENT" })` 应用已定义的母版。

- 位置与尺寸 `x/y/w/h` 用英寸，字号用 pt。给长标题、中文换行和页码留空间。除有意出血的装饰外，检查对象边界与相互遮挡。
- 数据图表用 `addChart`，逐系列核对 `labels` 和 `values` 的长度与顺序，检查坐标轴范围，标清单位、图例和来源。用 `addTable` 安排表格，检查长表自动分页对页序的影响。
- 复杂示意图可嵌入可信的 PNG、JPEG 或 SVG。用 `addImage` 保持宽高比，必要时把复杂 SVG 转成高清 PNG，标注单独用 `addText` 放置。

用 `await ppt.writeFile({ fileName: file })` 写入成品。对照大纲核对 `checks` 中的 `slides`。在实际导出的页面上检查文字溢出、重叠和缺字，说明未能渲染的范围。

## 修改已有演示

PptxGenJS 主要用于新建。先 `inspect`，需要文字摘要时加 `verbose: true`。用 `office.JSZip` 按 `ppt/presentation.xml` 中的幻灯片列表及对应关系解析实际顺序，不依赖文件名排序。

局部编辑时保留形状 ID、版式、备注、媒体与图表关系，另存后对照原件检查。涉及动画、批注或复杂母版时说明未能验证的保真范围。

[PptxGenJS 参考](https://gitbrent.github.io/PptxGenJS/docs/quick-start/)
