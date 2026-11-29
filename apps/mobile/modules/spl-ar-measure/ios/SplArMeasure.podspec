Pod::Spec.new do |s|
  s.name           = 'SplArMeasure'
  s.version        = '0.0.1'
  s.summary        = 'SPL AR floor measure (ARKit)'
  s.author         = 'Service Pro Link LLC'
  s.homepage       = 'https://serviceprolink.io'
  s.platforms      = { :ios => '16.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'ARKit'
  s.source_files   = '**/*.swift'
end
