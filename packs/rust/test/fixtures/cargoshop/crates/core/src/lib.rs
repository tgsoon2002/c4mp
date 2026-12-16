pub mod pricing;
mod internal;

pub use self::pricing::Price;

pub fn total(items: &[u32]) -> u32 {
    let p = pricing::Price::new(items.len() as u32);
    internal::audit(p.amount());
    p.amount()
}

pub trait Priced {
    fn price(&self) -> u32;
    fn doubled(&self) -> u32 {
        self.price() * 2
    }
}
