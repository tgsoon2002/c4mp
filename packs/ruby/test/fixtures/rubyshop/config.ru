require_relative "lib/rubyshop"

run ->(env) { [200, {}, [Rubyshop::Order.new.summary]] }
