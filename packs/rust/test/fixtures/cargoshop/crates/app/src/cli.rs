use crate::a::b;

pub fn run(n: u32) -> u32 {
    b::depth() + n + super::a::top()
}
