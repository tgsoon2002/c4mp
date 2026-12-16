package com.acme.shop.tools;

import com.acme.shop.model.Money;
import com.acme.shop.model.Status;
import com.acme.shop.service.OrderService;
import org.apache.commons.lang3.StringUtils;

import static com.acme.shop.util.Strings.*;

public class Report {

    public static String line(OrderService.Order order) {
        Money total = order.total();
        return StringUtils.leftPad(title(order.id()), PAD) + pad(total.currency()) + Status.NEW.label();
    }
}
