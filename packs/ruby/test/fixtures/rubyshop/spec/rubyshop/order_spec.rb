require "spec_helper"
require "rubyshop/order"

RSpec.describe Rubyshop::Order do
  subject(:order) { described_class.new }

  let(:price) { Rubyshop::Money.new(250) }

  before { order.add("apple", 2, price) }

  describe "#total" do
    it "adds the lines and the VAT" do
      expect(order.total.cents).to eq(600)
    end

    context "when the order is empty" do
      let(:order) { Rubyshop::Order.new }

      it "raises" do
        expect { order.total }.to raise_error(Rubyshop::EmptyOrder)
      end
    end
  end

  describe ".parse" do
    it { expect(Rubyshop::Order.parse("a,1").lines.size).to eq(1) }
  end

  describe "#summary" do
    specify "reports the number of lines" do
      expect(order.summary).to start_with("1 lines")
    end
  end
end
