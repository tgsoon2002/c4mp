public final class Ledger {
    private var lines: [Double] = []

    public init() {}

    public func post(_ amount: Double) {
        lines.append(amount)
        log(lines.count)
    }

    public func check(order: Order, other: Order?) -> Bool {
        let fresh = Order.make(id: 2)
        let copy = Order(id: order.id)
        var built = Order.init(id: 3)
        built.reset()
        other?.audit()
        fresh.audit()
        copy.audit()
        order.audit()
        let pair = (1, 2)
        for o in [order] { o.audit() }
        return format(Double(pair.0)).isEmpty && max(1, 2) > 0
    }
}

extension Order: Priced {
    public func price() -> Double {
        total + Double(id)
    }

    func doubled() -> Double {
        price() * 2
    }
}

func format(_ value: Double) -> String {
    String(value)
}
