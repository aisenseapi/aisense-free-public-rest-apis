// Someone in front of the simulated iPhone: reads the words in a picture of its screen, and presses with the mouse,
// which the Simulator makes into a finger.
//
//   finger window [app]                      the phone's window on the Mac: x y width height
//   finger see <picture.png>                 the picture's width and height, then every line of words: x y width height words
//   finger drag <x> <y> <x2> <y2> <seconds>  presses, moves and lets go. The same place twice is a tap.
//
// The window and the finger are measured in points on the Mac's screen, and a picture in its own pixels.
import AppKit
import ImageIO
import Vision

let given = CommandLine.arguments

func mouse(_ type: CGEventType, _ at: CGPoint) {
  CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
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
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  let reader = VNImageRequestHandler(cgImage: image, options: [:])
  do {
    try reader.perform([request])
  } catch {
    // A Mac without the hardware for it.
    request.usesCPUOnly = true
    try reader.perform([request])
  }
  let width = Double(image.width), height = Double(image.height)
  print(image.width, image.height)
  for line in request.results ?? [] {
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
