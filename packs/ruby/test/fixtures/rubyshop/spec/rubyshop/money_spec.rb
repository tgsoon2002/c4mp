require "spec_helper"

describe Rubyshop::Money do
  let(:money) { Rubyshop::Money.new(100) }

  describe "#+" do
    it "sums cents" do
      expect((money + money).cents).to eq(200)
    end
  end

  describe "#zero?" do
    it "is false for 1 euro" do
      expect(money.zero?).to be(false)
    end
  end

  it "formats" do
    expect(money.to_s).to eq("1.00 EUR")
  end
end
