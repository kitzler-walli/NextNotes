// Generates the app icons from the artwork (a rounded tile with transparent
// corners, e.g. Resources/IconSource/app-icon-artwork.png):
//   swiftc -O -o /tmp/make-app-icons scripts/make-app-icons.swift
//   /tmp/make-app-icons Resources/IconSource/app-icon-artwork.png Resources/Assets.xcassets/AppIcon.appiconset
// - iOS: a full-bleed, opaque 1024 square (iOS applies its own mask); the
//   artwork's rounded corners are filled by extending the nearby edge colors.
// - macOS: Apple's grid - an 824px rounded tile inset in 1024 with a shadow,
//   in every size the asset catalog lists.
// The tile bounds below are measured for the current artwork.
import AppKit
import CoreGraphics
import ImageIO

let src = NSBitmapImageRep(data: NSImage(contentsOfFile: CommandLine.arguments[1])!.tiffRepresentation!)!
let outDir = CommandLine.arguments[2]
let space = CGColorSpaceCreateDeviceRGB()

// 1. Tile bounds (measured: x 5...832, y 4...864).
let tile = CGRect(x: 5, y: 4, width: 828, height: 861)

// 2. Full-bleed master: tile scaled to 1024 wide, centered vertically, cropped square.
let N = 1024
let scale = CGFloat(N) / tile.width                       // 1.2367
let scaledH = tile.height * scale                          // ~1064.8
let yOffset = (scaledH - CGFloat(N)) / 2                   // trim ~20px top and bottom
var buf = [UInt8](repeating: 0, count: N * N * 4)
let ctx = CGContext(data: &buf, width: N, height: N, bitsPerComponent: 8, bytesPerRow: N * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
ctx.interpolationQuality = .high
let cropped = src.cgImage!.cropping(to: tile)!
// CG origin is bottom-left: draw so the vertical center matches.
ctx.draw(cropped, in: CGRect(x: 0, y: -yOffset, width: CGFloat(N), height: scaledH))

// 3. Fill the transparent/fringed corners: for each pixel that isn't fully
// opaque, walk toward the center to the first solid pixel a few px inside
// the edge (skipping the dark anti-aliasing fringe) and copy its color.
func alpha(_ x: Int, _ y: Int) -> UInt8 { buf[(y * N + x) * 4 + 3] }
var filled = buf
let c = Double(N - 1) / 2
for y in 0..<N {
    for x in 0..<N where alpha(x, y) < 250 {
        let dx = c - Double(x), dy = c - Double(y)
        let len = (dx * dx + dy * dy).squareRoot()
        let ux = dx / len, uy = dy / len
        var t = 0.0, hits = 0
        var sx = x, sy = y
        while t < len {
            t += 1
            sx = Int((Double(x) + ux * t).rounded()); sy = Int((Double(y) + uy * t).rounded())
            if alpha(sx, sy) >= 254 { hits += 1; if hits >= 6 { break } } else { hits = 0 }
        }
        let si = (sy * N + sx) * 4, di = (y * N + x) * 4
        filled[di] = buf[si]; filled[di + 1] = buf[si + 1]; filled[di + 2] = buf[si + 2]; filled[di + 3] = 255
    }
}

// Smooth the filled corners (ray-copying leaves faint streaks): a few box
// blur passes over the filled pixels only - the original art stays as is.
var isFilled = [Bool](repeating: false, count: N * N)
for i in 0..<(N * N) where buf[i * 4 + 3] < 250 { isFilled[i] = true }
// Include the source tile's own light edge rim just inside the old
// rounded corner, which would otherwise show as a faint line.
let rim = 6
var widened = isFilled
for y in 0..<N {
    for x in 0..<N where isFilled[y * N + x] {
        for yy in max(0, y - rim)...min(N - 1, y + rim) {
            for xx in max(0, x - rim)...min(N - 1, x + rim) { widened[yy * N + xx] = true }
        }
    }
}
isFilled = widened
let radius = 7
for _ in 0..<3 {
    let source = filled
    for y in 0..<N {
        for x in 0..<N where isFilled[y * N + x] {
            var r = 0, g = 0, b = 0, n = 0
            for yy in max(0, y - radius)...min(N - 1, y + radius) {
                for xx in max(0, x - radius)...min(N - 1, x + radius) {
                    let i = (yy * N + xx) * 4
                    r += Int(source[i]); g += Int(source[i + 1]); b += Int(source[i + 2]); n += 1
                }
            }
            let di = (y * N + x) * 4
            filled[di] = UInt8(r / n); filled[di + 1] = UInt8(g / n); filled[di + 2] = UInt8(b / n)
        }
    }
}

func image(_ bytes: inout [UInt8]) -> CGImage {
    CGContext(data: &bytes, width: N, height: N, bitsPerComponent: 8, bytesPerRow: N * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!.makeImage()!
}
let master = image(&filled)

func write(_ image: CGImage, _ name: String, opaque: Bool = false) {
    var output = image
    if opaque {
        // App Store requires iOS icons without an alpha channel.
        let flat = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        flat.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        output = flat.makeImage()!
    }
    let url = URL(fileURLWithPath: outDir + "/" + name) as CFURL
    let dest = CGImageDestinationCreateWithURL(url, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, output, nil)
    CGImageDestinationFinalize(dest)
}

// iOS: the full-bleed, opaque square - iOS applies its own mask.
write(master, "icon-ios-1024.png", opaque: true)

// macOS: Apple's grid - an 824px rounded tile inset in 1024, soft shadow.
func macIcon(size: Int) -> CGImage {
    let s = CGFloat(size) / 1024
    let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.interpolationQuality = .high
    let rect = CGRect(x: 100 * s, y: 100 * s, width: 824 * s, height: 824 * s)
    let path = CGPath(roundedRect: rect, cornerWidth: 185 * s, cornerHeight: 185 * s, transform: nil)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -10 * s), blur: 28 * s, color: CGColor(gray: 0, alpha: 0.32))
    ctx.addPath(path); ctx.setFillColor(CGColor(red: 0.18, green: 0.42, blue: 0.75, alpha: 1)); ctx.fillPath()
    ctx.restoreGState()
    ctx.addPath(path); ctx.clip()
    ctx.draw(master, in: rect)
    return ctx.makeImage()!
}
for size in [16, 32, 64, 128, 256, 512, 1024] {
    write(macIcon(size: size), "icon-mac-\(size).png")
}
let preview = CGContext(data: nil, width: N, height: N, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
preview.setFillColor(CGColor(gray: 0.12, alpha: 1)); preview.fill(CGRect(x: 0, y: 0, width: N, height: N))
preview.addPath(CGPath(roundedRect: CGRect(x: 0, y: 0, width: N, height: N), cornerWidth: 229, cornerHeight: 229, transform: nil)); preview.clip()
preview.draw(master, in: CGRect(x: 0, y: 0, width: N, height: N))
// Preview of the iOS icon as masked on the home screen (not shipped).
write(preview.makeImage()!, "../../IconSource/preview-ios-masked.png")
