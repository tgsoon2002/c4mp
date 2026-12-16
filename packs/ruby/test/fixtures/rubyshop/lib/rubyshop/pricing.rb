# frozen_string_literal: true

require_relative "money"

module Rubyshop
  module Pricing
    module_function

    def vat(money, rate = 0.2)
      Money.new((money.cents * rate).round, money.currency)
    end

    def with_vat(money)
      money + vat(money)
    end

    def round_to(money, step)
      Money.new((money.cents / step) * step, money.currency)
    end
  end
end
