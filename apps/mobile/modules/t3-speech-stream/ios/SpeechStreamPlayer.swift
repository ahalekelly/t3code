import AVFoundation
import AudioToolbox

/// Plays MP3 fetched over HTTP while it is still being made, at any rate, and seeks within the
/// audio that has arrived. AVPlayer treats a body of unknown length without byte ranges as a live
/// broadcast, which refuses rates above 1×.
final class SpeechStreamPlayer: NSObject, URLSessionDataDelegate {
  struct Status {
    let loaded: Bool
    let playing: Bool
    let buffering: Bool
    let currentTime: Double
    let duration: Double
    let rate: Float
    let finished: Bool
    let error: String?
  }

  // Enough audio ahead to start or resume without stopping again at once.
  private static let startAhead = CMTime(value: 1, timescale: 2)

  private let queue = DispatchQueue(label: "t3.speech-stream")
  private let renderer = AVSampleBufferAudioRenderer()
  private let synchronizer = AVSampleBufferRenderSynchronizer()
  private let onStatus: (Status) -> Void
  private var session: URLSession?
  private var fileStream: AudioFileStreamID?
  private var format: CMAudioFormatDescription?
  private var buffers: [CMSampleBuffer] = []
  private var nextBuffer = 0
  private var received = CMTime.zero
  private var complete = false
  private var wanted = false
  private var buffering = false
  private var finished = false
  private var interrupted = false
  private var requesting = false
  // The synchronizer's own rate reads back late after a change.
  private var running = false
  private var rate: Float = 1
  private var error: String?
  private var reported: (Bool, Bool, Bool, Float, Bool, String?)?
  private var ticks = 0
  private var timeObserver: Any?
  private var notifications: [NSObjectProtocol] = []

