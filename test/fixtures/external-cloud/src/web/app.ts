import { placeOrder } from '../api/orders/orders';

export function start(): string {
  return placeOrder('book');
}
