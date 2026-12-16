require_relative "test_helper"
require "rubyshop/pricing"
require "rubyshop/money"

class PricingTest < ActiveSupport::TestCase
  test "adds twenty percent VAT" do
    total = Rubyshop::Pricing.with_vat(Rubyshop::Money.new(100))
    assert_equal 120, total.cents
  end

  test "rounds down to a step" do
    assert_equal 100, Rubyshop::Pricing.round_to(Rubyshop::Money.new(149), 50).cents
  end

  def test_vat_of_zero
    assert_equal 0, Rubyshop::Pricing.vat(Rubyshop::Money.zero).cents
  end
end
