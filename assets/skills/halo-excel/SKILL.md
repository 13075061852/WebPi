---
name: halo-excel
description: 读写 Excel（XLSX）工作簿，整理数据、汇总预算、核对公式和格式。无需工作簿时直接给 CSV 或结果。
---

# Excel 工作簿

用 `office_document`。只查表名、行列数和公式警告用 `inspect`。读取单元格或编辑时，在 `run` 脚本中用 `const book = new office.ExcelJS.Workbook()` 和 `await book.xlsx.readFile(source)`，检查相关合并区、引用、验证规则与格式。含 XLSM 宏、透视表、切片器或复杂图表时，先确认工具能否无损保留。可编辑图表保留原生对象。

## 数据与计算

- 区分源数据、假设与结果，标注单位和期间。长编号和前导零用文本，金额与比率用数值，日期用 `Date`，以 `numFmt` 控制显示。
- 按需设输入验证、冻结表头和筛选，合计行通常置于筛选范围外。打印检查列宽、`pageSetup.printArea` 与纸张方向。
- ExcelJS 不重算。公式省略前导等号，如 `{ formula: "SUM(D7:D9)", result: total }`。从源数据独立计算缓存，输入变化同步更新。无法可靠计算时注明待重算，不填占位数字。

## 保存与验收

用 `await book.xlsx.writeFile(file)` 另存，按[工作流](../office-workflow.md)验收。核对 `checks` 中的 `sheets`、`formulaWarnings`（详细输出也最多 100 条）和 `calculated`。无警告仍可能缓存过期。重读成品，对照 `cell.formula`、`cell.result` 验证引用与结果，覆盖相关的零、负数、空值、布尔与舍入边界。

`book.calcProperties.fullCalcOnLoad = true` 只请求下次打开时重算。需要实测时用表格引擎重算副本再读回比对，导出 PDF 不更新原表缓存。
