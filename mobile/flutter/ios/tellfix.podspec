Pod::Spec.new do |s|
  s.name = 'tellfix'
  s.version = '0.1.0'
  s.summary = 'Tellfix feedback and bug reports for Flutter.'
  s.homepage = 'https://tellfix.app'
  s.license = { :type => 'MIT', :file => '../LICENSE' }
  s.author = 'Tellfix'
  s.source = { :path => '.' }
  s.source_files = 'tellfix/Sources/tellfix/*.swift', 'tellfix/Native/Sources/Tellfix/*.swift'
  s.resource_bundles = { 'TellfixPrivacy' => ['tellfix/Native/Sources/Tellfix/PrivacyInfo.xcprivacy'] }
  s.dependency 'Flutter'
  s.platform = :ios, '15.0'
  s.swift_version = '5.9'
  s.static_framework = true
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
