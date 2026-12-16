mod a;
mod cli;

use shop_lib::pricing::Price;
use shop_lib::{total, Priced};

fn main() {
    let items = vec![1, 2, 3];
    let p = Price::new(total(&items));
    println!("{} {}", p.doubled(), shop_lib::total(&items));
    cli::run(a::b::depth());
}
