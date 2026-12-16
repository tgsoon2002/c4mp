use super::internal::audit;
use crate::Priced;

pub struct Price {
    cents: u32,
}

impl Price {
    pub fn new(cents: u32) -> Self {
        Price { cents }
    }

    pub fn amount(&self) -> u32 {
        audit(self.cents);
        self.cents
    }
}

impl Priced for Price {
    fn price(&self) -> u32 {
        self.amount()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amount_is_cents() {
        assert_eq!(Price::new(3).amount(), 3);
    }
}
