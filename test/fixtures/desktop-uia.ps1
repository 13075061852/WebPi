# Private WinForms target for e2e-desktop-uia.mjs. Never reads the desktop.
param([Parameter(Mandatory)][string]$Directory)
$ErrorActionPreference = 'Stop'
Add-Type -Name Display -Namespace HaloUia -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool ShowWindow(System.IntPtr hwnd, int cmd);
'@
[void][HaloUia.Display]::SetThreadDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()

$form = [Windows.Forms.Form]::new()
$form.Text = 'Halo test - note controls'
$form.Font = [Drawing.Font]::new('Segoe UI', 14, [Drawing.GraphicsUnit]::Pixel)
$form.BackColor = [Drawing.Color]::White
$form.ForeColor = [Drawing.Color]::FromArgb(30, 50, 80)
$form.AutoScaleMode = 'None'
$form.StartPosition = 'CenterScreen'
$form.Size = [Drawing.Size]::new(900, 550)
$form.TopMost = $true
function New-Field($kind, $name, $title, $x, $y, $width) {
    $item = New-Object ('Windows.Forms.' + $kind)
    $item.Name = $name
    $item.AccessibleName = $title
    $item.SetBounds($x, $y, $width, 29)
    if ($kind -notin 'TextBox','RichTextBox','TreeView') { $item.Text = $title }
    $form.Controls.Add($item)
    return $item
}
$heading = New-Field Label NoteHeader 'Project notes' 18 12 200
$heading.Font = [Drawing.Font]::new($form.Font, [Drawing.FontStyle]::Bold)
$field = New-Field TextBox NoteInput Note 20 40 ($form.ClientSize.Width - 40)
$field.Anchor = 'Top, Left, Right'
$apply = New-Field Button ApplyButton Apply 20 78 94
$receipt = New-Field Label ApplyReceipt 'No changes' 128 78 120
$receipt.TextAlign = 'MiddleLeft'
$receipt.ForeColor = [Drawing.Color]::SeaGreen
$apply.Tag = 0
$apply.Add_Click({
    $this.Tag++
    $receipt.Text = 'Applied ' + $this.Tag
    $receipt.AccessibleName = $receipt.Text
})
$pin = New-Field CheckBox PinNote Pin 20 114 71
$pin.Tag = 0
$pin.Add_CheckedChanged({ $this.Tag++ })
$star = New-Field RadioButton StarNote Star 99 114 71
$folder = New-Field TreeView NoteFolder Folder 192 114 185
$folder.Height = 68
$drafts = $folder.Nodes.Add('Drafts')
[void]$drafts.Nodes.Add('Notes')
$secret = New-Field TextBox PrivateField Private 20 154 150
$secret.UseSystemPasswordChar = $true
$secret.Text = 'unpublished-fixture'
$disabled = New-Field Button BlockedButton Unavailable 254 78 123
$disabled.Enabled = $false
$disabled.Add_Click({ $apply.Tag += 1000 })
$form.ActiveControl = $field

$state = Join-Path $Directory 'state.json'
$next = Join-Path $Directory 'state.next'
$command = Join-Path $Directory 'command.txt'
$utf8 = [Text.UTF8Encoding]::new($false)
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 25
$clock = [Diagnostics.Stopwatch]::StartNew()
$timer.Add_Tick({
    if ($clock.Elapsed.TotalSeconds -gt 150) { $form.Close(); return }
    if ([IO.File]::Exists($command)) {
        try {
            $line = [IO.File]::ReadAllText($command)
            if (!$line) { return }
            [IO.File]::Delete($command)
        } catch [IO.IOException] { return }
        switch (($line -split ' ')[0]) {
            'quit' { $form.Close(); return }
            'reset' { [void]$field.Focus(); $field.Clear() }
            'focus' { [void]$field.Focus(); $field.SelectAll() }
            'blur' { [void]$apply.Focus() }
            { $_ -in 'TextBox','RichTextBox' } {
                if ($script:body) { $script:body.Dispose() }
                $script:body = New-Field $_ BodyInput 'Note body' 20 200 ($form.ClientSize.Width - 40)
                $script:body.Multiline = $true
                $script:body.AcceptsTab = $true
                if ($_ -eq 'TextBox') { $script:body.AcceptsReturn = $true }
                $script:body.Height = 110
                [void]$script:body.Focus()
            }
            'short' {
                if ($script:body) { $script:body.Dispose(); $script:body = $null }
                $form.Size = [Drawing.Size]::new(420, 240)
            }
            { $_ -in 'desktop.png','short.png' } {
                # Draw the form itself. No screen pixels from overlapping windows.
                $form.Refresh()
                $image = [Drawing.Bitmap]::new($form.Width, $form.Height)
                try {
                    $form.DrawToBitmap($image, [Drawing.Rectangle]::new(0, 0, $image.Width, $image.Height))
                    $image.Save((Join-Path $Directory $_), [Drawing.Imaging.ImageFormat]::Png)
                } finally { $image.Dispose() }
            }
        }
        $script:ack = $line
    }
    $json = ConvertTo-Json -Compress -InputObject @{
        hwnd = $form.Handle.ToInt64(); fieldHwnd = $field.Handle.ToInt64(); buttonHwnd = $apply.Handle.ToInt64()
        x = $form.Left; y = $form.Top; width = $form.Width; height = $form.Height
        focused = $field.Focused; text = $field.Text; clicks = $apply.Tag
        bodyHwnd = if ($script:body) { $script:body.Handle.ToInt64() } else { 0 }
        bodyFocused = $script:body.Focused; bodyText = $script:body.Text
        pinned = $pin.Checked; toggles = $pin.Tag; starred = $star.Checked
        expanded = $drafts.IsExpanded; untouched = $secret.Text -ceq 'unpublished-fixture'
        ack = $script:ack
    }
    if ($json -ceq $script:previous) { return }
    [IO.File]::WriteAllText($next, $json, $utf8)
    if ([IO.File]::Exists($state)) {
        try { [IO.File]::Replace($next, $state, [Management.Automation.Language.NullString]::Value) }
        catch [IO.IOException] { return }
    } else { [IO.File]::Move($next, $state) }
    $script:previous = $json
})
try {
    $form.Show()
    [void][HaloUia.Display]::ShowWindow($form.Handle, 5)
    $form.Activate()
    [void]$field.Focus()
    $timer.Start()
    [Windows.Forms.Application]::Run($form)
} finally {
    $timer.Dispose()
    $form.Dispose()
}
