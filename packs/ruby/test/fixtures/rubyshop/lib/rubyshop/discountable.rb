# frozen_string_literal: true

module Rubyshop
  module Discountable
    def self.included(base)
      base.extend(ClassMethods)
    end

    module ClassMethods
      def default_rate
        0.1
      end
    end

    def discount(rate = self.class.default_rate)
      raise "not implemented"
    end

    private

    def apply(rate)
      subtotal * (1 - rate)
    end
  end
end
