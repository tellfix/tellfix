import Foundation

struct Edits: Decodable {
  var text, title, url: String
  var fields: [ReportField]
  var identity: Identity?
  var consoleErrors: [String]
  var keepAudio: Bool

  func apply(to original: Report) -> Report {
    var report = original
    report.text = text
    report.metadata.title = title
    report.metadata.url = url
    report.metadata.identity = identity
    report.fields = fields
    report.metadata.consoleErrors = consoleErrors
    if !keepAudio { report.audio = nil }
    return report
  }
}
