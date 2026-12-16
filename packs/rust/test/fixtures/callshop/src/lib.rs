mod models;
pub mod util;
pub mod tax {
    pub fn vat(a: f64) -> f64 { a }
    pub fn exempt() -> f64 { 0.0 }
}

use crate::models::{Item as Line, Order};
use crate::util::helper;
use crate::util::fmt as f;
use std::collections::HashMap;
use tax::vat;

pub fn run(items: &Vec<Order>, w: &W) -> f64 {
    helper();
    let o = Order::new(1);
    o.total();
    let l = Line::new();
    l.price();
    crate::util::helper();
    util::fmt::pad(1);
    f::pad(2);
    tax::exempt();
    vat(2.0);
    models::Order::new(3);
    let m: HashMap<u32, u32> = HashMap::new();
    m.insert(1, 2);
    Vec::new();
    println!("{}", helper2());
    assert_eq!(Order::new(1).total(), 1.0);
    std::mem::drop(1);
    serde_json::to_string(&1);
    self::local();
    items[0].total();
    w.a();
    Order::missing();
    helper2().to_string();
    Some(1);
    let cb = |x: u32| x + 1;
    run2(helper2);
    0.0
}

fn run2(f: fn() -> u32) {}
fn uses_demo() { let keep = [helper]; run2(helper2); let local = 1; local; }
fn local() {}
fn helper2() -> u32 { 1 }

pub struct W { x: u32 }
impl W {
    fn a(&self) { self.b(); Self::c(); self.x.y(); helper2(); }
    fn b(&self) {}
    fn c() {}
}
trait Tr { fn p(&self); fn q(&self) { self.p(); } }

#[cfg(test)]
mod tests {
    use super::*;
    use super::local as l2;
    #[test]
    fn t() { local(); super::local(); l2(); assert_eq!(helper2(), 1); }
}
