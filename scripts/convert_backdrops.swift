// Convert the two studio gradient videos into 64 x 64 RGB frames (macOS only: uses AVFoundation).
//   swiftc -O scripts/convert_backdrops.swift -o /tmp/convert_backdrops
//   /tmp/convert_backdrops reference/backdrop-videos/green-gradient.mp4 assets/backdrops/green.bin 10
// Each output frame is the AREA AVERAGE of the source frame reduced to 64 x 64 (no sharpening, no dithering):
// raw RGB, row-major, 12,288 bytes per frame, `fps` frames per second. Nothing here is power-limited: these are
// the full-brightness colours of the video. The display's brightness and budget are applied later, in firmware.
import AVFoundation
import CoreGraphics
import Foundation

let a = CommandLine.arguments
guard a.count == 4, let fps = Double(a[3]) else { FileHandle.standardError.write(Data("usage: convert in.mp4 out.bin fps\n".utf8)); exit(2) }
let asset = AVURLAsset(url: URL(fileURLWithPath: a[1]))
let duration = CMTimeGetSeconds(asset.duration)
let gen = AVAssetImageGenerator(asset: asset)
gen.appliesPreferredTrackTransform = true
gen.requestedTimeToleranceBefore = .zero
gen.requestedTimeToleranceAfter = .zero
let frames = Int((duration * fps).rounded(.down))
var out = Data()
for i in 0..<frames {
  let t = CMTime(seconds: Double(i) / fps, preferredTimescale: 600)
  guard let img = try? gen.copyCGImage(at: t, actualTime: nil) else { FileHandle.standardError.write(Data("frame \(i) failed\n".utf8)); exit(1) }
  let w = img.width, h = img.height
  var px = [UInt8](repeating: 0, count: w * h * 4)
  let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
  for cy in 0..<64 {
    let y0 = cy * h / 64, y1 = max(y0 + 1, (cy + 1) * h / 64)
    for cx in 0..<64 {
      let x0 = cx * w / 64, x1 = max(x0 + 1, (cx + 1) * w / 64)
      var r = 0, g = 0, b = 0, n = 0
      for y in y0..<y1 { for x in x0..<x1 { let o = (y * w + x) * 4; r += Int(px[o]); g += Int(px[o + 1]); b += Int(px[o + 2]); n += 1 } }
      out.append(UInt8((r + n / 2) / n)); out.append(UInt8((g + n / 2) / n)); out.append(UInt8((b + n / 2) / n))
    }
  }
}
try! out.write(to: URL(fileURLWithPath: a[2]))
print("\(a[1]): \(frames) frames at \(fps) fps, \(out.count) bytes")
