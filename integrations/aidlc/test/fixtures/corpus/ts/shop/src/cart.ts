import { format, percent, sum } from './money.js'
import type { Cents } from './money.js'

export interface Discount {
  apply(total: Cents): Cents
  label(): string
}

export class PercentOff implements Discount {
  constructor(private readonly rate: number) {}

  apply(total: Cents): Cents {
    return total - percent(total, this.rate)
  }

  label(): string {
    return `${this.rate}% off`
  }
}

export class FixedOff implements Discount {
  constructor(private readonly amount: Cents) {}

  apply(total: Cents): Cents {
    return Math.max(0, total - this.amount)
  }

  label(): string {
    return `${format(this.amount)} off`
  }
}

export interface Line { sku: string; price: Cents; qty: number }

export class Cart {
  private readonly lines: Line[] = []
  private discount: Discount | null = null

  static empty(): Cart {
    return new Cart()
  }

  add(sku: string, price: Cents, qty = 1): this {
    const existing = this.find(sku)
    if (existing !== undefined) existing.qty += qty
    else this.lines.push({ sku, price, qty })
    return this
  }

  private find(sku: string): Line | undefined {
    return this.lines.find(l => l.sku === sku)
  }

  use(discount: Discount): void {
    this.discount = discount
  }

  get subtotal(): Cents {
    return sum(this.lines.map(l => l.price * l.qty))
  }

  total(): Cents {
    const base = this.subtotal
    return this.discount === null ? base : this.discount.apply(base)
  }

  receipt(): string[] {
    const out = this.lines.map(l => `${l.qty} x ${l.sku} ${format(l.price * l.qty)}`)
    if (this.discount !== null) out.push(this.discount.label())
    out.push(`Total ${format(this.total())}`)
    return out
  }
}
