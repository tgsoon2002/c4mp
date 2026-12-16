import Foundation

public struct Order {
    public let id: Int
    public var total: Double
    var ledger: Ledger = Ledger()

    public init(id: Int) {
        self.id = id
        self.total = 0
        reset()
    }

    public mutating func reset() {
        total = 0
        self.audit()
        ledger.post(total)
        self.ledger.post(1)
    }

    func audit() {
        print("audit \(id)")
        log(id)
    }

    public static func make(id: Int) -> Order {
        Order(id: id)
    }
}

public protocol Priced {
    func price() -> Double
}

func log(_ value: Int) {
    debugPrint(value)
}
