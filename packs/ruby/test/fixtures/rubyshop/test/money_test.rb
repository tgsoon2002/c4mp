require_relative "test_helper"
require "rubyshop/money"

class MoneyTest < Minitest::Test
  def setup
    @money = Rubyshop::Money.new(100)
  end

  def test_zero
    assert Rubyshop::Money.zero.zero?
  end

  def test_sum
    assert_equal 200, (@money + @money).cents
  end

  def test_unknown_currency
    assert_raises(Rubyshop::UnknownCurrency) { Rubyshop::Money.new(1, "XXX") }
  end

  def helper_not_a_test
    Rubyshop::Money.zero
  end
end
