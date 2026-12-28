---
name: halo-word
description: 读写 Word（DOCX）报告、方案和合同，含模板填充、目录、编号与图文排版。纯文字起草除外。
---

# Word 文档

用 `office_document`。只查结构用 `inspect`，需正文摘要直接加 `verbose: true`。摘要仅取自 `word/document.xml`，最多 12,000 字符，全文、页眉或脚注用 `office.JSZip` 读对应部件。

## 编辑

检查原件，沿用样式与分节。占位符可用 `await office.docx.patchDocument({ outputType: "nodebuffer", data, patches, keepOriginalStyles: true })`。跨文本片段用 `office.XML` 按节点处理，保留样式、编号、关系、书签、图片及内容类型。真实修订和批注保留作者、ID、范围，不用颜色模拟。

## 新建

- 用 `office.docx` 的 `Document`、`Paragraph`、`TextRun` 组织正文。`size` 用半磅（11 pt 为 22），页边距与缩进用 twip，`ImageRun` 按比例设像素尺寸。
- 用 `HeadingLevel`、`keepNext` 和 `numbering` 管理标题、分页和编号。页眉页脚用 `Header`、`Footer`，页码用 `PageNumber.CURRENT`。表格不超版心，长表重复表头（`tableHeader: true`），能放入一页的行可用 `cantSplit`。
- 写入 `await office.docx.Packer.toBuffer(doc)` 的结果。`TableOfContents` 更新域后核对目录和页码，未更新须注明。

按[工作流](../office-workflow.md)另存并验收。核对替换次数、残留占位符及未改区域，查看实际分页、孤立标题、跨页表格与页脚。