  init(url: URL, onStatus: @escaping (Status) -> Void) {
    self.onStatus = onStatus
    super.init()
    renderer.audioTimePitchAlgorithm = .timeDomain
    synchronizer.addRenderer(renderer)
    let context = Unmanaged.passUnretained(self).toOpaque()
    AudioFileStreamOpen(context, { context, stream, property, _ in
      Unmanaged<SpeechStreamPlayer>.fromOpaque(context).takeUnretainedValue()
        .formatReceived(stream, property)
    }, { context, byteCount, packetCount, bytes, packets in
      Unmanaged<SpeechStreamPlayer>.fromOpaque(context).takeUnretainedValue()
        .packetsReceived(byteCount, packetCount, bytes, packets)
    }, kAudioFileMP3Type, &fileStream)
    timeObserver = synchronizer.addPeriodicTimeObserver(
      forInterval: CMTime(value: 1, timescale: 10), queue: queue
    ) { [weak self] _ in self?.tick() }
    observeSystem()
    let delegateQueue = OperationQueue()
    delegateQueue.underlyingQueue = queue
    delegateQueue.maxConcurrentOperationCount = 1
    let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: delegateQueue)
    self.session = session
    session.dataTask(with: url).resume()
  }

  var currentTime: Double { queue.sync { synchronizer.currentTime().seconds } }
  var playbackRate: Float { queue.sync { rate } }
  var playing: Bool { queue.sync { isPlaying } }

  func play() {
    queue.async { [self] in
      wanted = true
      interrupted = false
      if finished { seekOnQueue(.zero) } else { resume() }
    }
  }

  func pause() {
    queue.async { [self] in
      wanted = false
      stopClock()
      report()
    }
  }

  func setRate(_ newRate: Float) {
    queue.async { [self] in
      rate = newRate
      if running { synchronizer.rate = newRate }
      report()
    }
  }

  func seek(to seconds: Double, completion: @escaping () -> Void) {
    queue.async { [self] in
      seekOnQueue(CMTime(seconds: seconds, preferredTimescale: 1000))
      DispatchQueue.main.async(execute: completion)
    }
  }

  func close() {
    queue.sync {
      session?.invalidateAndCancel()
      session = nil
      for observer in notifications { NotificationCenter.default.removeObserver(observer) }
      notifications = []
      if let timeObserver { synchronizer.removeTimeObserver(timeObserver) }
      timeObserver = nil
      stopClock()
      renderer.stopRequestingMediaData()
      renderer.flush()
      if let fileStream { AudioFileStreamClose(fileStream) }
      fileStream = nil
      buffers = []
    }
  }

  // MARK: Network

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard status == 200 else {
      fail("The speech audio request failed with HTTP \(status).")
      return completionHandler(.cancel)
    }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard let fileStream else { return }
    let status = data.withUnsafeBytes { bytes in
      AudioFileStreamParseBytes(fileStream, UInt32(bytes.count), bytes.baseAddress, [])
    }
    if status != noErr { fail("The speech audio could not be read (\(status)).") }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard self.session != nil, self.error == nil else { return }
    if let error { return fail(error.localizedDescription) }
    if buffers.isEmpty { return fail("The speech audio was empty.") }
    complete = true
    resume()
  }

  // MARK: Parsing

  private func formatReceived(_ stream: AudioFileStreamID, _ property: AudioFileStreamPropertyID) {
    guard property == kAudioFileStreamProperty_DataFormat, format == nil else { return }
    var description = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    let status = AudioFileStreamGetProperty(stream, property, &size, &description)
    guard status == noErr else { return fail("The speech audio format is unreadable (\(status)).") }
    format = try? CMAudioFormatDescription(audioStreamBasicDescription: description)
    if format == nil { fail("The speech audio format is unsupported.") }
  }

  private func packetsReceived(
    _ byteCount: UInt32, _ packetCount: UInt32, _ bytes: UnsafeRawPointer,
    _ packets: UnsafeMutablePointer<AudioStreamPacketDescription>?
  ) {
    guard let format, packetCount > 0 else { return }
    var block: CMBlockBuffer?
    var buffer: CMSampleBuffer?
    guard
      CMBlockBufferCreateWithMemoryBlock(
        allocator: nil, memoryBlock: nil, blockLength: Int(byteCount), blockAllocator: nil,
        customBlockSource: nil, offsetToData: 0, dataLength: Int(byteCount),
        flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block) == noErr,
      let block,
      CMBlockBufferReplaceDataBytes(
        with: bytes, blockBuffer: block, offsetIntoDestination: 0, dataLength: Int(byteCount))
        == noErr,
      CMAudioSampleBufferCreateReadyWithPacketDescriptions(
        allocator: nil, dataBuffer: block, formatDescription: format,
        sampleCount: CMItemCount(packetCount), presentationTimeStamp: received,
        packetDescriptions: packets, sampleBufferOut: &buffer) == noErr,
      let buffer
    else { return fail("The speech audio could not be decoded.") }
    buffers.append(buffer)
    received = buffer.presentationTimeStamp + buffer.duration
    feed()
    if wanted && !running { resume() }
  }

  // MARK: Rendering

  private var isPlaying: Bool { wanted && !buffering && !finished && running }

  private func startClock(at time: CMTime) {
    running = true
    synchronizer.setRate(rate, time: time)
  }

  private func stopClock(at time: CMTime? = nil) {
    running = false
    synchronizer.setRate(0, time: time ?? synchronizer.currentTime())
  }

  private func feed() {
    while nextBuffer < buffers.count {
      guard renderer.isReadyForMoreMediaData else {
        if !requesting {
          requesting = true
          renderer.requestMediaDataWhenReady(on: queue) { [weak self] in
            guard let self else { return }
            renderer.stopRequestingMediaData()
            requesting = false
            feed()
          }
        }
        return
      }
      renderer.enqueue(buffers[nextBuffer])
      nextBuffer += 1
    }
  }

  private func resume() {
    guard wanted, !finished, error == nil, !buffers.isEmpty else { return report() }
    let now = synchronizer.currentTime()
    if complete || received - now >= Self.startAhead {
      buffering = false
      if !running { startClock(at: now) }
    } else {
      buffering = true
    }
    report()
  }

  private func seekOnQueue(_ target: CMTime) {
    let time = CMTimeClampToRange(target, range: CMTimeRange(start: .zero, end: received))
    stopClock()
    renderer.stopRequestingMediaData()
    requesting = false
    renderer.flush()
    nextBuffer = buffers.firstIndex { $0.presentationTimeStamp + $0.duration > time } ?? buffers.count
    finished = false
    feed()
    stopClock(at: time)
    resume()
  }

  private func tick() {
    guard running else { return }
    let now = synchronizer.currentTime()
    if now >= received {
      stopClock(at: received)
      if complete { finished = true } else { buffering = true }
    }
    ticks += 1
    report(periodic: ticks % 5 == 0)
  }

  private func fail(_ message: String) {
    guard error == nil else { return }
    error = message
    stopClock()
    report()
  }

  /// Reports changes, and the time twice a second while it plays.
  private func report(periodic: Bool = false) {
    let state = (format != nil, isPlaying, wanted && buffering, rate, finished, error)
    if !periodic, let reported, reported == state { return }
    reported = state
    onStatus(Status(
      loaded: state.0,
      playing: state.1,
      buffering: state.2,
      currentTime: synchronizer.currentTime().seconds,
      duration: received.seconds,
      rate: rate,
      finished: finished,
      error: error))
  }

  // MARK: System

  private func observeSystem() {
    let center = NotificationCenter.default
    notifications = [
      center.addObserver(
        forName: .AVSampleBufferAudioRendererWasFlushedAutomatically,
        object: renderer, queue: nil
      ) { [weak self] notification in
        let time = notification.userInfo?[AVSampleBufferAudioRendererFlushTimeKey] as? NSValue
        self?.queue.async { self?.seekOnQueue(time?.timeValue ?? .zero) }
      },
      center.addObserver(
        forName: AVAudioSession.interruptionNotification, object: nil, queue: nil
      ) { [weak self] notification in
        let type = (notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt)
          .flatMap(AVAudioSession.InterruptionType.init)
        let options = AVAudioSession.InterruptionOptions(
          rawValue: notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
        self?.queue.async { self?.interruption(type, shouldResume: options.contains(.shouldResume)) }
      },
      center.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil
      ) { [weak self] notification in
        let reason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        // Unplugged headphones pause, as Apple's players do.
        if reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
          self?.pause()
        }
      },
    ]
  }

  private func interruption(_ type: AVAudioSession.InterruptionType?, shouldResume: Bool) {
    if type == .began, isPlaying {
      wanted = false
      interrupted = true
      stopClock()
      report()
    } else if type == .ended, interrupted, shouldResume {
      try? AVAudioSession.sharedInstance().setActive(true)
      wanted = true
      interrupted = false
      resume()
    }
  }
}
