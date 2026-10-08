import { Route, Routes, useParams } from 'react-router';
import { NotFoundContent } from '../../app/pages/StatusPages';
import { ComingSoon } from './ComingSoon';

/*
 * Commerce area of the customer app (SPEC v2 section 10). app/router.tsx mounts these exports inside
 * <CustomerShell>, lazily, as ONE chunk; keep the export names and paths stable and replace the page components:
 *
 *   ShopRoutes      /shop/*   index                    Belanja home (search, categories, featured, stores)
 *                             store/:merchantId        toko page
 *                             product/:productId       product page (variants, qty, Masukkan Keranjang / Beli Sekarang)
 *   FoodRoutes      /food/*   index                    Makanan home (cuisine chips, restaurant list)
 *                             restaurant/:merchantId   menu with sections, option sheet, sticky cart bar
 *                             checkout                 food checkout (one restaurant)
 *   CartRoute       /cart                              keranjang (MARKET, grouped by store)
 *   CheckoutRoute   /checkout                          marketplace checkout (one order per store)
 *
 * Shared pieces to reuse: cart store `useCart()` (lib/cart), shop queries `shopKeys` / `useVouchers` and
 * `ItemTile` (features/orders), `CustomerIcon` (app/shell/customerIcons), labels via `useLabels()`. After a
 * checkout invalidate `shopKeys.all` and go to `/orders/<id>` (one order) or `/orders` (several).
 * Pages use the shell's default `page` layout; call `useCustomerShellLayout('fill', ...)` only for full-height UIs.
 */

function ShopHomePage() {
  return <ComingSoon kind="shop" />;
}

function StorePage() {
  const { merchantId } = useParams();
  return <ComingSoon kind="store" id={merchantId} />;
}

function ProductPage() {
  const { productId } = useParams();
  return <ComingSoon kind="product" id={productId} />;
}

function FoodHomePage() {
  return <ComingSoon kind="food" />;
}

function RestaurantPage() {
  const { merchantId } = useParams();
  return <ComingSoon kind="restaurant" id={merchantId} />;
}

function FoodCheckoutPage() {
  return <ComingSoon kind="foodCheckout" />;
}

export function ShopRoutes() {
  return (
    <Routes>
      <Route index element={<ShopHomePage />} />
      <Route path="store/:merchantId" element={<StorePage />} />
      <Route path="product/:productId" element={<ProductPage />} />
      <Route path="*" element={<NotFoundContent />} />
    </Routes>
  );
}

export function FoodRoutes() {
  return (
    <Routes>
      <Route index element={<FoodHomePage />} />
      <Route path="restaurant/:merchantId" element={<RestaurantPage />} />
      <Route path="checkout" element={<FoodCheckoutPage />} />
      <Route path="*" element={<NotFoundContent />} />
    </Routes>
  );
}

export function CartRoute() {
  return <ComingSoon kind="cart" />;
}

export function CheckoutRoute() {
  return <ComingSoon kind="checkout" />;
}
