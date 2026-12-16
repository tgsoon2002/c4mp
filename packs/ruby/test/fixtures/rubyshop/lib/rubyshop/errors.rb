# frozen_string_literal: true

module Rubyshop
  Error = Class.new(StandardError)

  class EmptyOrder < Error
    def message
      "an order needs at least one line"
    end
  end

  class UnknownCurrency < Error
    def initialize(code)
      super("unknown currency #{code}")
    end
  end
end
