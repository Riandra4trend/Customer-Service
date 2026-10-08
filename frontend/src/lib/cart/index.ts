/**
 * Customer carts (MARKET grouped by store, FOOD for one restaurant). See ./cartStore for the rules and
 * ./useCart for the React hook the shell badge, cart and checkout pages use.
 */
export {
  EMPTY_CART,
  MAX_QUANTITY,
  addFoodLine,
  addMarketLine,
  cartCounts,
  cartLineKey,
  cartStorageKey,
  clearFood,
  clearMarket,
  linesSubtotal,
  parseCart,
  readCart,
  removeLine,
  setLineQuantity,
  setSelected,
  selectOnly,
  updateLine,
  writeCart,
  type AddFoodResult,
  type CartCounts,
  type CartLine,
  type CartLinePatch,
  type CartOptions,
  type CartState,
  type CartStore,
  type MarketCartGroup,
  type NewCartLine,
} from './cartStore';
export { useCart, resetCartStoresForTest, type CartApi } from './useCart';
