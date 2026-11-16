package rig.orders;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** One order: an id and its lines. */
public final class Order {
    private final String id;
    private final List<OrderLine> lines = new ArrayList<>();

    public Order(String id) {
        if (id == null || id.isBlank()) {
            throw new IllegalArgumentException("an order needs an id");
        }
        this.id = id;
    }

    public String id() {
        return id;
    }

    public void add(String sku, int quantity, long unitCents) {
        lines.add(new OrderLine(sku, quantity, unitCents));
    }

    public List<OrderLine> lines() {
        return Collections.unmodifiableList(lines);
    }

    /** One line of an order. */
    public record OrderLine(String sku, int quantity, long unitCents) {
        public OrderLine {
            if (quantity <= 0) {
                throw new IllegalArgumentException("quantity must be positive");
            }
            if (unitCents < 0) {
                throw new IllegalArgumentException("a price cannot be negative");
            }
        }

        public long totalCents() {
            return quantity * unitCents;
        }
    }
}
