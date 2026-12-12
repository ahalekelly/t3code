import ExpoModulesCore
import MediaPlayer

public final class T3SpeechStreamModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3SpeechStream")

    // Mirrors the part of Expo Audio's player that read aloud uses, so the two are interchangeable.
    Class(SpeechStream.self) {
      Constructor { (url: URL) -> SpeechStream in SpeechStream(url: url) }

      Property("currentTime") { (stream: SpeechStream) in stream.player.currentTime }
      Property("playbackRate") { (stream: SpeechStream) in stream.player.playbackRate }
      Property("playing") { (stream: SpeechStream) in stream.player.playing }

      Function("play") { (stream: SpeechStream) in stream.player.play() }
      // Pausing never deactivates the audio session; the app's session owner does that.
      Function("pause") { (stream: SpeechStream, _: Bool?) in stream.player.pause() }
      Function("setPlaybackRate") { (stream: SpeechStream, rate: Double) in
        stream.player.setRate(Float(rate))
      }
      AsyncFunction("seekTo") { (stream: SpeechStream, seconds: Double) async in
        await withCheckedContinuation { done in stream.player.seek(to: seconds) { done.resume() } }
      }
      Function("setActiveForLockScreen") {
        (stream: SpeechStream, active: Bool, metadata: LockScreenMetadata?) in
        DispatchQueue.main.async { stream.setActiveForLockScreen(active, metadata) }
      }
    }
  }
}

struct LockScreenMetadata: Record {
  @Field var title: String?
  @Field var artist: String?
}

final class SpeechStream: SharedObject {
  private(set) var player: SpeechStreamPlayer!
  private var nowPlaying: [String: Any]?
  private var commands: [(command: MPRemoteCommand, target: Any)] = []

  init(url: URL) {
    super.init()
    player = SpeechStreamPlayer(url: url) { [weak self] status in self?.statusChanged(status) }
  }

  override func sharedObjectWillRelease() {
    player.close()
    DispatchQueue.main.async { [self] in setActiveForLockScreen(false, nil) }
  }

  func setActiveForLockScreen(_ active: Bool, _ metadata: LockScreenMetadata?) {
    let center = MPRemoteCommandCenter.shared()
    for (command, target) in commands { command.removeTarget(target) }
    commands = []
    guard active else {
      if nowPlaying != nil { MPNowPlayingInfoCenter.default().nowPlayingInfo = nil }
      nowPlaying = nil
      return
    }
    nowPlaying = [
      MPMediaItemPropertyTitle: metadata?.title ?? "",
      MPMediaItemPropertyArtist: metadata?.artist ?? "",
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
    ]
    let play: (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus = { [weak self] _ in
      self?.player.play()
      return .success
    }
    let pause: (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus = { [weak self] _ in
      self?.player.pause()
      return .success
    }
    let toggle: (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus = { [weak self] event in
      guard let self else { return .commandFailed }
      return player.playing ? pause(event) : play(event)
    }
    commands = [
      (center.playCommand, center.playCommand.addTarget(handler: play)),
      (center.pauseCommand, center.pauseCommand.addTarget(handler: pause)),
      (center.togglePlayPauseCommand, center.togglePlayPauseCommand.addTarget(handler: toggle)),
    ]
    updateNowPlaying(elapsed: player.currentTime, rate: player.playing ? player.playbackRate : 0)
  }

  private func statusChanged(_ status: SpeechStreamPlayer.Status) {
    var payload: [String: Any] = [
      "isLoaded": status.loaded,
      "playing": status.playing,
      "isBuffering": status.buffering,
      "currentTime": status.currentTime,
      "duration": status.duration,
      "playbackRate": status.rate,
      "timeControlStatus": status.playing
        ? "playing" : status.buffering ? "waitingToPlayAtSpecifiedRate" : "paused",
      "didJustFinish": status.finished,
    ]
    if let error = status.error { payload["error"] = error }
    emit(event: "playbackStatusUpdate", payload: payload)
    DispatchQueue.main.async { [weak self] in
      self?.updateNowPlaying(elapsed: status.currentTime, rate: status.playing ? status.rate : 0)
    }
  }

  private func updateNowPlaying(elapsed: Double, rate: Float) {
    guard var info = nowPlaying else { return }
    info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
    info[MPNowPlayingInfoPropertyPlaybackRate] = rate
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
  }
}
