Pod::Spec.new do |s|
  s.name = 'T3SpeechStream'
  s.version = '1.0.0'
  s.summary = 'Plays read-aloud speech while it streams, at any speed.'
  s.author = 'T3 Tools'
  s.homepage = 'https://t3tools.com'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.frameworks = 'AVFoundation', 'AudioToolbox', 'MediaPlayer'
end
