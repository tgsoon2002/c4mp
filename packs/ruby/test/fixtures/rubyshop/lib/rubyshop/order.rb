# frozen_string_literal: true

require_relative "line_item"
require_relative "pricing"
require_relative "discountable"

module Rubyshop
  class Order
    include Discountable

    attr_reader :lines
    attr_writer :note

    def initialize
      @lines = []
    end

    def add(sku, quantity = 1, price = Money.zero)
      @lines << LineItem.new(sku, quantity, price)
      self
    end

    def subtotal
      raise EmptyOrder if lines.empty?

      lines.map(&:total).reduce(Money.zero) { |sum, m| sum + m }
    end

    def total
      Pricing.with_vat(subtotal)
    end

    def discount(rate = self.class.default_rate)
      apply(rate)
    end

    def summary
      total_money = self.total
      "#{lines.size} lines, #{total_money}"
    end

    def self.empty
      new
    end

    def self.parse(text)
      order = new
      text.each_line { |l| order.add(*l.split(",")) }
      order
    end

    def cancel
      # TODO: refunds
    end

    def refund!
      raise NotImplementedError
    end
  end
end
