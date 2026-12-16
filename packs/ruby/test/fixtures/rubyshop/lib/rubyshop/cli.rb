# frozen_string_literal: true

require "optparse"
require "rubyshop/order"
require_relative "repository"

module Rubyshop
  class CLI
    def initialize(argv)
      @argv = argv
      @repo = Repository.default
    end

    def run
      options = parse(@argv)
      order = Order.parse(options[:text].to_s)
      @repo.save(order)
      puts order.summary
      0
    rescue Rubyshop::Error => e
      warn e.message
      1
    end

    def parse(argv)
      opts = {}
      OptionParser.new do |o|
        o.on("-t", "--text TEXT") { |t| opts[:text] = t }
      end.parse!(argv)
      opts
    end

    def dispatch(name)
      public_send(:run) if name == "run"
      send(:parse, [])
    end
  end
end
