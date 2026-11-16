package rig.orders;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/** Keeps orders in memory and totals them. */
public final class OrderService {
    private final Map<String, Order> orders = new LinkedHashMap<>();

    public Order open(String id) {
        if (orders.containsKey(id)) {
            throw new IllegalStateException("order " + id + " is already open");
        }
        Order order = new Order(id);
        orders.put(id, order);
        return order;
    }

    public Optional<Order> find(String id) {
        return Optional.ofNullable(orders.get(id));
    }

    public long totalCents(String id) {
        return find(id)
            .map(o -> o.lines().stream().mapToLong(Order.OrderLine::totalCents).sum())
            .orElseThrow(() -> new IllegalArgumentException("no order " + id));
    }

    /** The total with a discount in whole percent, rounded down to a cent. */
    public long discountedCents(String id, int percent) {
        if (percent < 0 || percent > 100) {
            throw new IllegalArgumentException("a discount is 0 to 100 percent");
        }
        return totalCents(id) * (100 - percent) / 100;
    }

    public int count() {
        return orders.size();
    }
}
