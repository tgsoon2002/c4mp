pub struct Order { pub total: f64 }
pub struct Item;
impl Order {
    pub fn new(id: u32) -> Self { Order { total: 0.0 } }
    pub fn total(&self) -> f64 { self.total }
}
impl Item {
    pub fn new() -> Item { Item }
    pub fn price(&self) -> f64 { 1.0 }
}
