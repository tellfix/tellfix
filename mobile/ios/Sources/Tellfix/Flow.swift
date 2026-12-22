#if os(iOS)
  import SwiftUI

  struct Flow: View {
    let client: Client
    let scene: UIWindowScene
    let capture: Capture?
    let metadata: Metadata
    let initial: IssueKind?
    let events, crash, video: Data?
    let replayFailed: Bool

    private enum Step {
      case chooser, markup, compose
      case result(String)
    }
    @State private var step: Step = .chooser
    @State private var kind: IssueKind = .bug
    @State private var marks: [Mark] = []
    @State private var text = ""
    @State private var importance: Importance = .nice
    @State private var sending = false
    @State private var error: String?
    @StateObject private var voice = Voice()
    @FocusState private var writing: Bool

    var body: some View {
      VStack(spacing: 16) {
        HStack {
          Text("Send feedback").font(.title2.bold()).accessibilityAddTraits(.isHeader)
          Spacer()
          Button {
            client.close()
          } label: {
            Image(systemName: "xmark.circle.fill").font(.title2).foregroundStyle(.secondary).frame(
              width: 44, height: 44)
          }.accessibilityLabel("Close")
        }
        Group { content }.disabled(sending)
      }
      .padding().frame(maxWidth: 680)
      .background(Color(uiColor: .systemBackground))
      .tint(.primary)
      .onAppear { if let initial { choose(initial) } }
      .onDisappear { voice.cancel() }
      .onReceive(
        NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)
      ) { _ in
        if voice.busy { voice.cancel() }
      }
    }

    @ViewBuilder private var content: some View {
      switch step {
      case .chooser:
        ScrollView {
          VStack(spacing: 12) {
            if replayFailed { Text("Replay unavailable. No recording was attached.") }
            if client.consent.enabled, case .rolling(let seconds) = client.options.replay {
              choice(
                "Start masked replay",
                "Keep the last \(min(60, max(30, seconds))) seconds on this device. Tap Stop replay to review the report. No microphone.",
                "record.circle"
              ) {
                client.record(in: scene)
              }
            }
            if capture != nil {
              choice("Screenshot", "Mark up the screen, then talk it through", "camera") {
                choose(.bug)
              }
            }
            choice("Suggest a feature", "Tell us what you wish it did", "lightbulb") {
              choose(.feature)
            }
          }
        }
      case .markup:
        if let capture { Editor(image: capture.image, marks: $marks) }
        Button("Continue") { step = .compose }.prominent()
      case .compose:
        composer
      case .result(let message):
        Spacer()
        Text(message).font(.headline).multilineTextAlignment(.center)
        Button("Done") { client.close() }.prominent()
        Spacer()
      }
    }

    private func choice(
      _ title: String, _ subtitle: String, _ symbol: String,
      action: @escaping () -> Void
    ) -> some View {
      Button(action: action) {
        HStack(spacing: 14) {
          Image(systemName: symbol).font(.title2)
          VStack(alignment: .leading) {
            Text(title).bold()
            Text(subtitle).foregroundStyle(.secondary)
          }.frame(maxWidth: .infinity, alignment: .leading)
        }.padding().background(
          Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
      }.buttonStyle(.plain).accessibilityLabel(title).accessibilityHint(subtitle)
    }

    private func choose(_ kind: IssueKind) {
      self.kind = kind
      step = kind == .bug && capture != nil ? .markup : .compose
    }

    @ViewBuilder private var composer: some View {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          if events != nil { Text("Includes recent app steps.") }
          if crash != nil { Text("Includes system crash or hang details.") }
          if video != nil { Text("Masked replay attached. Close to discard.") }
          if kind == .bug {
            if capture != nil { Button("Edit screenshot") { step = .markup }.disabled(voice.busy) }
          } else {
            Picker("Importance", selection: $importance) {
              Text("Nice to have").tag(Importance.nice)
              Text("Important").tag(Importance.important)
              Text("Blocking me").tag(Importance.critical)
            }.pickerStyle(.inline)
          }
          let prompt = kind == .bug ? "What went wrong?" : "What would you like to see?"
          Text(prompt).font(.headline)
          TextEditor(text: $text).focused($writing)
            .frame(minHeight: 112).padding(6)
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.secondary))
            .accessibilityLabel(prompt)
          if client.options.voiceNotes && Voice.available {
            if voice.recording {
              Button("Stop recording") { voice.stop() }
            } else if voice.audio != nil {
              Button("Remove voice note", role: .destructive) { voice.audio = nil }
            } else {
              Button {
                writing = false
                voice.record()
              } label: {
                Label("Record voice note (up to 2 min)", systemImage: "mic")
              }.disabled(voice.busy)
            }
            if let message = voice.error { Text(message).foregroundStyle(.red) }
          }
          if let error { Text(error).foregroundStyle(.red) }
        }
      }
      if sending {
        ProgressView("Sending…")
      } else {
        Button(kind == .bug ? "Send report" : "Send idea", action: send)
          .prominent()
          .disabled(
            voice.busy || text.utf16.count > 10000
              || (kind == .feature && text.trimmed.isEmpty && voice.audio == nil))
      }
      if text.utf16.count > 10000 { Text("Keep your message under 10,000 characters.") }
      if writing { Button("Hide keyboard") { writing = false } }
    }

    /// Closing the form doesn't recall a report on its way: the outbox has it.
    private func send() {
      guard !sending else { return }
      sending = true
      writing = false
      error = nil
      Task {
        defer { sending = false }
        do {
          var report = Report(
            kind: kind, importance: kind == .feature ? importance : nil, text: text,
            metadata: metadata, audio: voice.audio, events: events, crash: crash, video: video)
          if kind == .bug, let capture {
            let (png, scale) = try capture.bake(marks)
            report.screenshot = png
            report.metadata.devicePixelRatio = scale
            if let rect = Mark.bounds(marks, in: capture.image.size) {
              let selector = Capture.selector(at: CGPoint(x: rect.midX, y: rect.midY), scene: scene)
              report.metadata.selector = selector
              report.region = Region(
                x: rect.minX, y: rect.minY, width: rect.width, height: rect.height,
                selector: selector)
            }
          }
          let delivery = try await client.submit(report)
          switch delivery {
          case .sent: step = .result("Thanks for your feedback!")
          case .queued: step = .result("Saved on this device. We’ll retry when you’re online.")
          case .dropped: step = .result("Report cancelled.")
          }
          client.result?(delivery)
        } catch { self.error = error.localizedDescription }
      }
    }
  }

  extension View {
    /// The tint is the text color, so the label takes the background's.
    fileprivate func prominent() -> some View {
      buttonStyle(.borderedProminent).foregroundStyle(Color(uiColor: .systemBackground))
    }
  }

  private struct Editor: View {
    let image: UIImage
    @Binding var marks: [Mark]
    @State private var tool: Tool = .box
    @State private var label = ""
    @State private var current: Mark?

    var body: some View {
      GeometryReader { geometry in
        let scale = min(
          geometry.size.width / image.size.width, geometry.size.height / image.size.height)
        ZStack {
          Image(uiImage: image).resizable()
          Canvas { context, _ in
            context.withCGContext { cg in
              cg.scaleBy(x: scale, y: scale)
              for mark in marks { mark.draw(in: cg) }
              current?.draw(in: cg)
            }
          }
        }
        .frame(width: image.size.width * scale, height: image.size.height * scale)
        .contentShape(Rectangle())
        .gesture(
          DragGesture(minimumDistance: 0).onChanged { value in
            func point(_ p: CGPoint) -> CGPoint {
              CGPoint(
                x: min(image.size.width, max(0, p.x / scale)),
                y: min(image.size.height, max(0, p.y / scale)))
            }
            let position = point(value.location)
            if tool == .text {
              current = Mark(tool: tool, points: [position], text: label.trimmed)
            } else if tool == .pen, current != nil {
              current?.points.append(position)
            } else {
              current = Mark(tool: tool, points: [point(value.startLocation), position])
            }
          }.onEnded { _ in
            if let current, tool != .text || !current.text.isEmpty { marks.append(current) }
            current = nil
          }
        )
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Screenshot")
        .accessibilityIdentifier("TellfixCanvas")
        .accessibilityHint("Draw to add a mark, or continue without marking.")
        .accessibilityValue("\(marks.count) marks")
        .position(x: geometry.size.width / 2, y: geometry.size.height / 2)
      }
      if tool == .text {
        TextField("Type a label, then tap to place", text: $label).textFieldStyle(.roundedBorder)
      }
      HStack {
        Picker("Tool", selection: $tool) {
          ForEach(Tool.allCases, id: \.self) { Text($0.rawValue).tag($0) }
        }.pickerStyle(.segmented)
        Button {
          _ = marks.popLast()
        } label: {
          Image(systemName: "arrow.uturn.backward").frame(width: 44, height: 44)
        }.accessibilityLabel("Undo").disabled(marks.isEmpty)
      }
    }
  }
#endif
