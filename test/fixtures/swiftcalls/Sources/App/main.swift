import Shop

func run() {
    let order = Shop.Order.make(id: 1)
    order.reset()
    let total = Shop.format(order.total)
    print(total)
    missing()
    helper.Worker().go()
}

run()
