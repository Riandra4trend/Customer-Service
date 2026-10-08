import { Route, Routes } from 'react-router';
import { NotFoundContent } from '../../app/pages/StatusPages';
import { CartPage } from './cart/CartPage';
import { CheckoutPage } from './checkout/CheckoutPage';
import { FoodCheckoutPage } from './checkout/FoodCheckoutPage';
import { FoodHomePage } from './food/FoodHomePage';
import { RestaurantPage } from './food/RestaurantPage';
import { ProductPage } from './shop/ProductPage';
import { ShopHomePage } from './shop/ShopHomePage';
import { StorePage } from './shop/StorePage';

/*
 * Commerce area of the customer app (SPEC v2 section 10). app/router.tsx mounts these exports inside
 * <CustomerShell>, lazily, as ONE chunk; keep the export names and paths stable:
 *
 *   ShopRoutes      /shop/*   index                    Belanja home (search, categories, promos, best sellers, stores, grid)
 *                             store/:merchantId        toko page (vouchers, shelves, search, sort)
 *                             product/:productId       product page (variants, qty, Masukkan Keranjang / Beli Sekarang)
 *   FoodRoutes      /food/*   index                    Makanan home (cuisine chips, restaurant list)
 *                             restaurant/:merchantId   menu with sections, option sheet, sticky cart bar (?item= opens a dish)
 *                             checkout                 food checkout (one restaurant)
 *   CartRoute       /cart                              keranjang (MARKET grouped by store + the FOOD cart)
 *   CheckoutRoute   /checkout                          marketplace checkout (one order per store)
 *
 * Data: catalog + quote + checkout in ./api (server is the source of truth for prices), pure rules in ./logic,
 * the carts in lib/cart. After a checkout every `shopKeys.all` query refreshes and the customer lands on
 * `/orders/<id>` (one order) or `/orders` (several).
 */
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
  return <CartPage />;
}

export function CheckoutRoute() {
  return <CheckoutPage />;
}
