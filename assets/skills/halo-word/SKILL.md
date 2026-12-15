---
name: halo-word
description: 创建、阅读和修改可编辑的 Word（DOCX）报告、方案、合同草稿和规范，支持模板填充、目录、自动编号、页眉页脚与图文表格。仅需起草文字时直接提供正文。
---

# Word 文档

按[共享工作流](../office-workflow.md)调用 `office_document`。沿用原模板的样式和分节。新建或美化时参考[文档视觉设计标准](../document-design.md)和 `status` 示例目录中的 `word.cjs`。

## 新建 DOCX

用 `office.docx` 的 `Document`、`Paragraph`、`TextRun` 组织正文。字号 `size` 用半磅，11 pt 写作 `22`。页面尺寸、页边距和缩进常用 twip，`ImageRun` 的 `transformation` 用像素，保持图片比例。

- 用 `HeadingLevel` 和 `keepNext` 控制层级与分页，用 `numbering` 定义多级编号。页眉页脚用 `Header`、`Footer`，页码用 `PageNumber.CURRENT`。
- 表格总宽度控制在版心内。长表的首行设置 `tableHeader: true`，能放入一页的行可加 `cantSplit: true`。
- 将 `await office.docx.Packer.toBuffer(doc)` 返回的内容写入文件。使用 `TableOfContents` 时，更新域后核对目录和页码。未更新时说明这一点。

## 修改与检查

先用 `inspect` 检查原件。需要正文摘要时加 `verbose: true`。摘要仅来自 `word/document.xml`，查找页眉、脚注或完整文本时用 `office.JSZip` 读取对应部件。

占位符模板可用 `await office.docx.patchDocument({ outputType: "nodebuffer", data, patches, keepOriginalStyles: true })`。复杂修改先检查样式、编号和关系文件，再用 `office.XML` 按节点处理跨文本片段的内容，保留书签、图片和内容类型。真实修订与批注要保留作者、ID 和范围，不用颜色模拟。

另存后核对 `checks`，检查替换次数、遗漏占位符及未改区域。能转换时查看原生导出的 PDF，注意孤立标题、跨页表格、页脚及缺字。

[docx API 参考](https://docx.js.org/api/)
