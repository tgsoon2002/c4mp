import Foundation
protocol Shape { func area() -> Double }
extension Shape { func describe() -> String { "x" } }
struct Stack<T: Equatable> where T: Hashable { var items: [T] = []; mutating func push(_ t: T) { items.append(t) }
  subscript(i: Int) -> T { items[i] } init?(x: Int) { return nil } }
actor Counter { var n = 0; func incr() async { n += 1 } deinit { } }
enum Op { case add(Int, Int), neg(Int); func run() -> Int { switch self { case .add(let a, let b): return a + b; case .neg(let a): return -a } } }
@propertyWrapper struct Clamped { var wrappedValue: Int }
func helper<T>(_ x: T) async throws -> T where T: Codable { x }
