import { Cart, FixedOff, PercentOff } from './cart.js'
import * as money from './money.js'

export function demo(): string[] {
  const cart = Cart.empty().add('apple', money.toCents(0.5), 4).add('pear', money.parse('1.25'))
  cart.use(new PercentOff(10))
  return cart.receipt()
}

export async function checkout(cart: Cart, code: string | null): Promise<string> {
  if (code !== null) cart.use(code === 'FIVE' ? new FixedOff(money.toCents(5)) : new PercentOff(5))
  const parts = money.splitEvenly(cart.total(), 3)
  return parts.map(p => money.format(p)).join(' + ')
}
