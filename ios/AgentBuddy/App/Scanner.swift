// The camera, looking for the pairing QR code.

import AVFoundation
import SwiftUI
import UIKit

struct ScannerSheet: View {
  let found: (String) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var denied = false

  var body: some View {
    NavigationStack {
      ZStack {
        Color.black.ignoresSafeArea()
        if denied {
          ContentUnavailableView {
            Label("No camera access", systemImage: "camera")
          } description: {
            Text("Allow camera access in Settings, or paste the pairing link instead.")
          } actions: {
            Button("Open Settings") { if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) } }
          }
        } else {
          QRScanner { code in
            if code.contains("agentbuddy://pair/") { found(code) }
          }
          .ignoresSafeArea()
          RoundedRectangle(cornerRadius: 28, style: .continuous)
            .strokeBorder(.white.opacity(0.9), lineWidth: 3)
            .frame(width: 250, height: 250)
          Text("Point at the code on your Mac")
            .font(.headline).foregroundStyle(.white)
            .padding(.horizontal, 16).padding(.vertical, 10)
            .background(.black.opacity(0.5), in: Capsule())
            .frame(maxHeight: .infinity, alignment: .bottom)
            .padding(.bottom, 40)
        }
      }
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
      .toolbarBackground(.hidden, for: .navigationBar)
      .task {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .denied, .restricted: denied = true
        case .notDetermined: denied = !(await AVCaptureDevice.requestAccess(for: .video))
        default: break
        }
      }
    }
    .preferredColorScheme(.dark)
  }
}

struct QRScanner: UIViewControllerRepresentable {
  let onCode: (String) -> Void

  func makeUIViewController(context: Context) -> ScannerController {
    let c = ScannerController()
    c.onCode = onCode
    return c
  }

  func updateUIViewController(_ c: ScannerController, context: Context) {}
}

final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  var onCode: ((String) -> Void)?
  private let session = AVCaptureSession()
  private var preview: AVCaptureVideoPreviewLayer?
  private var done = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera),
          session.canAddInput(input) else { return }
    session.addInput(input)
    let output = AVCaptureMetadataOutput()
    guard session.canAddOutput(output) else { return }
    session.addOutput(output)
    output.setMetadataObjectsDelegate(self, queue: .main)
    output.metadataObjectTypes = [.qr]
    let layer = AVCaptureVideoPreviewLayer(session: session)
    layer.videoGravity = .resizeAspectFill
    view.layer.addSublayer(layer)
    preview = layer
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    preview?.frame = view.bounds
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    let s = session
    DispatchQueue.global(qos: .userInitiated).async { s.startRunning() }
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    session.stopRunning()
  }

  func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
    guard !done, let code = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue,
          code.contains("agentbuddy://pair/") else { return }
    done = true
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    onCode?(code)
  }
}
