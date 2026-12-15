---
name: halo-excel
description: 创建、读取和修改 Excel（XLSX）工作簿，适用于数据整理、预算表、公式核对、分组汇总、筛选、冻结、数据验证和打印设置。仅需 CSV 或计算结果时无需创建工作簿。
---

# Excel 工作簿

按[共享工作流](../office-workflow.md)调用 `office_document`。新建或美化时参考[文档视觉设计标准](../document-design.md)和 `status` 示例目录中的 `excel.cjs`。

## 读取与编辑

用 `new office.ExcelJS.Workbook()` 创建工作簿。修改前用 `await book.xlsx.readFile(source)` 读取原件，检查工作表名、合并区域、公式引用、验证规则与格式。用 `await book.xlsx.writeFile(file)` 另存 XLSX。

区分原始数据、假设和计算结果，标明单位与时间范围。长编号或带前导零的编号写文本，金额与比率写数值，日期写 `Date`，用 `numFmt` 控制显示。

输入区可设数据验证。冻结明细表头，筛选范围包含表头和数据，合计行通常放在范围外。调整列宽、`pageSetup.printArea` 和纸张方向，过宽时分区打印。

## 公式与验收

ExcelJS 不计算公式。公式不带前导等号。例如明细在 D7 至 D9 时，合计可写 `{ formula: "SUM(D7:D9)", result: total }`。从源数据独立算出 `total`，修改输入后同步更新受影响的缓存。无法可靠计算的结果注明待重算，不填占位数字。

核对 `checks` 中的 `sheets`、`formulaWarnings` 和 `calculated`。即使开启详细输出也只返回前 100 条警告。重读成品，用 `cell.formula` 和 `cell.result` 复核引用与结果，包括零、负数、空值、布尔值及舍入边界。没有警告也可能有过期缓存。

`book.calcProperties.fullCalcOnLoad = true` 仅请求下次打开时重算。若需验证实际重算，在可用的电子表格引擎中重算副本后读回比对。导出 PDF 不会更新原工作簿的缓存。

涉及 XLSM 宏、透视表、切片器或复杂图表时，先判断工具能否保留这些对象。ExcelJS 无法保证无损往返，需可编辑图表时保留原生对象或选用具备此能力的引擎，注明静态图片的局限。

[ExcelJS 参考](https://github.com/exceljs/exceljs)
