import XCTest
@testable import Shop

final class OrderTests: XCTestCase {
    func testMake() {
        let order = Order.make(id: 1)
        XCTAssertEqual(order.id, 1)
        XCTAssertEqual(order.price(), 1)
        helper()
    }

    func helper() {}
}
