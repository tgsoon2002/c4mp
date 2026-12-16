# frozen_string_literal: true

require_relative "lib/rubyshop/version"

Gem::Specification.new do |s|
  s.name = "rubyshop"
  s.version = Rubyshop::VERSION
  s.summary = "A small shop used as a c4mp test fixture"
  s.authors = ["c4mp"]
  s.files = Dir["lib/**/*.rb"]
  s.require_paths = ["lib"]
  s.add_dependency "rack", "~> 3.0"
  s.add_development_dependency "rspec", "~> 3.12"
end
