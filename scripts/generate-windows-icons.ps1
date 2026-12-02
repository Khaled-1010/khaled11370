$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$buildDir = Join-Path $root 'build'
New-Item -ItemType Directory -Path $buildDir -Force | Out-Null
$scale = 4
$size = 256
$canvas = New-Object System.Drawing.Bitmap ($size * $scale), ($size * $scale), ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$graphics = [System.Drawing.Graphics]::FromImage($canvas)

function Get-Color([string]$hex) {
    return [System.Drawing.ColorTranslator]::FromHtml($hex)
}

function New-RoundedPath([single]$x, [single]$y, [single]$width, [single]$height, [single]$radius) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $diameter = $radius * 2
    $path.AddArc($x, $y, $diameter, $diameter, 180, 90)
    $path.AddArc($x + $width - $diameter, $y, $diameter, $diameter, 270, 90)
    $path.AddArc($x + $width - $diameter, $y + $height - $diameter, $diameter, $diameter, 0, 90)
    $path.AddArc($x, $y + $height - $diameter, $diameter, $diameter, 90, 90)
    $path.CloseFigure()
    return $path
}

function Draw-RoundedRect($graphics, $brush, [single]$x, [single]$y, [single]$width, [single]$height, [single]$radius) {
    $path = New-RoundedPath $x $y $width $height $radius
    try { $graphics.FillPath($brush, $path) } finally { $path.Dispose() }
}

function Draw-Polygon($graphics, $brush, [System.Drawing.PointF[]]$points) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    try {
        $path.AddPolygon($points)
        $graphics.FillPath($brush, $path)
    } finally { $path.Dispose() }
}

function Write-IcoFrame($writer, [System.Drawing.Bitmap]$bitmap, [int]$frameSize) {
    $writer.Write([UInt32]40)
    $writer.Write([Int32]$frameSize)
    $writer.Write([Int32]($frameSize * 2))
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]32)
    $writer.Write([UInt32]0)
    $writer.Write([UInt32]($frameSize * $frameSize * 4))
    $writer.Write([Int32]0)
    $writer.Write([Int32]0)
    $writer.Write([UInt32]0)
    $writer.Write([UInt32]0)

    for ($y = $frameSize - 1; $y -ge 0; $y--) {
        for ($x = 0; $x -lt $frameSize; $x++) {
            $pixel = $bitmap.GetPixel($x, $y)
            $writer.Write($pixel.B)
            $writer.Write($pixel.G)
            $writer.Write($pixel.R)
            $writer.Write($pixel.A)
        }
    }

    $maskStride = [int]([Math]::Ceiling($frameSize / 32.0) * 4)
    $mask = New-Object byte[] ($maskStride * $frameSize)
    for ($y = 0; $y -lt $frameSize; $y++) {
        for ($x = 0; $x -lt $frameSize; $x++) {
            if ($bitmap.GetPixel($x, $y).A -eq 0) {
                $mask[$y * $maskStride + [int][Math]::Floor($x / 8.0)] =
                    $mask[$y * $maskStride + [int][Math]::Floor($x / 8.0)] -bor (0x80 -shr ($x % 8))
            }
        }
    }
    $writer.Write($mask)
}

