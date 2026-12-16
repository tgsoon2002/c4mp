# frozen_string_literal: true

require "bigdecimal"
require_relative "errors"

module Rubyshop
  # An amount in cents with a currency.
  class Money
    include Comparable

    CURRENCIES = %w[EUR USD GBP].freeze

    attr_reader :cents, :currency

    def self.zero(currency = "EUR")
      new(0, currency)
    end

    class << self
      def from_decimal(amount, currency = "EUR")
        new((BigDecimal(amount.to_s) * 100).to_i, currency)
      end
    end

    def initialize(cents, currency = "EUR")
      raise UnknownCurrency, currency unless CURRENCIES.include?(currency)

      @cents = cents
      @currency = currency
    end

    def +(other)
      self.class.new(cents + other.cents, currency)
    end

    def <=>(other)
      cents <=> other.cents
    end

    def to_s
      format("%.2f %s", cents / 100.0, currency)
    end

    def negate
      raise NotImplementedError, "#{self.class}#negate"
    end

    def zero?
      cents.zero?
    end
  end
end
