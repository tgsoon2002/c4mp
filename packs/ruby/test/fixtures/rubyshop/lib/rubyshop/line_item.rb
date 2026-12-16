# frozen_string_literal: true

require_relative "money"

module Rubyshop
  LineItem = Struct.new(:sku, :quantity, :unit_price) do
    def total
      Money.new(unit_price.cents * quantity, unit_price.currency)
    end
  end
end