try {
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.ScaleTransform($scale, $scale)

    $background = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.RectangleF 12, 12, 232, 232),
        (Get-Color '#10213A'),
        (Get-Color '#1D4268'),
        [single]45
    )
    Draw-RoundedRect $graphics $background 12 12 232 232 56
    $background.Dispose()

    $borderPath = New-RoundedPath 13 13 230 230 55
    $borderPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(24, 255, 255, 255)), 2
    try { $graphics.DrawPath($borderPen, $borderPath) } finally { $borderPen.Dispose(); $borderPath.Dispose() }

    $building = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.RectangleF 72, 109, 118, 98),
        (Get-Color '#24496A'),
        (Get-Color '#142B47'),
        [single]90
    )
    $buildingPath = New-RoundedPath 47 109 162 108 12
    $buildingPen = New-Object System.Drawing.Pen (Get-Color '#D8F1F7'), 3
    try {
        $graphics.FillPath($building, $buildingPath)
        $graphics.DrawPath($buildingPen, $buildingPath)
    } finally { $building.Dispose(); $buildingPen.Dispose(); $buildingPath.Dispose() }

    $roof = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.RectangleF 42, 47, 172, 69),
        (Get-Color '#59D6DE'),
        (Get-Color '#32AFC7'),
        [single]0
    )
    $roofPoints = [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF 42, 101),
        (New-Object System.Drawing.PointF 128, 47),
        (New-Object System.Drawing.PointF 214, 101),
        (New-Object System.Drawing.PointF 204, 116),
        (New-Object System.Drawing.PointF 128, 68),
        (New-Object System.Drawing.PointF 52, 116)
    )
    Draw-Polygon $graphics $roof $roofPoints
    $roof.Dispose()

    $inner = New-Object System.Drawing.SolidBrush (Get-Color '#122842')
    Draw-RoundedRect $graphics $inner 74 113 108 99 8
    $inner.Dispose()

    $baselinePen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(179, 131, 165, 187)), 3
    $baselinePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $baselinePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $graphics.DrawLine($baselinePen, 84, 182, 172, 182)
    $baselinePen.Dispose()

    $bars = @(
        @{ X = 92; Y = 153; H = 29; Fill = '#45C6D4'; LightY = 158 },
        @{ X = 119; Y = 137; H = 45; Fill = '#6BD3CB'; LightY = 142 },
        @{ X = 146; Y = 119; H = 63; Fill = '#F2C45E'; LightY = 124 }
    )
    foreach ($bar in $bars) {
        $brush = New-Object System.Drawing.SolidBrush (Get-Color $bar.Fill)
        Draw-RoundedRect $graphics $brush $bar.X $bar.Y 17 $bar.H 4
        $brush.Dispose()
        $shinePen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(89, 255, 255, 255)), 2
        $shinePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
        $shinePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
        $graphics.DrawLine($shinePen, $bar.X + 6, $bar.LightY, $bar.X + 6, [Math]::Min($bar.Y + $bar.H - 6, $bar.LightY + 18))
        $shinePen.Dispose()
    }

    $footerPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(128, 85, 199, 213)), 3
    $footerPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $footerPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $graphics.DrawLine($footerPen, 47, 220, 209, 220)
    $footerPen.Dispose()
    $accentPen = New-Object System.Drawing.Pen (Get-Color '#F2C45E'), 4
    $accentPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $accentPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $graphics.DrawLine($accentPen, 113, 220, 143, 220)
    $accentPen.Dispose()

    $pngBitmap = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $pngGraphics = [System.Drawing.Graphics]::FromImage($pngBitmap)
    $pngGraphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $pngGraphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $pngGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $pngGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $pngGraphics.DrawImage($canvas, 0, 0, $size, $size)
    $pngPath = Join-Path $buildDir 'icon.png'
    $pngStream = [System.IO.File]::Create($pngPath)
    try { $pngBitmap.Save($pngStream, [System.Drawing.Imaging.ImageFormat]::Png) } finally {
        $pngStream.Dispose()
        $pngGraphics.Dispose()
        $pngBitmap.Dispose()
    }
} finally {
    $graphics.Dispose()
    $canvas.Dispose()
}

$png = [System.Drawing.Image]::FromFile((Join-Path $buildDir 'icon.png'))
$icoPath = Join-Path $buildDir 'icon.ico'
$icoStream = [System.IO.File]::Create($icoPath)
$writer = New-Object System.IO.BinaryWriter $icoStream
try {
    $frameSizes = @(16, 32, 48, 64, 128, 256)
    $writer.Write([UInt16]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]$frameSizes.Count)

    $offset = 6 + (16 * $frameSizes.Count)
    foreach ($frameSize in $frameSizes) {
        $frame = New-Object System.Drawing.Bitmap $frameSize, $frameSize, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $frameGraphics = [System.Drawing.Graphics]::FromImage($frame)
        try {
            $frameGraphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $frameGraphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
            $frameGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $frameGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $frameGraphics.DrawImage($png, 0, 0, $frameSize, $frameSize)

            $imageBytes = 40 + ($frameSize * $frameSize * 4) + ([int]([Math]::Ceiling($frameSize / 32.0) * 4) * $frameSize)
            $dimension = [byte]$(if ($frameSize -eq 256) { 0 } else { $frameSize })
            $writer.Write($dimension)
            $writer.Write($dimension)
            $writer.Write([byte]0)
            $writer.Write([byte]0)
            $writer.Write([UInt16]1)
            $writer.Write([UInt16]32)
            $writer.Write([UInt32]$imageBytes)
            $writer.Write([UInt32]$offset)
            $offset += $imageBytes
        } finally {
            $frameGraphics.Dispose()
        }
        $frame.Dispose()
    }

    foreach ($frameSize in $frameSizes) {
        $frame = New-Object System.Drawing.Bitmap $frameSize, $frameSize, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $frameGraphics = [System.Drawing.Graphics]::FromImage($frame)
        try {
            $frameGraphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $frameGraphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
            $frameGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $frameGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $frameGraphics.DrawImage($png, 0, 0, $frameSize, $frameSize)
            Write-IcoFrame $writer $frame $frameSize
        } finally {
            $frameGraphics.Dispose()
            $frame.Dispose()
        }
    }
} finally {
    $writer.Dispose()
    $icoStream.Dispose()
    $png.Dispose()
}

Write-Output "Generated build/icon.png (256x256) and build/icon.ico (16, 32, 48, 64, 128, 256 px)."
