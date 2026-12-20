// Build the whole icon family from the same drawing. Run with swift Icon.swift output.icns.
import AppKit

guard CommandLine.arguments.count == 2 else {
    fputs("Usage: swift Icon.swift output.icns\n", stderr)
    exit(64)
}
let target = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
let files = FileManager.default
let iconset = files.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".iconset")
try files.createDirectory(at: iconset, withIntermediateDirectories: true)
defer { try? files.removeItem(at: iconset) }

let space = CGColorSpace(name: CGColorSpace.sRGB)!
func color(_ rgb: Int, _ alpha: CGFloat = 1) -> CGColor {
    let channels = [16, 8, 0].map { CGFloat(rgb >> $0 & 0xff) / 255 }
    return CGColor(colorSpace: space, components: channels + [alpha])!
}

// Two cubic segments per corner give the tile a smooth transition into each edge.
func tilePath() -> CGPath {
    let p = CGMutablePath()
    p.move(to: CGPoint(x: 646, y: 100))
    for side in 0..<4 {
        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            var a = x + 646
            var b = y + 100
            for _ in 0..<side { (a, b) = (1024 - b, a) }
            return CGPoint(x: a, y: b)
        }
        p.addLine(to: point(0, 0))
        p.addCurve(to: point(222, 56), control1: point(133, 0), control2: point(178, 12))
        p.addCurve(to: point(278, 278), control1: point(266, 100), control2: point(278, 145))
    }
    p.closeSubpath()
    return p
}

func paper(fold: Bool) -> CGPath {
    let p = CGMutablePath()
    p.move(to: CGPoint(x: -165, y: 0))
    func corner(_ x: CGFloat, _ y: CGFloat, _ nextX: CGFloat, _ nextY: CGFloat, _ radius: CGFloat = 34) {
        p.addArc(
            tangent1End: CGPoint(x: x, y: y),
            tangent2End: CGPoint(x: nextX, y: nextY), radius: radius)
    }
    corner(-165, -228, 0, -228)
    if fold {
        corner(63, -228, 165, -126, 28)
        corner(165, -126, 165, 0, 28)
    } else {
        corner(165, -228, 165, 0)
    }
    corner(165, 228, 0, 228)
    corner(-165, 228, -165, 0)
    p.closeSubpath()
    return p
}

func draw(_ pixels: Int) -> Data {
    let scale = CGFloat(pixels) / 1024
    let c = CGContext(
        data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
        bytesPerRow: 0, space: space,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.translateBy(x: 0, y: CGFloat(pixels))
    c.scaleBy(x: scale, y: -scale)
    func shape(
        _ path: CGPath, colors: [Int], top: CGPoint, bottom: CGPoint,
        shadow: (dy: CGFloat, blur: CGFloat, alpha: CGFloat)
    ) {
        c.saveGState()
        c.setShadow(
            offset: CGSize(width: 0, height: -shadow.dy * scale),
            blur: shadow.blur * scale, color: color(0x261b0e, shadow.alpha))
        c.setFillColor(color(colors.last!))
        c.addPath(path)
        c.fillPath()
        c.restoreGState()
        c.saveGState()
        c.addPath(path)
        c.clip()
        let gradient = CGGradient(
            colorsSpace: space, colors: colors.map { color($0) } as CFArray,
            locations: nil)!
        c.drawLinearGradient(
            gradient, start: top, end: bottom,
            options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        if pixels >= 64 {
            c.setLineWidth(4)
            c.setStrokeColor(color(0xffffff, 0.38))
            c.addPath(path)
            c.strokePath()
        }
        c.restoreGState()
    }
    shape(
        tilePath(), colors: [0xffffff, 0xfcfbf8, 0xf2efe9],
        top: CGPoint(x: 512, y: 100), bottom: CGPoint(x: 512, y: 924), shadow: (13, 26, 0.18))

    let palette = [
        [0x69a0ed, 0x4783d9, 0x366fca],
        [0x61bb94, 0x48a381, 0x309270],
        [0xfa9461, 0xe97541, 0xdb592c],
    ]
    for (i, colors) in palette.enumerated() {
        let side = CGFloat(i - 1)
        c.saveGState()
        c.translateBy(x: 512 + side * 106, y: i == 1 ? 479 : 523)
        c.rotate(by: side * .pi / 10)
        let outline = paper(fold: i == 2)
        shape(
            outline, colors: colors, top: CGPoint(x: -120, y: -230),
            bottom: CGPoint(x: 105, y: 234), shadow: (14, 25, 0.24))
        if i == 2 {
            c.addPath(outline)
            c.clip()
            let flap = CGMutablePath()
            flap.move(to: CGPoint(x: 61, y: -232))
            flap.addLine(to: CGPoint(x: 169, y: -124))
            flap.addArc(
                tangent1End: CGPoint(x: 61, y: -124),
                tangent2End: CGPoint(x: 61, y: -232), radius: 28)
            flap.closeSubpath()
            shape(
                flap, colors: [0xffd7b7, 0xffbb90], top: CGPoint(x: 61, y: -124),
                bottom: CGPoint(x: 122, y: -185), shadow: (6, 11, 0.14))
            c.setLineCap(.round)
            c.setStrokeColor(color(0xffffff, 0.97))
            c.setLineWidth(pixels <= 32 ? 34 : 26)
            for line in 0..<3 {
                let y = CGFloat(line * 66 - 56)
                c.move(to: CGPoint(x: -91, y: y))
                c.addLine(to: CGPoint(x: line == 2 ? 34 : 91, y: y))
                c.strokePath()
            }
        }
        c.restoreGState()
    }
    let bitmap = NSBitmapImageRep(cgImage: c.makeImage()!)
    return bitmap.representation(using: .png, properties: [:])!
}

for size in [16, 32, 128, 256, 512] {
    for factor in [1, 2] {
        let name = "icon_\(size)x\(size)" + (factor == 2 ? "@2x" : "") + ".png"
        try draw(size * factor).write(to: iconset.appendingPathComponent(name))
    }
}
let tool = Process()
tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
tool.arguments = ["--convert", "icns", "--output", target.path, iconset.path]
try tool.run()
tool.waitUntilExit()
if tool.terminationStatus != 0 { throw CocoaError(.fileWriteUnknown) }
