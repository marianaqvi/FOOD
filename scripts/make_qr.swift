// Make a QR code PNG for a web address, using the generator built into macOS (no download, no web service).
//   swift scripts/make_qr.swift http://192.168.0.150:3000 docs/qr.png
import AppKit
import CoreImage

let a = CommandLine.arguments
guard a.count == 3, let f = CIFilter(name: "CIQRCodeGenerator") else { print("usage: make_qr.swift URL out.png"); exit(2) }
f.setValue(a[1].data(using: .utf8), forKey: "inputMessage")
f.setValue("M", forKey: "inputCorrectionLevel")
let small = f.outputImage!
let scaled = small.transformed(by: CGAffineTransform(scaleX: 16, y: 16))
let cg = CIContext().createCGImage(scaled, from: scaled.extent)!
let quiet = 64
let w = cg.width + quiet * 2
let ctx = CGContext(data: nil, width: w, height: w, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
ctx.fill(CGRect(x: 0, y: 0, width: w, height: w))
ctx.interpolationQuality = .none
ctx.draw(cg, in: CGRect(x: quiet, y: quiet, width: cg.width, height: cg.height))
let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: a[2]))
print("wrote \(a[2]) for \(a[1])")
