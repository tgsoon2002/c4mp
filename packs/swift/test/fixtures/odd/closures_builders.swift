@resultBuilder struct B { static func buildBlock(_ x: Int...) -> [Int] { x } }
infix operator **: MultiplicationPrecedence
func ** (a: Int, b: Int) -> Int { a * b }
struct View { @B var body: [Int] { 1; 2 }
  func build() -> String { let s = """
  multi \(1 + \("n\(2)")) {
  func fake() {}
  """; return [1,2].map { $0 * 2 }.reduce(0) { $0 + $1 }.description + s } }
