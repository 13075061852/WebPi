# Disposable UI Automation targets. Run in a separate Windows PowerShell -STA process.
param([Parameter(Mandatory)][string]$Directory)
$ErrorActionPreference = 'Stop'
$stateFile = Join-Path $Directory 'state.json'
$nextFile = Join-Path $Directory 'state.next'
$commandFile = Join-Path $Directory 'command.txt'
$utf8 = [Text.UTF8Encoding]::new($false)

Add-Type -Name Display -Namespace HaloFixture -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool ShowWindow(System.IntPtr hwnd, int command);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool SetWindowDisplayAffinity(System.IntPtr hwnd, uint flags);
'@
# Per-monitor v2 makes Bounds and PointToScreen use physical UIA coordinates.
[void][HaloFixture.Display]::SetThreadDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea

# Use an actual OLE source and target. A mouse-up or a synthetic click alone
# cannot increment Drops. Keep the pad a single surface for hit testing.
Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace HaloFixture {
    public sealed class GesturePad : Control {
        public int DragStarts, DragEnds, Drops, Doubles, Rights, Hovers, HoverWaits, WheelX, WheelY;
        public bool InkMode { get; private set; }
        public int InkStarts, InkEnds, InkPoints;
        private readonly List<List<Point>> strokes = new List<List<Point>>();
        private List<Point> activeStroke;
        public long HoldMs;
        public string DropText = "", DropKind = "", DragResult = "";
        public TextBox Source;
        public Label Receipt;
        public string Fallback;
        private Point down;
        private bool armed;
        private readonly System.Diagnostics.Stopwatch press = new System.Diagnostics.Stopwatch();

        public GesturePad() {
            Name = "GesturePad";
            AllowDrop = true;
            DoubleBuffered = true;
            SetStyle(ControlStyles.StandardClick | ControlStyles.StandardDoubleClick | ControlStyles.ResizeRedraw, true);
            BackColor = Color.FromArgb(236, 244, 255);
            ForeColor = Color.FromArgb(28, 72, 148);
            Report("Drag a note here or drop a folder");
        }
        private void Report(string message) {
            if (InkMode) return;
            AccessibleName = Text = message;
            Invalidate();
        }
        public void EnableInk() {
            if (InkMode) return;
            armed = false;
            AllowDrop = false;
            InkMode = true;
            Text = "";
            AccessibleName = "Drawing pad";
            Invalidate();
        }
        private void AddInkPoint(Point point) {
            if (activeStroke.Count > 0 && activeStroke[activeStroke.Count - 1] == point) return;
            activeStroke.Add(point);
            ++InkPoints;
            Invalidate();
        }
        protected override void OnPaint(PaintEventArgs e) {
            base.OnPaint(e);
            ControlPaint.DrawBorder(e.Graphics, ClientRectangle, Color.FromArgb(121, 161, 219), ButtonBorderStyle.Solid);
            if (InkMode) {
                using (var brush = new SolidBrush(Color.FromArgb(0x21, 0x55, 0xaa)))
                using (var pen = new Pen(brush, 3)) {
                    e.Graphics.SmoothingMode = SmoothingMode.None;
                    pen.LineJoin = LineJoin.Round;
                    pen.StartCap = pen.EndCap = LineCap.Round;
                    foreach (var stroke in strokes) {
                        if (stroke.Count == 1) e.Graphics.FillRectangle(brush, stroke[0].X - 1, stroke[0].Y - 1, 3, 3);
                        else if (stroke.Count > 1) e.Graphics.DrawLines(pen, stroke.ToArray());
                    }
                }
                return;
            }
            TextRenderer.DrawText(e.Graphics, Text, Font, Rectangle.Inflate(ClientRectangle, -8, -2), ForeColor,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis |
                TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
        }
        protected override void OnMouseEnter(EventArgs e) {
            base.OnMouseEnter(e);
            Report("Pointer entered " + (++Hovers));
        }
        protected override void OnMouseHover(EventArgs e) {
            base.OnMouseHover(e);
            Report("Hover " + (++HoverWaits));
        }
        protected override void OnMouseDown(MouseEventArgs e) {
            base.OnMouseDown(e);
            Focus();
            if (InkMode) {
                if (e.Button == MouseButtons.Left) {
                    activeStroke = new List<Point>();
                    strokes.Add(activeStroke);
                    ++InkStarts;
                    AddInkPoint(e.Location);
                }
                return;
            }
            armed = e.Button == MouseButtons.Left;
            down = e.Location;
            press.Restart();
        }
        protected override void OnMouseUp(MouseEventArgs e) {
            base.OnMouseUp(e);
            if (InkMode) {
                if (e.Button == MouseButtons.Left && activeStroke != null) {
                    AddInkPoint(e.Location);
                    activeStroke = null;
                    ++InkEnds;
                }
                return;
            }
            if (!armed) return;
            armed = false;
            HoldMs = press.ElapsedMilliseconds;
            if (e.Clicks == 1) Report("Held " + HoldMs + " ms");
        }
        protected override void OnMouseClick(MouseEventArgs e) {
            base.OnMouseClick(e);
            if (e.Button == MouseButtons.Right) Report("Right click " + (++Rights));
        }
        protected override void OnMouseDoubleClick(MouseEventArgs e) {
            base.OnMouseDoubleClick(e);
            if (e.Button == MouseButtons.Left) Report("Double click " + (++Doubles));
        }
        protected override void WndProc(ref Message m) {
            if (m.Msg == 0x020A || m.Msg == 0x020E) { // WM_MOUSEWHEEL, WM_MOUSEHWHEEL
                int delta = unchecked((short)(m.WParam.ToInt64() >> 16));
                if (m.Msg == 0x020A) WheelY += delta; else WheelX += delta;
                Report("Scroll X " + WheelX + "   Y " + WheelY);
                return;
            }
            base.WndProc(ref m);
        }
        protected override void OnMouseMove(MouseEventArgs e) {
            base.OnMouseMove(e);
            if (InkMode) {
                if (activeStroke != null && e.Button == MouseButtons.Left) AddInkPoint(e.Location);
                return;
            }
            if (!armed || e.Button != MouseButtons.Left) return;
            Size threshold = SystemInformation.DragSize;
            if (Math.Abs(down.X - e.X) < threshold.Width && Math.Abs(down.Y - e.Y) < threshold.Height) return;
            armed = false;
            Capture = false;
            int before = Drops;
            Report("Dragging note " + (++DragStarts));
            var data = new DataObject();
            data.SetText(Source.Text.Length == 0 ? Fallback : Source.Text, TextDataFormat.UnicodeText);
            DragResult = DoDragDrop(data, DragDropEffects.Copy).ToString();
            ++DragEnds;
            if (before == Drops) Report("Drag ended   " + DragResult);
        }
        protected override void OnDragEnter(DragEventArgs e) {
            base.OnDragEnter(e);
            bool accepts = e.Data.GetDataPresent(DataFormats.FileDrop, false) ||
                           e.Data.GetDataPresent(DataFormats.UnicodeText, false);
            e.Effect = accepts ? e.AllowedEffect & DragDropEffects.Copy : DragDropEffects.None;
            if (e.Effect != DragDropEffects.None) Report("Release to drop");
        }
        protected override void OnDragLeave(EventArgs e) {
            base.OnDragLeave(e);
            Report("Drag left pad");
        }
        protected override void OnDragDrop(DragEventArgs e) {
            base.OnDragDrop(e);
            if ((e.AllowedEffect & DragDropEffects.Copy) == 0) return;
            if (e.Data.GetDataPresent(DataFormats.FileDrop, false)) {
                string[] paths = e.Data.GetData(DataFormats.FileDrop, false) as string[];
                if (paths == null || paths.Length == 0) return;
                DropText = System.IO.Path.GetFileName(paths[0].TrimEnd('\\', '/'));
                DropKind = "file";
            } else if (e.Data.GetDataPresent(DataFormats.UnicodeText, false)) {
                DropText = e.Data.GetData(DataFormats.UnicodeText, false) as string;
                if (DropText == null) return;
                DropKind = "text";
            } else return;
            e.Effect = DragDropEffects.Copy;
            Receipt.Text = "Received " + (++Drops) + "   " + DropText;
            Report("Drop accepted");
        }
    }
}
'@

function New-TargetWindow($title, $width, $height, $offset) {
    $form = [Windows.Forms.Form]::new()
    $form.Tag = 0
    $form.Add_Activated({ $this.Tag++ })
    $form.Text = "Halo test - $title"
    $form.AutoScaleMode = 'None'
    $form.StartPosition = 'Manual'
    $form.Size = [Drawing.Size]::new([Math]::Min($area.Width, $width), [Math]::Min($area.Height, $height))
    $form.Left = $area.Left + [int](($area.Width - $form.Width) * $offset)
    $form.Top = $area.Top + [int](($area.Height - $form.Height) * $offset)
    $form.Font = [Drawing.Font]::new('Segoe UI', 14, [Drawing.GraphicsUnit]::Pixel)
    $form.BackColor = [Drawing.Color]::White
    $form.ForeColor = [Drawing.ColorTranslator]::FromHtml('#223042')

    $heading = [Windows.Forms.Label]::new()
    $heading.Text = $title
    $heading.Font = [Drawing.Font]::new($form.Font, [Drawing.FontStyle]::Bold)
    $heading.AutoSize = $true
    $heading.Location = [Drawing.Point]::new(18, 18)
    $field = [Windows.Forms.TextBox]::new()
    $field.Name = 'NoteInput'
    $field.AccessibleName = 'Note'
    $field.SetBounds(20, 50, $form.ClientSize.Width - 40, 26)
    $field.Anchor = 'Top, Left, Right'
    $field.TabIndex = 0
    $button = [Windows.Forms.Button]::new()
    $button.Name = 'ApplyButton'
    $button.Text = 'Apply'
    $button.AccessibleName = 'Apply'
    $button.SetBounds(20, 90, 95, 34)
    $button.TabIndex = 1
    $button.Tag = 0
    $button.Add_Click({ $this.Tag = 1 + $this.Tag })
    if ($title -eq 'Project notes' -and [IO.File]::Exists((Join-Path $Directory 'show-apply-receipt'))) {
        # Only the primary handoff target acknowledges clicks. The shorter
        # window deliberately has no receipt, even after a successful click.
        $button.Add_Click({ $this.Parent.Controls['DropReceipt'].Text = 'Applied ' + $this.Tag })
    }
    $receipt = [Windows.Forms.Label]::new()
    $receipt.Name = 'DropReceipt'
    $receipt.AutoEllipsis = $true
    $receipt.UseMnemonic = $false
    $receipt.ForeColor = [Drawing.ColorTranslator]::FromHtml('#146347')
    $receipt.TextAlign = 'MiddleLeft'
    $receipt.SetBounds(128, 90, $form.ClientSize.Width - 148, 34)
    $receipt.Anchor = 'Top, Left, Right'
    $pad = [HaloFixture.GesturePad]::new()
    $pad.SetBounds(20, 134, $form.ClientSize.Width - 40, [Math]::Max(30, $form.ClientSize.Height - 146))
    $pad.Anchor = 'Top, Bottom, Left, Right'
    $pad.Source = $field
    $pad.Receipt = $receipt
    $pad.Fallback = $title
    $pad.TabIndex = 2
    $form.Controls.AddRange(@($heading, $field, $button, $receipt, $pad))
    $form.ActiveControl = $field
    return $form
}

$forms = @(
    New-TargetWindow 'Project notes' 900 550 0.25
    New-TargetWindow 'Quick note' 420 240 0.93
)
# Keep the input field clear of desktop notifications when both fixtures
# fit side by side. Never suppress notifications or bypass hit testing.
if ($forms[1].Left -gt $forms[0].Right) {
    $forms[1].Top = $forms[0].Top + [int](($forms[0].Height - $forms[1].Height) / 2)
}
function Publish-State {
    $windows = foreach ($form in $forms) {
        if ($form.IsDisposed) {
            @{ hwnd = 0; closed = $true }
            continue
        }
        $button = $form.Controls['ApplyButton']
        $field = $form.Controls['NoteInput']
        $pad = $form.Controls['GesturePad']
        $padCenter = $pad.PointToScreen([Drawing.Point]::new($pad.Width / 2, $pad.Height / 2))
        $center = $button.PointToScreen([Drawing.Point]::new($button.Width / 2, $button.Height / 2))
        @{
            hwnd = $form.Handle.ToInt64(); text = $field.Text; clicks = $button.Tag
            fieldHwnd = $field.Handle.ToInt64(); buttonHwnd = $button.Handle.ToInt64(); padHwnd = $pad.Handle.ToInt64()
            x = $form.Left; y = $form.Top; width = $form.Width; height = $form.Height
            buttonX = $center.X - $form.Left; buttonY = $center.Y - $form.Top
            padX = $padCenter.X - $form.Left; padY = $padCenter.Y - $form.Top
            padWidth = $pad.Width; padHeight = $pad.Height
            inkMode = $pad.InkMode; inkStarts = $pad.InkStarts; inkEnds = $pad.InkEnds; inkPoints = $pad.InkPoints
            dragStarts = $pad.DragStarts; dragEnds = $pad.DragEnds; dragResult = $pad.DragResult
            drops = $pad.Drops; dropKind = $pad.DropKind; dropText = $pad.DropText
            doubles = $pad.Doubles; rights = $pad.Rights; hovers = $pad.Hovers; hoverWaits = $pad.HoverWaits
            holdMs = $pad.HoldMs; wheelX = $pad.WheelX; wheelY = $pad.WheelY
            focused = $form.ContainsFocus; inputFocused = $field.Focused
            activations = $form.Tag; protection = $script:protection
            panelHwnd = if ($form.Controls['CoverMarker']) { $form.Controls['CoverMarker'].Handle.ToInt64() } else { 0 }
            state = $form.WindowState.ToString()
        }
    }
    $json = ConvertTo-Json -Compress -Depth 4 -InputObject @{ windows = $windows }
    if ($json -ceq $script:published) { return }
    [IO.File]::WriteAllText($nextFile, $json, $utf8)
    if ([IO.File]::Exists($stateFile)) {
        try {
            [IO.File]::Replace($nextFile, $stateFile, [Management.Automation.Language.NullString]::Value)
        } catch [IO.IOException] { return } # Reader can briefly hold a non-shared handle.
    } else {
        [IO.File]::Move($nextFile, $stateFile)
    }
    $script:published = $json
}

function Focus-Target($form) {
    $form.Activate()
    [void]$form.Controls['NoteInput'].Focus()
}

function Cover-Target {
    # The two windows display different pixels at the exact same screen
    # coordinates. A desktop copy would see the pink panel instead of green.
    $primary, $secondary = $forms
    $secondary.Left = $primary.Left + [int](($primary.Width - $secondary.Width) / 2)
    $secondary.Top = $primary.Top + [int](($primary.Height - $secondary.Height) / 2)
    foreach ($form in $forms) {
        $panel = [Windows.Forms.Panel]::new()
        $panel.Name = 'CoverMarker'
        $panel.BackColor = if ($form -eq $primary) {
            [Drawing.Color]::FromArgb(35, 147, 103)
        } else {
            [Drawing.Color]::FromArgb(180, 41, 93)
        }
        $origin = $form.PointToClient([Drawing.Point]::new(
            $primary.Left + [int]($primary.Width / 2) - 44,
            $primary.Top + [int]($primary.Height / 2) - 24))
        $panel.SetBounds($origin.X, $origin.Y, 88, 48)
        $form.Controls.Add($panel)
        $panel.BringToFront()
        $form.Refresh()
    }
    Focus-Target $secondary
}

$script:protection = 0
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 40
$lifetime = [Diagnostics.Stopwatch]::StartNew()
$timer.Add_Tick({
    $command = ''
    if ([IO.File]::Exists($commandFile)) {
        try {
            $command = [IO.File]::ReadAllText($commandFile).Trim()
            if (!$command) { return }
            [IO.File]::Delete($commandFile)
        } catch [IO.IOException] { return }
    }
    if ($command -eq 'quit' -or $lifetime.Elapsed.TotalSeconds -gt 180 -or
        ($forms[0].IsDisposed -and $forms[1].IsDisposed)) {
        [Windows.Forms.Application]::ExitThread()
        return
    }
    if ($command -eq 'focus1' -and !$forms[1].IsDisposed) { Focus-Target $forms[1] }
    if (!$forms[0].IsDisposed) {
        $primary = $forms[0]
        switch ($command) {
            'focus0'    { Focus-Target $primary }
            'cover0'    { Cover-Target }
            'protect0'  {
                $script:protection = if ([HaloFixture.Display]::SetWindowDisplayAffinity($primary.Handle, 1)) { 1 } else { -1 }
            }
            'unprotect0' {
                $script:protection = if ([HaloFixture.Display]::SetWindowDisplayAffinity($primary.Handle, 0)) { 0 } else { -1 }
            }
            'ink0'      { $primary.Controls['GesturePad'].EnableInk() }
            'move0'     { $primary.Left += 48; $primary.Top += 24 }
            'pin0'      { $primary.TopMost = $true }
            'unpin0'    { $primary.TopMost = $false }
            'minimize0' { $primary.WindowState = 'Minimized' }
            'maximize0' { $primary.WindowState = 'Maximized' }
            'restore0'  { $primary.WindowState = 'Normal'; Focus-Target $primary }
            'close0'    { $primary.Close() }
        }
    }
    Publish-State
})
try {
    $forms[1].Show()
    # A hidden PowerShell host can pass SW_HIDE to the first ShowWindow call.
    [void][HaloFixture.Display]::ShowWindow($forms[1].Handle, 4)
    $forms[0].Show()
    Focus-Target $forms[0]
    $timer.Start()
    [Windows.Forms.Application]::Run()
} finally {
    $timer.Dispose()
    foreach ($form in $forms) { $form.Dispose() }
}
