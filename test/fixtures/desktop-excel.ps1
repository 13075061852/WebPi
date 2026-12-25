# Isolated, unsaved workbook for the interactive Windows test. No values,
# selections, formulas, formatting, keystrokes or clipboard writes via COM.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$excel = $book = $sheet = $range = $null
$owned = $false
try {
    $existing = @(Get-Process -Name EXCEL -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
    $excel = New-Object -ComObject Excel.Application
    if ($excel.Workbooks.Count -ne 0) { throw 'An occupied Excel instance cannot be used for this test' }
    $book = $excel.Workbooks.Add(-4167) # xlWBATWorksheet
    $excel.Visible = $true
    $hwnd = [int64]$excel.Hwnd
    $process = Get-Process -Name EXCEL | Where-Object { $_.MainWindowHandle -eq $hwnd }
    if (!$process -or $process.Id -in $existing) { throw 'Expected a new, isolated Microsoft Excel window' }
    $owned = $true
    [Console]::WriteLine((@{hwnd=$hwnd; pid=$process.Id} | ConvertTo-Json -Compress))
    # Do not read the worksheet while Halo is entering the cells.
    if ([Console]::ReadLine() -eq 'verify') {
        $sheet = $book.Worksheets.Item(1)
        $range = $sheet.Range('A1:I9')
        $values = $range.Value2
        $cells = foreach ($row in 1..9) {
            foreach ($column in 1..9) {
                [string]$values[$row, $column]
            }
        }
        [Console]::WriteLine((@{cells=$cells; formulas=$range.HasFormula; used=$sheet.UsedRange.Address()} | ConvertTo-Json -Compress))
    }
} finally {
    if ($book) {
        # On an interrupted run Excel may still be leaving edit mode.
        try { $book.Close($false) }
        catch [Runtime.InteropServices.COMException] {
            Start-Sleep -Milliseconds 750
            $book.Close($false)
        }
    }
    if ($owned -and $excel.Workbooks.Count -eq 0) { $excel.Quit() }
    foreach ($object in @($range, $sheet, $book, $excel)) {
        if ($null -ne $object) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($object) }
    }
}
