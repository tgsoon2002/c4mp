# frozen_string_literal: true

require "json"
require "set"
require "rubyshop/version"
require_relative "rubyshop/errors"

# A tiny shop: money, orders and a repository.
module Rubyshop
  autoload :Order, "rubyshop/order"
  autoload :Pricing, "rubyshop/pricing"
  autoload :Repository, File.join(__dir__, "rubyshop", "repository")

  DEFAULT_CURRENCY = "EUR"

  class << self
    attr_accessor :currency

    def configure
      yield self
    end

    def build_order(*lines)
      order = Order.new
      lines.each { |line| order.add(line) }
      order
    end
  end

  def self.root
    File.expand_path("..", __dir__)
  end
end
