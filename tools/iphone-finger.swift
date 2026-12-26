// Someone in front of the simulated iPhone: reads the words in a picture of its screen, and presses with the mouse,
// which the Simulator makes into a finger.
//
//   finger window [app]                      the phone's window on the Mac: x y width height
//   finger see <picture.png> [way]           the picture's width and height, the way that read it and why another did not,
//                                            then every line of words: x y width height words
//   finger drag <x> <y> <x2> <y2> <seconds>  presses, moves and lets go. The same place twice is a tap.
//
// The window and the finger are measured in points on the Mac's screen, and a picture in its own pixels.
import AppKit
import CoreML
import ImageIO
import Vision

let given = CommandLine.arguments

func mouse(_ type: CGEventType, _ at: CGPoint) {
  CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
}

// Words are read as usual, by the processor alone, or in the fast way. A Mac may lack the hardware for the first, and a new
// one may not be ready yet.
func words(_ image: CGImage, _ way: String) throws -> [VNRecognizedTextObservation] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = way == "fast" ? .fast : .accurate
  request.usesLanguageCorrection = false
  if way != "usual" {
    let stages = (try? request.supportedComputeStageDevices) ?? [:]
    for (stage, devices) in stages {
      for device in devices {
        if case .cpu(_) = device { request.setComputeDevice(device, for: stage) }
      }
    }
  }
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  return request.results ?? []
}

switch given.count > 1 ? given[1] : "" {
case "window":
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  var box = CGRect.zero
  let app = given.count > 2 ? given[2] : "Simulator"
  for one in list where one[kCGWindowOwnerName as String] as? String == app {
    guard let bounds = one[kCGWindowBounds as String] as? NSDictionary, let here = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { continue }
    if here.width * here.height > box.width * box.height { box = here }
  }
  print(Int(box.minX), Int(box.minY), Int(box.width), Int(box.height))
case "see":
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: given[2]) as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fatalError("no picture") }
  let asked = given.count > 3 ? given[3] : "usual"
  var lines: [VNRecognizedTextObservation] = []
  var way = "none"
  var why: [String] = []
  if asked != "none" {
    let ways = [asked] + ["usual", "processor", "fast"].filter { $0 != asked }
    look: for left in [2, 1, 0] {
      for one in ways {
        do {
          lines = try words(image, one)
          way = one
          break look
        } catch { why.append("\(one): \(error)".replacingOccurrences(of: "\n", with: " ")) }
      }
      if left > 0 { sleep(5) }
    }
  }
  let width = Double(image.width), height = Double(image.height)
  print(image.width, image.height, way, why.joined(separator: "; "))
  for line in lines {
    guard let best = line.topCandidates(1).first else { continue }
    let box = line.boundingBox
    print(Int(box.minX * width), Int((1 - box.maxY) * height), Int(box.width * width), Int(box.height * height), best.string)
  }
case "drag":
  let n = given[2...].compactMap { Double($0) }
  let from = CGPoint(x: n[0], y: n[1]), to = CGPoint(x: n[2], y: n[3])
  let steps = from == to ? 0 : max(10, Int(n[4] * 30))
  mouse(.mouseMoved, from)
  usleep(200_000)
  mouse(.leftMouseDown, from)
  usleep(40_000)
  for i in 0..<steps {
    let part = Double(i + 1) / Double(steps)
    mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part))
    usleep(UInt32(n[4] / Double(steps) * 1_000_000))
  }
  // A finger that rests before it lets go does not throw the page on.
  if steps > 0 { usleep(400_000) }
  mouse(.leftMouseUp, to)
  usleep(100_000)
default:
  print("finger window [app] | finger see <picture.png> | finger drag <x> <y> <x2> <y2> <seconds>")
}
