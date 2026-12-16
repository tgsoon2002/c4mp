require "rubyshop"

namespace :shop do
  desc "Print an empty order"
  task :demo do
    puts Rubyshop::Order.empty.summary
  end
end
