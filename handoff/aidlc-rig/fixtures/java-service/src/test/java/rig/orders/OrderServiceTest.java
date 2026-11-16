package rig.orders;

/** Plain checks, run with "java -ea": no test library is needed. */
public final class OrderServiceTest {
    public static void main(String[] args) {
        OrderService service = new OrderService();
        Order order = service.open("A-1");
        order.add("pen", 3, 150);
        order.add("pad", 1, 499);
        check(service.totalCents("A-1") == 949, "total");
        check(service.discountedCents("A-1", 10) == 854, "discount rounds down");
        check(service.count() == 1, "count");
        boolean refused = false;
        try {
            service.open("A-1");
        } catch (IllegalStateException e) {
            refused = true;
        }
        check(refused, "an open order is not opened twice");
        System.out.println("ok");
    }

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }
}
