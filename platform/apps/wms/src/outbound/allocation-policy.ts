// 재고할당 수량 계산의 음수재고 방지 불변식을 순수 함수로 제공한다.
import { Prisma } from "../../node_modules/.prisma-wms/client";

export function availableQuantity(onHand: Prisma.Decimal, allocated: Prisma.Decimal, hold: Prisma.Decimal): Prisma.Decimal {
  const available = onHand.minus(allocated).minus(hold);
  return available.gt(0) ? available : new Prisma.Decimal(0);
}

export function allocationQuantity(remaining: Prisma.Decimal, available: Prisma.Decimal): Prisma.Decimal {
  if (remaining.lte(0) || available.lte(0)) return new Prisma.Decimal(0);
  return Prisma.Decimal.min(remaining, available);
}
