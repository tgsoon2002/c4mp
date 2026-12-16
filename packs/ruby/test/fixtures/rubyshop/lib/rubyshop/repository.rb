# frozen_string_literal: true

require "json"
require "fileutils"
require_relative "order"

module Rubyshop
  class Repository
    def initialize(dir)
      @dir = dir
      FileUtils.mkdir_p(dir)
    end

    def save(order)
      File.write(path_for(order), JSON.generate(order.lines.map(&:to_a)))
    end

    def load(id)
      order = Order.new
      JSON.parse(File.read(File.join(@dir, "#{id}.json"))).each { |l| order.add(*l) }
      order
    end

    def self.default
      new(File.join(Rubyshop.root, "tmp", "orders"))
    end

    private

    def path_for(order)
      File.join(@dir, "#{order.object_id}.json")
    end
  end
end
