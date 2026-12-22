require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
Pod::Spec.new do |s|
  s.name = 'TellfixExpo'
  s.version = package['version']
  s.summary = package['description']
  s.license = package['license']
  s.author = 'Tellfix'
  s.homepage = 'https://tellfix.app'
  s.source = { git: 'https://github.com/tellfix/tellfix.git' }
  s.platform = :ios, '15.1'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
  s.resource_bundles = { 'TellfixPrivacy' => ['Tellfix/PrivacyInfo.xcprivacy'] }
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
